using System.Net;
using System.Security.Cryptography;
using System.Text.Json;
using System.Text.Json.Nodes;
using Stk.Guardian.Application;
using Stk.Guardian.Infrastructure;

namespace Stk.Guardian.Tests;

/// <summary>Sign in in two steps, MFA registration, recovery words and password recovery (2.3.0).</summary>
public class LoginTests
{
    private const string Status = "/api/v2/admin/status", Session = "/api/v2/admin/session";
    private const string NewPassword = "senha-nova-descartavel";

    private static string Error(JsonElement body) => body.GetProperty("error").GetProperty("code").GetString()!;

    private static string Words(JsonElement body) =>
        string.Join(' ', body.GetProperty("words").EnumerateArray().Select(w => w.GetString()));

    private static async Task<(string Cookie, JsonElement Body)> Step1(
        TestGuardian g, string password = TestGuardian.Password, string user = "operador")
    {
        var response = await Api.Password(g, user, password);
        var body = await response.Json();
        return (Api.PendingCookie(response), body);
    }

    /// <summary>Command, first sign in, MFA registration and confirmation of the words.</summary>
    private static async Task<(string Secret, string Words, Admin Admin)> Enrolled(TestGuardian g)
    {
        Assert.Equal(0, (await g.Command("criar-operador", "operador")).Code);
        var (cookie, body) = await Step1(g);
        var secret = body.GetProperty("secret").GetString()!;
        var response = await Api.Mfa(g, cookie, Api.Code(g, secret), "enroll");
        var words = Words(await response.Json());
        var admin = await Api.AdminOf(response);
        await Confirm(g, admin);
        return (secret, words, admin);
    }

    private static async Task Confirm(TestGuardian g, Admin admin) => Assert.Equal(HttpStatusCode.NoContent,
        (await Api.Send(g, HttpMethod.Post, "/api/v2/admin/recovery-words/confirm", new JsonObject(), admin: admin))
            .StatusCode);

    private static Task<HttpResponseMessage> Recover(
        TestGuardian g, string words, string code, string user = "operador", string password = NewPassword) =>
        Api.Anonymous(g, "/session/recover", new JsonObject
        {
            ["username"] = user, ["words"] = words, ["totp_code"] = code, ["new_password"] = password,
        });

    private static Task<HttpResponseMessage> LostPhone(TestGuardian g, string pending, string words) =>
        Api.Anonymous(g, "/session/lost-phone", new JsonObject { ["words"] = words }, pending);

    private static string Other(string phrase)
    {
        string other;
        do other = string.Join(' ', RecoveryWords.Generate()); while (other == phrase);
        return other;
    }

    private static OperatorRecord Record(TestGuardian g) => Api.Operators(g).FindActive("operador")!;

    private static void Later(TestGuardian g, int seconds = 30) => g.Clock.Advance(TimeSpan.FromSeconds(seconds));

    [Fact]
    public void Bip39_list_and_vectors_are_the_official_ones()
    {
        using var stream = typeof(RecoveryWords).Assembly.GetManifestResourceStream("Stk.Guardian.Bip39.english.txt")!;
        Assert.Equal("2f5eed53a4727b4bf8880d8f3f199efc90e58503646d9ff8eff3a2ed3b24dbda",
            Convert.ToHexStringLower(SHA256.HashData(stream)));
        var vectors = new Dictionary<string, string>
        {
            ["00000000000000000000000000000000"] = string.Join(' ', Enumerable.Repeat("abandon", 11)) + " about",
            ["7f7f7f7f7f7f7f7f7f7f7f7f7f7f7f7f"] =
                "legal winner thank year wave sausage worth useful legal winner thank yellow",
            ["80808080808080808080808080808080"] =
                "letter advice cage absurd amount doctor acoustic avoid letter advice cage above",
            ["ffffffffffffffffffffffffffffffff"] = string.Join(' ', Enumerable.Repeat("zoo", 11)) + " wrong",
        };
        foreach (var (entropy, phrase) in vectors)
        {
            Assert.Equal(phrase, string.Join(' ', RecoveryWords.FromEntropy(Convert.FromHexString(entropy))));
            Assert.Equal(phrase, RecoveryWords.Normalize("  " + phrase.ToUpperInvariant().Replace(" ", " \n ") + " "));
        }
        for (var i = 0; i < 200; i++)
        {
            var phrase = string.Join(' ', RecoveryWords.Generate());
            Assert.Equal(phrase, RecoveryWords.Normalize(phrase));
        }
        foreach (var bad in new[]
                 {
                     null, "", "abandon", string.Join(' ', Enumerable.Repeat("abandon", 12)),
                     string.Join(' ', Enumerable.Repeat("zzzz", 12)), new string('a', 1000),
                 })
            Assert.Null(RecoveryWords.Normalize(bad));
    }

