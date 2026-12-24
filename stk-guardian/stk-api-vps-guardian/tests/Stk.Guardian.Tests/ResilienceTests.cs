using System.Net;
using System.Reflection;
using System.Text.Json;
using System.Text.Json.Nodes;
using Microsoft.Extensions.DependencyInjection;
using Stk.Guardian.Application;
using Stk.Guardian.Domain;
using Stk.Guardian.Infrastructure;

namespace Stk.Guardian.Tests;

/// <summary>
/// The database goes away and comes back. "Away" is the service account locked and its sessions killed:
/// new connections fail and the writer lock is released, as in a server restart.
/// </summary>
public class ResilienceTests
{
    private static string LockName(TestDatabase db) =>
        "CONCAT('stkg:', LEFT(SHA2('" + db.Name + "', 256), 32))";

    private static void Down(TestGuardian g)
    {
        var db = g.Database!;
        db.Sql($"ALTER USER '{db.App}'@'127.0.0.1' ACCOUNT LOCK");
        foreach (var id in db.Query($"SELECT id FROM information_schema.processlist WHERE user = '{db.App}'"))
        {
            try { db.Sql("KILL " + id); }
            catch (MySqlConnector.MySqlException e) when (e.Number == 1094) { /* already gone */ }
        }
    }

    private static void Up(TestGuardian g) =>
        g.Database!.Sql($"ALTER USER '{g.Database.App}'@'127.0.0.1' ACCOUNT UNLOCK");

    /// <summary>A running service that retries every second.</summary>
    private static async Task<TestGuardian> Running(Action<TestGuardian>? configure = null)
    {
        var g = await TestGuardian.RunningAsync(x =>
        {
            x.Config["Guardian:ResumeSeconds"] = "1";
            x.Config["Guardian:MySql:LockWaitSeconds"] = "1";
            configure?.Invoke(x);
        });
        await g.IssueAsync(3);
        return g;
    }

    private static async Task<(HttpStatusCode Code, JsonElement Body)> Ready(TestGuardian g)
    {
        var response = await g.Http.GetAsync("/health/ready");
        return (response.StatusCode, JsonDocument.Parse(await response.Content.ReadAsStringAsync()).RootElement.Clone());
    }

    private static async Task Until(Func<Task<bool>> condition, string what)
    {
        var limit = DateTime.UtcNow.AddSeconds(20);
        while (!await condition())
        {
            Assert.True(DateTime.UtcNow < limit, "Não aconteceu: " + what);
            await Task.Delay(200);
        }
    }

    private static Task UntilReady(TestGuardian g) =>
        Until(async () => (await Ready(g)).Code == HttpStatusCode.OK, "voltar a emitir");

    private static Task UntilDiverged(TestGuardian g) =>
        Until(async () => (await Ready(g)).Body.GetProperty("ledger_status").GetString() == LedgerStatus.Diverged,
            "o livro aparecer como divergente");

    private static async Task StaysStopped(TestGuardian g)
    {
        await Task.Delay(2500);
        Assert.Equal(HttpStatusCode.ServiceUnavailable, (await Ready(g)).Code);
        var error = await Assert.ThrowsAsync<GuardianException>(() => g.Ledger.IssueAsync(TestGuardian.Content()));
        Assert.Equal(503, error.Status);
    }

    [MySqlFact]
    public async Task Readiness_status_and_emission_agree_after_the_writer_session_is_lost()
    {
        await using var g = await Running(x => x.Config["Guardian:ResumeSeconds"] = "3600");
        var admin = await Api.SignIn(g, await Api.CreateOperator(g));
        var db = g.Database!;
        db.Sql("KILL " + Assert.Single(db.Query($"SELECT IS_USED_LOCK({LockName(db)})")));

        var (code, ready) = await Ready(g);
        Assert.Equal(HttpStatusCode.ServiceUnavailable, code);
        var status = await (await Api.Send(g, HttpMethod.Get, "/api/v2/admin/status", admin: admin)).Json();
        Assert.False(status.GetProperty("issuing_enabled").GetBoolean());
        var ledger = status.GetProperty("ledger");
        Assert.Equal(LedgerStatus.Unavailable, ledger.GetProperty("status").GetString());
        Assert.Equal("storage_unavailable", ledger.GetProperty("reason_code").GetString());
        Assert.Equal(LedgerStatus.Unavailable, ready.GetProperty("ledger_status").GetString());
        await Assert.ThrowsAsync<GuardianException>(() => g.Ledger.IssueAsync(TestGuardian.Content()));
        Assert.Equal(3, g.Lines().Length);
    }

