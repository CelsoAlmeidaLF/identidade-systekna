using System.Net;
using System.Text.Json;
using System.Text.Json.Nodes;
using Stk.Guardian.Application;
using Stk.Guardian.Domain;
using Stk.Guardian.Infrastructure;

namespace Stk.Guardian.Tests;

/// <summary>CT13 and CA11.</summary>
public class AdminTests
{
    private const string Session = "/api/v2/admin/session", Status = "/api/v2/admin/status", Seals = "/api/v2/admin/seals";

    [Fact]
    public async Task Ct13_without_login_nothing_is_read_or_issued()
    {
        await using var g = await TestGuardian.RunningAsync();
        foreach (var path in new[] { Session, Status, Seals, "/api/v2/admin/history", "/api/v2/admin/clients", "/api/v2/admin/audit" })
            await (await g.Http.GetAsync(path)).Json(HttpStatusCode.Unauthorized);
        foreach (var path in new[] { Seals, "/api/v2/admin/clients", "/api/v2/admin/ledger/verify" })
            await (await Api.Send(g, HttpMethod.Post, path, Api.OperatorSeal())).Json(HttpStatusCode.Unauthorized);
        await (await Api.Send(g, HttpMethod.Get, Status, admin: new Admin("__Host-stkg=" + new string('a', 64), "x")))
            .Json(HttpStatusCode.Unauthorized);
        Assert.Empty(g.Lines());
    }

    [Fact]
    public async Task Ct13_csrf_origin_and_foreign_host_are_refused()
    {
        await using var g = await TestGuardian.RunningAsync();
        var secret = await Api.CreateOperator(g);
        var response = await Api.Login(g, "operador", TestGuardian.Password, Api.Code(g, secret));
        var cookie = response.Headers.GetValues("Set-Cookie").Single(c => c.StartsWith("__Host-stkg=", StringComparison.Ordinal));
        foreach (var flag in new[] { "secure", "httponly", "samesite=strict", "path=/" })
            Assert.Contains(flag, cookie, StringComparison.OrdinalIgnoreCase);
        var admin = new Admin(cookie.Split(';')[0], (await response.Json()).GetProperty("csrf_token").GetString()!);

        await (await Api.Send(g, HttpMethod.Post, Seals, Api.OperatorSeal(), admin: admin with { Csrf = "errado" }))
            .Json(HttpStatusCode.Forbidden);
        await (await Api.Send(g, HttpMethod.Post, Seals, Api.OperatorSeal(), admin: admin,
            change: r => r.Headers.Remove("X-CSRF-Token"))).Json(HttpStatusCode.Forbidden);
        foreach (var origin in new[] { "https://evil.example", "null", g.BaseUrl + ".evil.example" })
            await (await Api.Send(g, HttpMethod.Post, Seals, Api.OperatorSeal(), admin: admin, change: r =>
            {
                r.Headers.Remove("Origin");
                r.Headers.Add("Origin", origin);
            })).Json(HttpStatusCode.Forbidden);
        await (await Api.Password(g, "operador", TestGuardian.Password, "https://evil.example"))
            .Json(HttpStatusCode.Forbidden);

        var foreign = await Api.Send(g, HttpMethod.Get, Status, admin: admin, change: r => r.Headers.Host = "evil.example");
        Assert.Equal(HttpStatusCode.BadRequest, foreign.StatusCode);

        // A form post cannot be used against the API.
        var form = await Api.Send(g, HttpMethod.Post, Seals, admin: admin,
            change: r => r.Content = new FormUrlEncodedContent([new("nonce", "x")]));
        Assert.Equal(HttpStatusCode.UnsupportedMediaType, form.StatusCode);
        Assert.Empty(g.Lines());

        var seal = await (await Api.Send(g, HttpMethod.Post, Seals, Api.OperatorSeal(), admin: admin))
            .Json(HttpStatusCode.Created);
        Assert.Equal("operator", seal.GetProperty("payload").GetProperty("origin").GetString());
        Assert.Equal(JsonValueKind.Null, seal.GetProperty("payload").GetProperty("client_did").ValueKind);
    }