    [Fact]
    public async Task The_password_alone_opens_no_session()
    {
        await using var g = await TestGuardian.RunningAsync();
        var secret = await Api.CreateOperator(g);
        var response = await Api.Password(g, "operador", TestGuardian.Password);
        var body = await response.Json();
        Assert.Equal("mfa", body.GetProperty("next").GetString());
        // An operator with MFA never receives a secret again.
        Assert.Equal(JsonValueKind.Null, body.GetProperty("secret").ValueKind);
        Assert.Equal(JsonValueKind.Null, body.GetProperty("otpauth_uri").ValueKind);
        Assert.False(body.TryGetProperty("csrf_token", out _));
        var cookie = response.Headers.GetValues("Set-Cookie").Single();
        foreach (var flag in new[] { "__Host-stkg-pre=", "secure", "httponly", "samesite=strict", "path=/", "max-age=300" })
            Assert.Contains(flag, cookie, StringComparison.OrdinalIgnoreCase);

        var token = Api.PendingCookie(response).Split('=')[1];
        foreach (var forged in new[] { $"__Host-stkg-pre={token}", $"__Host-stkg={token}" })
            foreach (var path in new[] { Status, Session, "/api/v2/admin/seals", "/api/v2/admin/audit" })
                await (await Api.Send(g, HttpMethod.Get, path, change: r => r.Headers.Add("Cookie", forged)))
                    .Json(HttpStatusCode.Unauthorized);
        await (await Api.Anonymous(g, "/recovery-words", new JsonObject { ["totp_code"] = Api.Code(g, secret) },
            $"__Host-stkg={token}")).Json(HttpStatusCode.Unauthorized);

        // The old single request with the three fields is not accepted.
        await (await Api.Anonymous(g, "/session", new JsonObject
        {
            ["username"] = "operador", ["password"] = TestGuardian.Password, ["totp_code"] = Api.Code(g, secret),
        })).Json(HttpStatusCode.BadRequest);
    }

    [Fact]
    public async Task First_access_registers_mfa_and_gives_twelve_words_once()
    {
        await using var g = await TestGuardian.RunningAsync();
        var (code, output) = await g.Command("criar-operador", "operador");
        Assert.Equal(0, code);
        Assert.DoesNotContain("otpauth", output);
        Assert.False(OperatorService.HasMfa(Record(g)));

        var (cookie, body) = await Step1(g);
        Assert.Equal("enroll", body.GetProperty("next").GetString());
        var secret = body.GetProperty("secret").GetString()!;
        Assert.Contains($"secret={secret}&issuer=STK%20Guardian", body.GetProperty("otpauth_uri").GetString());
        // The pending registration cannot be used by the other steps.
        await (await Api.Mfa(g, cookie, Api.Code(g, secret))).Json(HttpStatusCode.Conflict);
        await (await LostPhone(g, cookie, Other(""))).Json(HttpStatusCode.Conflict);

        var wrong = Api.Code(g, secret) == "000000" ? "111111" : "000000";
        Assert.Equal("invalid_code", Error(await (await Api.Mfa(g, cookie, wrong, "enroll"))
            .Json(HttpStatusCode.Unauthorized)));
        Assert.False(OperatorService.HasMfa(Record(g)));

        var used = Api.Code(g, secret);
        var response = await Api.Mfa(g, cookie, used, "enroll");
        var session = await response.Json();
        var words = Words(session);
        Assert.Equal(words, RecoveryWords.Normalize(words));
        Assert.False(session.GetProperty("recovery_words").GetBoolean());
        var admin = await Api.AdminOf(response);
        Assert.Equal("", Record(g).RecoveryProtected);
        await Confirm(g, admin);
        Assert.True((await (await Api.Send(g, HttpMethod.Get, Session, admin: admin)).Json())
            .GetProperty("recovery_words").GetBoolean());
        await (await Api.Send(g, HttpMethod.Post, "/api/v2/admin/recovery-words/confirm", new JsonObject(), admin: admin))
            .Json(HttpStatusCode.Conflict);

        // The pending cookie is spent, the code of the registration cannot be used again.
        await (await Api.Mfa(g, cookie, used, "enroll")).Json(HttpStatusCode.Unauthorized);
        await (await Api.Login(g, "operador", TestGuardian.Password, used)).Json(HttpStatusCode.Unauthorized);
        var stored = g.Stored("operators") + g.Stored("audit");
        Assert.DoesNotContain(secret, stored);
        Assert.DoesNotContain(words, stored);
        foreach (var word in words.Split(' ').Where(w => w.Length > 5)) Assert.DoesNotContain(word, g.Stored("audit"));
        Assert.DoesNotContain(Convert.ToHexStringLower(SHA256.HashData(System.Text.Encoding.UTF8.GetBytes(words))), stored);
    }