    [MySqlFact]
    public async Task Database_down_answers_503_without_internal_detail()
    {
        await using var g = await Running();
        var secret = await Api.CreateOperator(g);
        var admin = await Api.SignIn(g, secret);
        var client = TestClient.Register(g);
        Down(g);

        var calls = new List<Task<HttpResponseMessage>>
        {
            Api.Send(g, HttpMethod.Get, "/api/v2/admin/status", admin: admin),
            Api.Send(g, HttpMethod.Get, "/api/v2/admin/session", admin: admin),
            Api.Send(g, HttpMethod.Get, "/api/v2/admin/clients", admin: admin),
            Api.Send(g, HttpMethod.Get, "/api/v2/admin/audit", admin: admin),
            Api.Send(g, HttpMethod.Post, $"/api/v2/admin/clients/{client.Id}/revoke", admin: admin),
            Api.Send(g, HttpMethod.Post, "/api/v2/admin/seals", Api.OperatorSeal(), admin: admin),
            client.SendAsync(g, client.Request(g)),
        };
        // More login attempts than the limit, one at a time: an outage must not lock the operator out.
        for (var i = 0; i < 8; i++)
        {
            var login = Api.Login(g, "operador", TestGuardian.Password, Api.Code(g, secret));
            await login;
            calls.Add(login);
        }
        foreach (var call in calls)
        {
            var response = await call;
            var text = await response.Content.ReadAsStringAsync();
            Assert.True(response.StatusCode == HttpStatusCode.ServiceUnavailable,
                $"{response.RequestMessage!.Method} {response.RequestMessage.RequestUri!.AbsolutePath}: "
                + $"{(int)response.StatusCode} {text}");
            foreach (var detail in new[] { "MySql", g.Database!.Name, g.Database.App, "Exception", "127.0.0.1" })
                Assert.DoesNotContain(detail, text);
            Assert.True(JsonDocument.Parse(text).RootElement.GetProperty("error").GetProperty("message")
                .GetString()!.Length > 20);
        }

        Up(g);
        await UntilReady(g);
        g.Clock.Advance(TimeSpan.FromSeconds(31));
        await Api.SignIn(g, secret);
    }

    [MySqlFact]
    public async Task Emission_resumes_by_itself_when_the_database_returns()
    {
        await using var g = await Running();
        Down(g);
        await StaysStopped(g);
        // A verification asked during the outage must not turn it into a permanent stop.
        await g.Ledger.VerifyAsync();

        Up(g);
        await UntilReady(g);
        Assert.Equal(LedgerStatus.Intact, g.Ledger.Current.Status);
        Assert.Null(g.Ledger.Current.ReasonCode);
        Assert.Equal(4, (await g.IssueAsync(1))[0].Payload.LedgerSequence);
    }

    [MySqlFact]
    public async Task It_does_not_resume_while_another_instance_holds_the_lock()
    {
        await using var g = await Running();
        var db = g.Database!;
        Down(g);
        using var other = db.Admin();
        TestMySql.Execute(other, $"DO GET_LOCK({LockName(db)}, 5)");
        Assert.Single(db.Query($"SELECT IS_USED_LOCK({LockName(db)})"), owner => owner == other.ServerThread.ToString());
        Up(g);
        await StaysStopped(g);

        TestMySql.Execute(other, $"DO RELEASE_LOCK({LockName(db)})");
        await UntilReady(g);
    }