    [Fact]
    public async Task Ct13_sessions_expire_by_inactivity_total_time_logout_and_disabled_operator()
    {
        await using var g = await TestGuardian.RunningAsync();
        var secret = await Api.CreateOperator(g);
        var admin = await Api.SignIn(g, secret);
        async Task<DateTimeOffset> Expires() => DateTimeOffset.Parse(
            (await (await Api.Send(g, HttpMethod.Get, Session, admin: admin)).Json()).GetProperty("expires_at_utc").GetString()!);
        var start = g.Clock.UtcNow;
        Assert.InRange(await Expires() - start, TimeSpan.FromMinutes(29.9), TimeSpan.FromMinutes(30));

        // Status polling alone does not keep the session alive.
        g.Clock.Advance(TimeSpan.FromMinutes(20));
        await (await Api.Send(g, HttpMethod.Get, Status, admin: admin)).Json();
        g.Clock.Advance(TimeSpan.FromMinutes(11));
        await (await Api.Send(g, HttpMethod.Get, Status, admin: admin)).Json(HttpStatusCode.Unauthorized);

        // Constant activity cannot pass the 8 h limit, and expires_at_utc reports the nearest limit.
        admin = await Api.SignIn(g, secret);
        start = g.Clock.UtcNow;
        for (var i = 0; i < 16; i++)
        {
            g.Clock.Advance(TimeSpan.FromMinutes(29));
            await (await Api.Send(g, HttpMethod.Get, Seals, admin: admin)).Json();
            await (await Api.Send(g, HttpMethod.Get, Status, admin: admin)).Json();
        }
        Assert.InRange(await Expires() - start, TimeSpan.FromHours(7.99), TimeSpan.FromHours(8));
        g.Clock.Advance(TimeSpan.FromMinutes(17));
        await (await Api.Send(g, HttpMethod.Get, Seals, admin: admin)).Json(HttpStatusCode.Unauthorized);

        g.Clock.Advance(TimeSpan.FromMinutes(1));
        admin = await Api.SignIn(g, secret);
        Assert.Equal(HttpStatusCode.NoContent, (await Api.Send(g, HttpMethod.Delete, Session, admin: admin)).StatusCode);
        await (await Api.Send(g, HttpMethod.Get, Session, admin: admin)).Json(HttpStatusCode.Unauthorized);

        g.Clock.Advance(TimeSpan.FromMinutes(1));
        admin = await Api.SignIn(g, secret);
        Assert.Equal(0, (await g.Command("desativar-operador", "operador")).Code);
        await (await Api.Send(g, HttpMethod.Get, Session, admin: admin)).Json(HttpStatusCode.Unauthorized);
        g.Clock.Advance(TimeSpan.FromMinutes(1));
        await (await Api.Login(g, "operador", TestGuardian.Password, Api.Code(g, secret))).Json(HttpStatusCode.Unauthorized);
    }

    [Fact]
    public async Task Login_failures_look_the_same_codes_are_single_use_and_attempts_are_limited()
    {
        await using var g = await TestGuardian.RunningAsync();
        var secret = await Api.CreateOperator(g);
        var code = Api.Code(g, secret);
        await (await Api.Login(g, "operador", TestGuardian.Password, code)).Json();
        var replay = await (await Api.Login(g, "operador", TestGuardian.Password, code)).Json(HttpStatusCode.Unauthorized);
        Assert.Equal("invalid_code", replay.GetProperty("error").GetProperty("code").GetString());
        var unknown = await (await Api.Password(g, "ninguem", TestGuardian.Password)).Json(HttpStatusCode.Unauthorized);
        var wrong = await (await Api.Password(g, "operador", "senha-errada-mesmo")).Json(HttpStatusCode.Unauthorized);
        Assert.Equal(wrong.GetRawText(), unknown.GetRawText());

        g.Clock.Advance(TimeSpan.FromMinutes(16));
        for (var i = 0; i < 5; i++)
            await (await Api.Login(g, "operador", "senha-errada-mesmo", Api.Code(g, secret))).Json(HttpStatusCode.Unauthorized);
        var blocked = await Api.Login(g, "operador", TestGuardian.Password, Api.Code(g, secret));
        Assert.Equal(HttpStatusCode.TooManyRequests, blocked.StatusCode);
        Assert.NotNull(blocked.Headers.RetryAfter);
        // The address is limited too, whatever the name.
        Assert.Equal(HttpStatusCode.TooManyRequests, (await Api.Login(g, "outro", "x", "000000")).StatusCode);
        g.Clock.Advance(TimeSpan.FromMinutes(16));
        await (await Api.Login(g, "operador", TestGuardian.Password, Api.Code(g, secret))).Json();

        var audit = g.Stored("audit");
        var operators = g.Stored("operators");
        foreach (var text in new[] { audit, operators })
        {
            Assert.DoesNotContain(TestGuardian.Password, text);
            Assert.DoesNotContain(secret, text);
        }
        Assert.DoesNotContain("ninguem", audit);
    }