    [Fact]
    public async Task An_account_with_mfa_cannot_register_again_with_the_password_alone()
    {
        await using var g = await TestGuardian.RunningAsync();
        await Api.CreateOperator(g);
        var (cookie, _) = await Step1(g);
        var before = Record(g);
        var secret = Totp.Base32(OperatorService.NewTotpSecret());
        await (await Api.Mfa(g, cookie, Api.Code(g, secret), "enroll")).Json(HttpStatusCode.Conflict);
        await (await Api.Mfa(g, cookie, "123456", "enroll")).Json(HttpStatusCode.Conflict);
        Assert.Equal(before, Record(g));

        // A secret that no longer decrypts is not "without MFA".
        g.NewStorage().Operators.Update(list =>
        {
            list[0] = list[0] with { TotpSecretProtected = Convert.ToBase64String(new byte[48]) };
            return true;
        });
        var (_, body) = await Step1(g);
        Assert.Equal("mfa", body.GetProperty("next").GetString());
    }

    [Fact]
    public async Task Pending_sign_in_expires_dies_after_wrong_codes_and_is_single_use()
    {
        await using var g = await TestGuardian.RunningAsync(t => t.Config["Guardian:Limits:LoginFailures"] = "100");
        var secret = await Api.CreateOperator(g);
        string Wrong() => Api.Code(g, secret) == "000000" ? "111111" : "000000";

        await (await Api.Anonymous(g, "/session/mfa", new JsonObject { ["totp_code"] = Api.Code(g, secret) }))
            .Json(HttpStatusCode.Unauthorized);

        var (cookie, _) = await Step1(g);
        g.Clock.Advance(PendingLogins.Lifetime);
        Assert.Equal("login_expired", Error(await (await Api.Mfa(g, cookie, Api.Code(g, secret)))
            .Json(HttpStatusCode.Unauthorized)));

        (cookie, _) = await Step1(g);
        for (var i = 1; i <= PendingLogins.MaxFailures; i++)
            Assert.Equal(i < PendingLogins.MaxFailures ? "invalid_code" : "login_expired",
                Error(await (await Api.Mfa(g, cookie, Wrong())).Json(HttpStatusCode.Unauthorized)));
        await (await Api.Mfa(g, cookie, Api.Code(g, secret))).Json(HttpStatusCode.Unauthorized);

        (cookie, _) = await Step1(g);
        await (await Api.Mfa(g, cookie, Api.Code(g, secret))).Json();
        Later(g);
        await (await Api.Mfa(g, cookie, Api.Code(g, secret))).Json(HttpStatusCode.Unauthorized);

        (cookie, _) = await Step1(g);
        Assert.Equal(HttpStatusCode.NoContent,
            (await Api.Anonymous(g, "/session/pending", null, cookie, method: HttpMethod.Delete)).StatusCode);
        await (await Api.Mfa(g, cookie, Api.Code(g, secret))).Json(HttpStatusCode.Unauthorized);

        // Every step checks the origin.
        (cookie, _) = await Step1(g);
        foreach (var path in new[] { "/session/mfa", "/session/enroll", "/session/lost-phone", "/session/recover" })
            await (await Api.Anonymous(g, path, new JsonObject(), cookie, "https://evil.example"))
                .Json(HttpStatusCode.Forbidden);

        Assert.Equal(0, (await g.Command("desativar-operador", "operador")).Code);
        await (await Api.Mfa(g, cookie, Api.Code(g, secret))).Json(HttpStatusCode.Unauthorized);
    }

