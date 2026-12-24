using System.Net;
using System.Text.Json;

namespace Stk.Guardian.Tests;

/// <summary>A revocation whose write fails: in the file storage and in MySQL.</summary>
public class RevocationTests
{
    /// <summary>Makes only the writing of credentials fail; returns how to undo it.</summary>
    private static Action BreakWrites(TestGuardian g)
    {
        if (g.Database is { } db)
        {
            var on = $"ON `{db.Name}`.guardian_client";
            db.Sql($"REVOKE UPDATE {on} FROM '{db.App}'@'127.0.0.1'");
            return () => db.Sql($"GRANT UPDATE {on} TO '{db.App}'@'127.0.0.1'");
        }
        var path = Path.Combine(g.Data, "clients.json");
        var content = File.ReadAllBytes(path);
        File.Delete(path);
        Directory.CreateDirectory(path);
        return () =>
        {
            Directory.Delete(path);
            File.WriteAllBytes(path, content);
        };
    }

    private sealed record Setup(TestGuardian Guardian, TestClient Client, string Secret) : IAsyncDisposable
    {
        public Admin Admin { get; set; } = null!;
        public ValueTask DisposeAsync() => Guardian.DisposeAsync();

        public async Task SignIn()
        {
            Guardian.Clock.Advance(TimeSpan.FromSeconds(31));
            Admin = await Api.SignIn(Guardian, Secret);
        }

        public Task<HttpResponseMessage> Revoke() => Api.Send(Guardian, HttpMethod.Post,
            $"/api/v2/admin/clients/{Client.Id}/revoke", admin: Admin);

        public async Task<string> Status()
        {
            var list = await (await Api.Send(Guardian, HttpMethod.Get, "/api/v2/admin/clients", admin: Admin)).Json();
            return Assert.Single(list.GetProperty("items").EnumerateArray()).GetProperty("status").GetString()!;
        }

        public async Task<HttpStatusCode> Emit() =>
            (await Client.SendAsync(Guardian, Client.Request(Guardian))).StatusCode;
    }

    private static async Task<Setup> Running(int retrySeconds)
    {
        var g = await TestGuardian.RunningAsync(x => x.Config["Guardian:ResumeSeconds"] = retrySeconds.ToString());
        var setup = new Setup(g, TestClient.Register(g), await Api.CreateOperator(g));
        await setup.SignIn();
        Assert.Equal(HttpStatusCode.Created, await setup.Emit());
        return setup;
    }

    private static async Task RefusedAsPending(HttpResponseMessage response)
    {
        var error = (await response.Json(HttpStatusCode.ServiceUnavailable)).GetProperty("error");
        Assert.Equal("revocation_pending", error.GetProperty("code").GetString());
        Assert.Contains("confira", error.GetProperty("message").GetString(), StringComparison.OrdinalIgnoreCase);
    }

    [Fact]
    public async Task Blocked_at_once_and_written_later_by_the_service()
    {
        await using var s = await Running(retrySeconds: 1);
        var repair = BreakWrites(s.Guardian);

        await RefusedAsPending(await s.Revoke());
        Assert.Equal(HttpStatusCode.Unauthorized, await s.Emit());
        Assert.Equal("revocation_pending", await s.Status());
        // Asking again tries to write again: it must not answer 200 out of memory alone.
        await RefusedAsPending(await s.Revoke());

        repair();
        var limit = DateTime.UtcNow.AddSeconds(20);
        while (await s.Status() != "revoked")
        {
            Assert.True(DateTime.UtcNow < limit, "a gravação pendente não foi refeita");
            await Task.Delay(200);
        }
        await s.Guardian.RestartAsync();
        await s.SignIn();
        Assert.Equal("revoked", await s.Status());
        Assert.Equal(HttpStatusCode.Unauthorized, await s.Emit());
    }

    [Fact]
    public async Task Asking_again_writes_it()
    {
        await using var s = await Running(retrySeconds: 3600);
        var repair = BreakWrites(s.Guardian);
        await RefusedAsPending(await s.Revoke());
        repair();

        var revoked = await (await s.Revoke()).Json();
        Assert.Equal("revoked", revoked.GetProperty("status").GetString());
        await s.Guardian.RestartAsync();
        Assert.Equal(HttpStatusCode.Unauthorized, await s.Emit());
    }

    /// <summary>The documented limit: nothing can remember a revocation that was never written.</summary>
    [Fact]
    public async Task Restart_while_still_pending_brings_the_credential_back()
    {
        await using var s = await Running(retrySeconds: 3600);
        var repair = BreakWrites(s.Guardian);
        await RefusedAsPending(await s.Revoke());
        await s.Guardian.StopAsync();
        repair();
        await s.Guardian.StartAsync();
        await s.SignIn();

        Assert.Equal("active", await s.Status());
        Assert.Equal(HttpStatusCode.Created, await s.Emit());
        await (await s.Revoke()).Json();
        Assert.Equal(HttpStatusCode.Unauthorized, await s.Emit());
    }
}