    [Fact]
    public async Task Panel_routes_return_the_real_state_lists_clients_and_audit()
    {
        await using var g = await TestGuardian.RunningAsync();
        var admin = await Api.SignIn(g, await Api.CreateOperator(g));
        await g.IssueAsync(5);

        var status = await (await Api.Send(g, HttpMethod.Get, Status, admin: admin)).Json();
        Assert.True(status.GetProperty("issuing_enabled").GetBoolean());
        Assert.Equal(5, status.GetProperty("ledger").GetProperty("records").GetInt32());
        Assert.Equal("match", status.GetProperty("ledger").GetProperty("checkpoint_status").GetString());
        Assert.Equal(g.Ledger.HeadHash, status.GetProperty("head_hash").GetString());

        var page = await (await Api.Send(g, HttpMethod.Get, Seals + "?limit=2", admin: admin)).Json();
        Assert.Equal(5, page.GetProperty("items")[0].GetProperty("payload").GetProperty("ledger_sequence").GetInt32());
        Assert.Equal(4, page.GetProperty("next_before").GetInt32());
        page = await (await Api.Send(g, HttpMethod.Get, Seals + "?before=4&limit=10", admin: admin)).Json();
        Assert.Equal(3, page.GetProperty("items").GetArrayLength());
        Assert.Equal(JsonValueKind.Null, page.GetProperty("next_before").ValueKind);
        foreach (var query in new[] { "?limit=0", "?limit=101", "?before=x" })
            await (await Api.Send(g, HttpMethod.Get, Seals + query, admin: admin)).Json(HttpStatusCode.BadRequest);
        await (await Api.Send(g, HttpMethod.Get, Seals + "/VG-nada", admin: admin)).Json(HttpStatusCode.NotFound);

        var did = new TestClient().Did;
        var created = await (await Api.Send(g, HttpMethod.Post, "/api/v2/admin/clients",
            new JsonObject { ["name"] = "Cliente", ["client_did"] = did }, admin: admin)).Json(HttpStatusCode.Created);
        Assert.StartsWith("stkg_", created.GetProperty("credential").GetString());
        var id = created.GetProperty("credential_id").GetString();
        var list = await (await Api.Send(g, HttpMethod.Get, "/api/v2/admin/clients", admin: admin)).Json();
        Assert.False(list.GetProperty("items")[0].TryGetProperty("secret_sha256", out _));
        Assert.False(list.GetProperty("items")[0].TryGetProperty("credential", out _));
        var revoked = await (await Api.Send(g, HttpMethod.Post, $"/api/v2/admin/clients/{id}/revoke", admin: admin)).Json();
        Assert.Equal("revoked", revoked.GetProperty("status").GetString());
        await (await Api.Send(g, HttpMethod.Post, "/api/v2/admin/clients/nada/revoke", admin: admin))
            .Json(HttpStatusCode.NotFound);
        await (await Api.Send(g, HttpMethod.Post, "/api/v2/admin/clients",
            new JsonObject { ["name"] = "x", ["client_did"] = "did:key:z6Mk0000" }, admin: admin))
            .Json(HttpStatusCode.BadRequest);

        var verified = await (await Api.Send(g, HttpMethod.Post, "/api/v2/admin/ledger/verify", admin: admin)).Json();
        Assert.Equal("intact", verified.GetProperty("status").GetString());
        var audit = await (await Api.Send(g, HttpMethod.Get, "/api/v2/admin/audit?limit=200", admin: admin)).Json();
        var actions = audit.GetProperty("items").EnumerateArray().Select(i => i.GetProperty("action").GetString()).ToHashSet();
        Assert.Superset(new HashSet<string?> { "session.login", "client.create", "client.revoke", "ledger.verify", "ledger.init" },
            actions);
    }

    [Fact]
    public async Task Operator_rules_are_enforced()
    {
        await using var g = new TestGuardian();
        await Api.CreateOperator(g);
        await Assert.ThrowsAsync<GuardianException>(() => g.Command("criar-operador", "operador"));
        await Assert.ThrowsAsync<GuardianException>(() => g.Command("criar-operador", "A B"));
        var operators = new OperatorService(g.NewStorage().Operators, new Pbkdf2PasswordHasher(),
            new AesGcmSecretProtector(g.Secrets), g.Clock);
        Assert.Throws<GuardianException>(() => operators.Create("curta", "12345678901"));
        Assert.Throws<GuardianException>(() => operators.Disable("ninguem"));
        Assert.Equal(64, (await g.Command("qualquer-coisa")).Code);
    }
}