    [Fact]
    public async Task The_right_password_does_not_clear_the_attempts_of_the_name()
    {
        await using var g = await TestGuardian.RunningAsync();
        var secret = await Api.CreateOperator(g);
        string Wrong() => Api.Code(g, secret) == "000000" ? "111111" : "000000";
        var cookie = "";
        for (var i = 0; i < 5; i++)
        {
            if (i % 2 == 0) (cookie, _) = await Step1(g);
            await (await Api.Mfa(g, cookie, Wrong())).Json(HttpStatusCode.Unauthorized);
        }
        Assert.Equal(HttpStatusCode.TooManyRequests,
            (await Api.Password(g, "operador", TestGuardian.Password)).StatusCode);
        Assert.Equal(HttpStatusCode.TooManyRequests, (await Api.Mfa(g, cookie, Api.Code(g, secret))).StatusCode);
        Assert.Equal(HttpStatusCode.TooManyRequests, (await Recover(g, Other(""), "123456")).StatusCode);

        // Only a completed second factor clears them.
        g.Clock.Advance(TimeSpan.FromMinutes(16));
        for (var i = 0; i < 4; i++) await (await Api.Password(g, "operador", "senha-errada-aqui")).Json(HttpStatusCode.Unauthorized);
        await (await Api.Login(g, "operador", TestGuardian.Password, Api.Code(g, secret))).Json();
        g.Clock.Advance(TimeSpan.FromMinutes(16)); // the address counter is not cleared by a sign in
        for (var i = 0; i < 5; i++) await (await Api.Password(g, "operador", "senha-errada-aqui")).Json(HttpStatusCode.Unauthorized);
        Assert.Equal(HttpStatusCode.TooManyRequests,
            (await Api.Password(g, "operador", TestGuardian.Password)).StatusCode);
    }

    [Fact]
    public async Task Lost_phone_needs_password_and_words_and_changes_nothing_until_the_new_mfa()
    {
        await using var g = await TestGuardian.RunningAsync(t => t.Config["Guardian:Limits:LoginFailures"] = "100");
        var (secret, words, admin) = await Enrolled(g);
        Later(g);
        var (cookie, _) = await Step1(g);
        Assert.Equal("invalid_words", Error(await (await LostPhone(g, cookie, Other(words)))
            .Json(HttpStatusCode.Unauthorized)));
        Assert.Equal("invalid_words_format", Error(await (await LostPhone(g, cookie, "abc def"))
            .Json(HttpStatusCode.BadRequest)));
        // Words without the password step are useless.
        await (await Api.Anonymous(g, "/session/lost-phone", new JsonObject { ["words"] = words }))
            .Json(HttpStatusCode.Unauthorized);

        var before = Record(g);
        var response = await LostPhone(g, cookie, words);
        var body = await response.Json();
        Assert.Equal("enroll", body.GetProperty("next").GetString());
        var newSecret = body.GetProperty("secret").GetString()!;
        Assert.NotEqual(secret, newSecret);
        Assert.Equal(before, Record(g));
        await (await Api.Send(g, HttpMethod.Get, Status, admin: admin)).Json();

        var enrolled = await Api.Mfa(g, Api.PendingCookie(response), Api.Code(g, newSecret), "enroll");
        var newWords = Words(await enrolled.Json());
        Assert.NotEqual(words, newWords);
        var newAdmin = await Api.AdminOf(enrolled);
        await (await Api.Send(g, HttpMethod.Get, Status, admin: admin)).Json(HttpStatusCode.Unauthorized);
        await (await Api.Send(g, HttpMethod.Get, Status, admin: newAdmin)).Json();
        await Confirm(g, newAdmin);

        Later(g);
        await (await Api.Login(g, "operador", TestGuardian.Password, Api.Code(g, secret))).Json(HttpStatusCode.Unauthorized);
        await (await Api.Login(g, "operador", TestGuardian.Password, Api.Code(g, newSecret))).Json();
        (cookie, _) = await Step1(g);
        await (await LostPhone(g, cookie, words)).Json(HttpStatusCode.Unauthorized);
        await (await LostPhone(g, cookie, newWords)).Json();
    }