    [MySqlFact]
    public async Task Records_written_by_another_instance_during_the_outage_keep_it_stopped()
    {
        await using var g = await Running();
        Down(g);
        // A second service on the same database (with its own account access) takes the lock and emits.
        var db = g.Database!;
        db.Sql($"GRANT SELECT, INSERT, UPDATE ON `{db.Name.Replace("_", "\\_")}`.* TO '{db.Backup}'@'127.0.0.1'");
        var config = new Dictionary<string, string?>(g.Config) { ["Guardian:MySql:User"] = db.Backup };
        var secrets = new MapSecrets();
        foreach (var pair in g.Secrets) secrets[pair.Key] = pair.Value;
        secrets["STK_GUARDIAN_DB_PASSWORD"] = db.BackupPassword;
        var second = Stk.Api.VpsGuardian.GuardianApp.Create([], configuration: c =>
                Microsoft.Extensions.Configuration.MemoryConfigurationBuilderExtensions.AddInMemoryCollection(c, config),
            overrides: s => s.AddSingleton<ISecretSource>(secrets));
        await Stk.Api.VpsGuardian.GuardianApp.StartVerificationAsync(second);
        await second.Services.GetRequiredService<LedgerService>().IssueAsync(TestGuardian.Content());
        await second.DisposeAsync();

        Up(g);
        await UntilDiverged(g);
        await StaysStopped(g);
        Assert.Equal("changed_during_outage", g.Ledger.Current.ReasonCode);
        Assert.Equal(4, g.Lines().Length);
    }

    [MySqlTheory]
    [InlineData("older-backup")]
    [InlineData("older-backup-and-checkpoint")]
    [InlineData("altered-record")]
    [InlineData("altered-middle-column")]
    public async Task A_database_that_changed_during_the_outage_keeps_it_stopped(string change)
    {
        await using var g = await TestGuardian.RunningAsync(x => x.Config["Guardian:ResumeSeconds"] = "1");
        await g.IssueAsync(2);
        var oldCheckpoint = File.ReadAllBytes(g.CheckpointFile);
        await g.IssueAsync(2);
        var db = g.Database!;
        Down(g);
        switch (change)
        {
            case "older-backup": db.Sql("DELETE FROM guardian_ledger WHERE seq > 2"); break;
            case "older-backup-and-checkpoint":
                db.Sql("DELETE FROM guardian_ledger WHERE seq > 2");
                File.WriteAllBytes(g.CheckpointFile, oldCheckpoint);
                break;
            case "altered-record":
                db.Sql("UPDATE guardian_ledger SET record_hash = REPEAT('c', 64) WHERE seq = 2");
                break;
            case "altered-middle-column":
                db.Sql("UPDATE guardian_ledger SET nonce = 'outro-nonce-escondido' WHERE seq = 2");
                break;
        }
        Up(g);
        var damaged = g.LedgerContent();

        await UntilDiverged(g);
        await StaysStopped(g);
        Assert.Equal(damaged, g.LedgerContent());
    }

    /// <summary>Behaves like the real ledger, but loses the answer of the next append after it was stored.</summary>
    public class LostAnswer : DispatchProxy
    {
        public IGuardianLedger Inner = null!;
        public bool Armed;

        protected override object? Invoke(MethodInfo? method, object?[]? args)
        {
            object? result;
            try { result = method!.Invoke(Inner, args); }
            catch (TargetInvocationException e) when (e.InnerException is not null) { throw e.InnerException; }
            if (Armed && method.Name == nameof(IGuardianLedger.Append))
            {
                Armed = false;
                throw new StorageException("resposta perdida");
            }
            return result;
        }
    }

    [MySqlFact]
    public async Task A_record_stored_without_an_answer_is_accepted_on_resume()
    {
        var proxy = DispatchProxy.Create<IGuardianLedger, LostAnswer>();
        var lost = (LostAnswer)proxy;
        await using var g = new TestGuardian();
        g.Config["Guardian:ResumeSeconds"] = "1";
        g.Overrides = services => services.AddSingleton<IGuardianLedger>(p =>
        {
            lost.Inner = p.GetRequiredService<IGuardianStorage>().Ledger;
            return proxy;
        });
        await g.InitAsync();
        await g.StartAsync();
        await g.IssueAsync(2);

        lost.Armed = true;
        await Assert.ThrowsAsync<GuardianException>(() => g.Ledger.IssueAsync(TestGuardian.Content()));
        Assert.Equal(3, g.Lines().Length);
        await UntilReady(g);
        Assert.Equal(4, (await g.IssueAsync(1))[0].Payload.LedgerSequence);
        Assert.Equal(LedgerStatus.Intact, (await g.Ledger.VerifyAsync()).Status);
    }
}