    [Fact]
    public async Task Forgot_password_needs_words_and_code_and_drops_the_sessions()
    {
        await using var g = await TestGuardian.RunningAsync(t => t.Config["Guardian:Limits:LoginFailures"] = "100");
        var (secret, words, admin) = await Enrolled(g);
        Later(g);
        await (await Recover(g, words, Api.Code(g, secret), password: "curta")).Json(HttpStatusCode.BadRequest);
        await (await Recover(g, "doze palavras erradas", Api.Code(g, secret))).Json(HttpStatusCode.BadRequest);

        var code = Api.Code(g, secret);
        var response = await Recover(g, words, code);
        var newWords = Words(await response.Json());
        var newAdmin = await Api.AdminOf(response);
        Assert.NotEqual(words, newWords);
        await (await Api.Send(g, HttpMethod.Get, Status, admin: admin)).Json(HttpStatusCode.Unauthorized);
        await (await Api.Send(g, HttpMethod.Get, Status, admin: newAdmin)).Json();
        await (await Api.Password(g, "operador", TestGuardian.Password)).Json(HttpStatusCode.Unauthorized);
        // The words are spent even if the new ones are never confirmed; the code cannot be replayed.
        Later(g);
        await (await Recover(g, words, Api.Code(g, secret))).Json(HttpStatusCode.Unauthorized);
        await Confirm(g, newAdmin);
        await (await Recover(g, newWords, code)).Json(HttpStatusCode.Unauthorized);
        var (cookie, _) = await Step1(g, NewPassword);
        await (await Api.Mfa(g, cookie, Api.Code(g, secret))).Json();
        Later(g);
        await (await Recover(g, newWords, Api.Code(g, secret), password: TestGuardian.Password)).Json();
        Assert.DoesNotContain(NewPassword, g.Stored("audit") + g.Stored("operators"));
    }

    [Fact]
    public async Task Recovery_answers_the_same_whether_the_account_exists_or_not()
    {
        await using var g = await TestGuardian.RunningAsync(t => t.Config["Guardian:Limits:LoginFailures"] = "100");
        var (secret, words, _) = await Enrolled(g);
        var plain = await Api.CreateOperator(g, "semnada");
        Later(g);
        var answers = new[]
        {
            await Recover(g, words, "000000"),
            await Recover(g, Other(words), Api.Code(g, secret)),
            await Recover(g, words, Api.Code(g, secret), "ninguem"),
            await Recover(g, words, Api.Code(g, plain), "semnada"),
            await Recover(g, words, Api.Code(g, secret), "NAO VALE"),
        };
        var bodies = new HashSet<string>();
        foreach (var answer in answers) bodies.Add((await answer.Json(HttpStatusCode.Unauthorized)).GetRawText());
        Assert.Single(bodies);
        Assert.DoesNotContain("ninguem", g.Stored("audit"));
    }

    [Fact]
    public async Task New_words_from_the_panel_need_a_fresh_code_and_confirmation()
    {
        await using var g = await TestGuardian.RunningAsync(t => t.Config["Guardian:Limits:LoginFailures"] = "100");
        var secret = await Api.CreateOperator(g);
        var admin = await Api.SignIn(g, secret);
        var used = Api.Code(g, secret);
        Task<HttpResponseMessage> Generate(string code, Action<HttpRequestMessage>? change = null) => Api.Send(
            g, HttpMethod.Post, "/api/v2/admin/recovery-words", new JsonObject { ["totp_code"] = code },
            admin: admin, change: change);

        Assert.Equal("invalid_code", Error(await (await Generate(used)).Json(HttpStatusCode.Forbidden)));
        await (await Generate(used, r => r.Headers.Remove("X-CSRF-Token"))).Json(HttpStatusCode.Forbidden);
        Later(g);
        var words = Words(await (await Generate(Api.Code(g, secret))).Json());
        Assert.Equal("", Record(g).RecoveryProtected);
        await Confirm(g, admin);
        Assert.True(Api.Operators(g).WordsMatch(Record(g), words));

        // The words in use stay valid until the new ones are confirmed.
        Later(g);
        var next = Words(await (await Generate(Api.Code(g, secret))).Json());
        Assert.True(Api.Operators(g).WordsMatch(Record(g), words));
        await Confirm(g, admin);
        Assert.False(Api.Operators(g).WordsMatch(Record(g), words));
        Assert.True(Api.Operators(g).WordsMatch(Record(g), next));
    }

    [Fact]
    public async Task Concurrent_requests_use_a_code_or_the_words_only_once()
    {
        await using var g = await TestGuardian.RunningAsync(t => t.Config["Guardian:Limits:LoginFailures"] = "1000");
        var (secret, words, _) = await Enrolled(g);
        Later(g);

        var pending = new[] { await Step1(g), await Step1(g), await Step1(g) };
        var code = Api.Code(g, secret);
        var results = await Task.WhenAll(Enumerable.Range(0, 12).Select(i => Api.Mfa(g, pending[i % 3].Cookie, code)));
        Assert.Single(results, r => r.StatusCode == HttpStatusCode.OK);

        Later(g);
        code = Api.Code(g, secret);
        results = await Task.WhenAll(Enumerable.Range(0, 8)
            .Select(i => Recover(g, words, code, password: NewPassword + i)));
        Assert.Single(results, r => r.StatusCode == HttpStatusCode.OK);
        Assert.All(results, r => Assert.True(r.StatusCode is HttpStatusCode.OK or HttpStatusCode.Unauthorized));

        Assert.Equal(0, (await g.Command("redefinir-acesso", "operador")).Code);
        var enroll = new[] { await Step1(g), await Step1(g), await Step1(g) };
        results = await Task.WhenAll(enroll.Select(e =>
            Api.Mfa(g, e.Cookie, Api.Code(g, e.Body.GetProperty("secret").GetString()!), "enroll")));
        Assert.Single(results, r => r.StatusCode == HttpStatusCode.OK);
    }

    [Fact]
    public async Task Parallel_guesses_do_not_pass_the_limit()
    {
        await using var g = await TestGuardian.RunningAsync();
        var secret = await Api.CreateOperator(g);
        var (cookie, _) = await Step1(g);
        var wrong = Api.Code(g, secret) == "000000" ? "111111" : "000000";
        var results = await Task.WhenAll(Enumerable.Range(0, 40).Select(_ => Api.Mfa(g, cookie, wrong)));
        var messages = new List<string>();
        foreach (var r in results.Where(r => r.StatusCode == HttpStatusCode.Unauthorized))
            messages.Add(Error(await r.Json(HttpStatusCode.Unauthorized)));
        Assert.True(messages.Count(m => m == "invalid_code") < PendingLogins.MaxFailures);
        await (await Api.Mfa(g, cookie, Api.Code(g, secret))).Content.ReadAsStringAsync();
        Assert.Equal(HttpStatusCode.TooManyRequests,
            (await Api.Password(g, "operador", TestGuardian.Password)).StatusCode);
    }

    [Fact]
    public async Task The_server_command_resets_the_access()
    {
        await using var g = await TestGuardian.RunningAsync(t => t.Config["Guardian:Limits:LoginFailures"] = "100");
        var (secret, words, admin) = await Enrolled(g);
        var (code, output) = await g.Command("redefinir-acesso", "operador");
        Assert.Equal(0, code);
        Assert.Contains("MFA", output);
        await (await Api.Send(g, HttpMethod.Get, Status, admin: admin)).Json(HttpStatusCode.Unauthorized);
        Later(g);
        await (await Recover(g, words, Api.Code(g, secret))).Json(HttpStatusCode.Unauthorized);
        var (_, body) = await Step1(g);
        Assert.Equal("enroll", body.GetProperty("next").GetString());
        Assert.Contains("operator.reset", g.Stored("audit"));
        await Assert.ThrowsAsync<Stk.Api.VpsGuardian.ConfigurationException>(() =>
            g.Command("redefinir-acesso", "ninguem"));
    }

    [FileOnlyFact]
    public async Task An_operators_file_of_2_2_still_signs_in()
    {
        await using var g = await TestGuardian.RunningAsync();
        var secret = await Api.CreateOperator(g);
        var file = Path.Combine(g.Data, "operators.json");
        var list = JsonNode.Parse(File.ReadAllText(file))!.AsArray();
        foreach (var item in list) Assert.True(item!.AsObject().Remove("recovery_protected"));
        File.WriteAllText(file, list.ToJsonString());
        var response = await Api.Login(g, "operador", TestGuardian.Password, Api.Code(g, secret));
        Assert.False((await response.Json()).GetProperty("recovery_words").GetBoolean());
    }

    [MySqlFact]
    public async Task Schema_1_is_refused_and_migrated_keeping_the_operator()
    {
        await using var g = await TestGuardian.RunningAsync();
        var secret = await Api.CreateOperator(g);
        await g.StopAsync();
        g.Database!.Sql("ALTER TABLE guardian_operator DROP COLUMN recovery_protected");
        g.Database.Sql("DELETE FROM guardian_schema WHERE version = 2");
        g.Database.Sql("INSERT INTO guardian_schema VALUES (1, '2026-01-01T00:00:00.000Z')");
        var error = await Assert.ThrowsAsync<Stk.Api.VpsGuardian.ConfigurationException>(() => g.StartAsync());
        Assert.Contains("migrar", error.Message);
        await g.StopAsync();
        Assert.Equal(0, (await g.Command("migrar")).Code);
        Assert.Equal(0, (await g.Command("migrar")).Code);
        await g.StartAsync();
        await Api.SignIn(g, secret);
    }
}
