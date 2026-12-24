using System.Net;
using System.Net.Http.Headers;
using System.Security.Cryptography;
using System.Text;
using System.Text.Json;
using System.Text.Json.Nodes;
using Microsoft.AspNetCore.Builder;
using Microsoft.Extensions.Configuration;
using Microsoft.Extensions.DependencyInjection;
using Org.BouncyCastle.Crypto.Parameters;
using Org.BouncyCastle.Math.EC.Rfc8032;
using Stk.Api.VpsGuardian;
using Stk.Guardian.Application;
using Stk.Guardian.Domain;
using Stk.Guardian.Infrastructure;

namespace Stk.Guardian.Tests;

public sealed class FakeClock : IClock
{
    private DateTimeOffset _now = DateTimeOffset.UtcNow;
    public DateTimeOffset UtcNow => _now;
    public void Advance(TimeSpan time) => _now += time;
}

public sealed class MapSecrets : Dictionary<string, string?>, ISecretSource
{
    public string? Get(string name) => TryGetValue(name, out var value) ? value : null;
}

/// <summary>A disposable Guardian in a temporary folder, with keys and secrets generated here.</summary>
public sealed class TestGuardian : IAsyncDisposable
{
    public const string Password = "senha-descartavel-de-teste";
    public string Root { get; } = Directory.CreateTempSubdirectory("guardian-test-").FullName;
    public string Data => Path.Combine(Root, "data");
    public string Outside => Path.Combine(Root, "outside");
    public string LedgerFile => Path.Combine(Data, "ledger-v2.jsonl");
    public string CheckpointFile => Path.Combine(Outside, "checkpoint.json");
    public string KeyringFile => Path.Combine(Data, "keyring.json");
    public MapSecrets Secrets { get; } = new();
    public FakeClock Clock { get; } = new();
    public Dictionary<string, string?> Config { get; } = new();
    public TestDatabase? Database { get; }
    public bool IsMySql => Database is not null;
    public WebApplication? App { get; private set; }
    public HttpClient Http { get; private set; } = null!;
    public string BaseUrl { get; private set; } = "";
    /// <summary>Extra replacements of services, applied at the next start.</summary>
    public Action<IServiceCollection>? Overrides { get; set; }

    public TestGuardian(bool? mysql = null)
    {
        Directory.CreateDirectory(Data);
        Directory.CreateDirectory(Outside);
        Secrets["STK_GUARDIAN_DATA_KEY"] = Convert.ToBase64String(RandomNumberGenerator.GetBytes(32));
        Secrets["STK_GUARDIAN_KEY_PASSWORD"] = Convert.ToHexString(RandomNumberGenerator.GetBytes(16));
        Config["Guardian:DataDir"] = Data;
        Config["Guardian:CheckpointDir"] = Outside;
        Config["Guardian:KeyPath"] = NewKey("key1.pem", Secrets["STK_GUARDIAN_KEY_PASSWORD"]!);
        Config["AllowedHosts"] = "127.0.0.1;localhost";
        Config["Logging:LogLevel:Default"] = "None";
        foreach (var name in new[] { "ClientPerMinute", "PublicPerMinute", "AdminPerMinute", "AuthFailuresPerMinute" })
            Config[$"Guardian:Limits:{name}"] = "100000";
        if (mysql ?? TestMySql.Enabled) (Database = new TestDatabase()).Create(Secrets, Config);
    }

    public string NewKey(string name, string password)
    {
        using var key = ECDsa.Create(ECCurve.NamedCurves.nistP256);
        var path = Path.Combine(Root, name);
        File.WriteAllText(path, key.ExportEncryptedPkcs8PrivateKeyPem(
            password, new PbeParameters(PbeEncryptionAlgorithm.Aes256Cbc, HashAlgorithmName.SHA256, 2000)));
        return path;
    }

    public Settings Settings() => Stk.Api.VpsGuardian.Settings.Load(
        new ConfigurationBuilder().AddInMemoryCollection(Config).Build(), Root);

    public async Task<(int Code, string Output)> Command(params string[] args)
    {
        var output = new StringWriter();
        var code = await Commands.RunAsync(args, Settings(), Secrets, () => Password, output);
        return (code, output.ToString());
    }

    public async Task InitAsync() => Assert.Equal(0, (await Command("iniciar-livro")).Code);

    public async Task StartAsync()
    {
        App = GuardianApp.Create([], new WebApplicationOptions { ContentRootPath = Root, EnvironmentName = "Production" },
            configuration => configuration.AddInMemoryCollection(Config),
            services =>
            {
                services.AddSingleton<ISecretSource>(Secrets);
                services.AddSingleton<IClock>(Clock);
                Overrides?.Invoke(services);
            });
        App.Urls.Add("http://127.0.0.1:0");
        await GuardianApp.StartVerificationAsync(App);
        await App.StartAsync();
        BaseUrl = App.Urls.First();
        Http = new HttpClient(new SocketsHttpHandler { UseCookies = false }) { BaseAddress = new Uri(BaseUrl) };
    }

    public async Task StopAsync()
    {
        if (App is null) return;
        Http?.Dispose();
        await App.StopAsync();
        await App.DisposeAsync();
        App = null;
    }

    public async Task RestartAsync() { await StopAsync(); await StartAsync(); }

    public static async Task<TestGuardian> RunningAsync(Action<TestGuardian>? configure = null)
    {
        var guardian = new TestGuardian();
        configure?.Invoke(guardian);
        await guardian.InitAsync();
        await guardian.StartAsync();
        return guardian;
    }

    public T Get<T>() where T : notnull => App!.Services.GetRequiredService<T>();
    public LedgerService Ledger => Get<LedgerService>();

    public static SealContent Content(string? nonce = null) => new(
        Formats.Sha256Hex(RandomNumberGenerator.GetBytes(16)), null, null,
        nonce ?? Convert.ToHexString(RandomNumberGenerator.GetBytes(16)), SealOrigins.Operator, null, null);

    public async Task<List<SignedSeal>> IssueAsync(int count)
    {
        var seals = new List<SignedSeal>();
        for (var i = 0; i < count; i++) seals.Add(await Ledger.IssueAsync(Content()));
        return seals;
    }

    // ---- What is persisted, seen and changed from outside the service (file or database) ----

    public IGuardianStorage NewStorage() => Settings().CreateStorage(Secrets, Clock);

    public string[] Lines() => IsMySql
        ? Encoding.UTF8.GetString(NewStorage().ReadLedgerBytes() ?? [])
            .Split('\n', StringSplitOptions.RemoveEmptyEntries)
        : File.ReadAllLines(LedgerFile);

    public void WriteLines(IEnumerable<string> lines)
    {
        if (Database is null)
        {
            File.WriteAllText(LedgerFile, string.Concat(lines.Select(l => l + "\n")));
            return;
        }
        var records = lines.ToList();
        Database.Sql("DELETE FROM guardian_ledger");
        // The position is the order given, as in a file; the content of each row is kept as it is.
        for (var i = 0; i < records.Count; i++)
        {
            using var record = JsonDocument.Parse(records[i]);
            Database.InsertRow(i + 1, record.RootElement);
        }
    }

    /// <summary>Adds at the end a copy of an existing record.</summary>
    public void AppendCopy(string line)
    {
        if (Database is null)
        {
            File.AppendAllText(LedgerFile, line + "\n");
            return;
        }
        using var record = JsonDocument.Parse(line);
        // The unique indexes refuse the same nonce and protocol; an intruder would have to change the columns.
        Database.InsertRow(Lines().Length + 1, record.RootElement, "nonce-de-copia-0001", "protocolo-de-copia");
    }

    public byte[]? LedgerContent() => IsMySql
        ? NewStorage().ReadLedgerBytes()
        : File.Exists(LedgerFile) ? File.ReadAllBytes(LedgerFile) : null;

    public bool LedgerExists => LedgerContent() is not null;
    public bool KeyringExists => IsMySql ? NewStorage().Keyrings.Read() is not null : File.Exists(KeyringFile);

    public void DeleteLedger()
    {
        if (Database is null) File.Delete(LedgerFile);
        else
        {
            Database.Sql("DELETE FROM guardian_ledger");
            Database.Sql("DELETE FROM guardian_ledger_origin");
        }
    }

    public void DeleteKeyring()
    {
        if (Database is null) File.Delete(KeyringFile);
        else Database.Sql("DELETE FROM guardian_keyring");
    }

    public string KeyringText
    {
        get
        {
            if (Database is null) return File.ReadAllText(KeyringFile);
            var path = Directory.CreateTempSubdirectory("guardian-ring-").FullName;
            new FileKeyringStore(path).Write(NewStorage().Keyrings.Read()!);
            var text = File.ReadAllText(Path.Combine(path, "keyring.json"));
            Directory.Delete(path, recursive: true);
            return text;
        }
        set
        {
            if (Database is null)
            {
                File.WriteAllText(KeyringFile, value);
                return;
            }
            DeleteKeyring();
            using var ring = JsonDocument.Parse(value);
            if (!ring.RootElement.TryGetProperty("keys", out var keys)) return;
            var position = 0;
            foreach (var key in keys.EnumerateArray())
            {
                string? Text(JsonElement e, string name) => e.GetProperty(name).GetString();
                Database.Sql("INSERT INTO guardian_keyring VALUES (@p, @l, @c, @id, @pem, @from, @by, @auth)",
                    ("@p", ++position), ("@l", Text(ring.RootElement, "ledger_id")),
                    ("@c", Text(ring.RootElement, "created_at_utc")), ("@id", Text(key, "key_id")),
                    ("@pem", Text(key, "public_key_pem")), ("@from", key.GetProperty("valid_from_sequence").GetInt64()),
                    ("@by", Text(key, "authorized_by")), ("@auth", Text(key, "authorization_b64")));
            }
        }
    }

    /// <summary>Everything stored about "audit", "operators" or "clients", as text.</summary>
    public string Stored(string what) => Database is null
        ? File.ReadAllText(Path.Combine(Data, what == "audit" ? "audit.jsonl" : what + ".json"))
        : string.Join('\n', Database.Query("SELECT * FROM guardian_" + what.TrimEnd('s')));

    public async ValueTask DisposeAsync()
    {
        await StopAsync();
        if (!OperatingSystem.IsWindows())
            foreach (var path in Directory.EnumerateFileSystemEntries(Root, "*", SearchOption.AllDirectories).ToList())
                File.SetUnixFileMode(path, UnixFileMode.UserRead | UnixFileMode.UserWrite | UnixFileMode.UserExecute);
        Directory.Delete(Root, recursive: true);
        Database?.Dispose();
    }
}

/// <summary>An API client with its own Ed25519 key and credential.</summary>
public sealed class TestClient
{
    private readonly Ed25519PrivateKeyParameters _key = new(new Org.BouncyCastle.Security.SecureRandom());
    public string Did => DidKey.Encode(_key.GeneratePublicKey().GetEncoded());
    public string Credential { get; private set; } = "";
    public string Id { get; private set; } = "";

    public static TestClient Register(TestGuardian guardian, string name = "cliente")
    {
        var client = new TestClient();
        var (record, credential) = guardian.Get<ClientService>().Create(name, client.Did);
        client.Credential = credential;
        client.Id = record.CredentialId;
        return client;
    }

    public JsonObject Request(TestGuardian guardian, string? nonce = null, string? did = null, DateTimeOffset? at = null)
    {
        var fields = new Dictionary<string, object?>
        {
            ["schema"] = SealRequestValidator.RequestSchema,
            ["guardian_did"] = "did:web:guardian.systekna.local",
            ["client_did"] = did ?? Did,
            ["envelope_sha256"] = Formats.Sha256Hex(RandomNumberGenerator.GetBytes(16)),
            ["vc_sha256"] = null,
            ["certificate_sha256"] = null,
            ["nonce"] = nonce ?? Convert.ToHexString(RandomNumberGenerator.GetBytes(16)),
            ["requested_at_utc"] = Formats.Timestamp(at ?? guardian.Clock.UtcNow),
        };
        var message = CanonicalJson.Serialize(fields);
        var signature = new byte[Ed25519.SignatureSize];
        _key.Sign(Ed25519.Algorithm.Ed25519, null, message, 0, message.Length, signature, 0);
        return new JsonObject
        {
            ["payload"] = JsonNode.Parse(message),
            ["client_signature_b64"] = Convert.ToBase64String(signature),
        };
    }

    public Task<HttpResponseMessage> SendAsync(TestGuardian guardian, JsonNode body) =>
        Api.Send(guardian, HttpMethod.Post, "/api/v2/guardian/seals", body, Credential);
}

public sealed record Admin(string Cookie, string Csrf);

public static class Api
{
    public static Task<HttpResponseMessage> Send(
        TestGuardian g, HttpMethod method, string path, JsonNode? body = null, string? bearer = null,
        Admin? admin = null, Action<HttpRequestMessage>? change = null)
    {
        var request = new HttpRequestMessage(method, path);
        if (body is not null) request.Content = new StringContent(body.ToJsonString(), Encoding.UTF8, "application/json");
        if (bearer is not null) request.Headers.Authorization = new AuthenticationHeaderValue("Bearer", bearer);
        if (admin is not null)
        {
            request.Headers.Add("Cookie", admin.Cookie);
            if (method != HttpMethod.Get)
            {
                request.Headers.Add("X-CSRF-Token", admin.Csrf);
                request.Headers.Add("Origin", g.BaseUrl);
            }
        }
        change?.Invoke(request);
        return g.Http.SendAsync(request);
    }

    public static async Task<JsonElement> Json(this HttpResponseMessage response, HttpStatusCode expected = HttpStatusCode.OK)
    {
        var text = await response.Content.ReadAsStringAsync();
        Assert.True(expected == response.StatusCode, $"{(int)response.StatusCode}: {text}");
        return JsonDocument.Parse(text).RootElement.Clone();
    }

    public static OperatorService Operators(TestGuardian g) => new(
        g.NewStorage().Operators, new Pbkdf2PasswordHasher(), new AesGcmSecretProtector(g.Secrets), g.Clock);

    /// <summary>An operator created by the command, with MFA already registered and no recovery words.</summary>
    public static async Task<string> CreateOperator(TestGuardian g, string name = "operador")
    {
        Assert.Equal(0, (await g.Command("criar-operador", name)).Code);
        var operators = Operators(g);
        var secret = OperatorService.NewTotpSecret();
        // The code of the previous step, so that the current one is still unused.
        var code = Totp.Code(secret, Totp.Step(g.Clock.UtcNow) - 1);
        Assert.NotNull(operators.RegisterMfa(operators.FindActive(name)!, secret, code));
        // As an operator registered before 2.3.0: no code of this secret was used yet.
        g.NewStorage().Operators.Update(list =>
        {
            var i = list.FindIndex(o => o.Username == name);
            list[i] = list[i] with { LastTotpStep = 0 };
            return true;
        });
        return Totp.Base32(secret);
    }

    public static byte[] FromBase32(string text)
    {
        var bytes = new List<byte>();
        int buffer = 0, bits = 0;
        foreach (var c in text)
        {
            buffer = ((buffer << 5) | "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567".IndexOf(c)) & 0xFFFF;
            bits += 5;
            if (bits >= 8) { bytes.Add((byte)(buffer >> (bits - 8))); bits -= 8; }
        }
        return [.. bytes];
    }

    public static string Code(TestGuardian g, string secret) => Totp.Code(FromBase32(secret), Totp.Step(g.Clock.UtcNow));

    /// <summary>A request from the panel before there is a session, optionally with the pending cookie.</summary>
    public static Task<HttpResponseMessage> Anonymous(
        TestGuardian g, string path, JsonNode? body, string? pending = null, string? origin = null,
        HttpMethod? method = null) =>
        Send(g, method ?? HttpMethod.Post, "/api/v2/admin" + path, body, change: r =>
        {
            r.Headers.Add("Origin", origin ?? g.BaseUrl);
            if (pending is not null) r.Headers.Add("Cookie", pending);
        });

    public static Task<HttpResponseMessage> Password(
        TestGuardian g, string user, string password, string? origin = null) =>
        Anonymous(g, "/session", new JsonObject { ["username"] = user, ["password"] = password }, origin: origin);

    public static string SetCookie(HttpResponseMessage response, string name) =>
        response.Headers.GetValues("Set-Cookie").Single(c => c.StartsWith(name + "=", StringComparison.Ordinal)
            && !c.StartsWith(name + "=;", StringComparison.Ordinal)).Split(';')[0];

    public static string PendingCookie(HttpResponseMessage response) => SetCookie(response, "__Host-stkg-pre");

    public static Task<HttpResponseMessage> Mfa(TestGuardian g, string pending, string code, string path = "mfa") =>
        Anonymous(g, "/session/" + path, new JsonObject { ["totp_code"] = code }, pending);

    /// <summary>Both steps; returns the response of the step that failed, or of the second one.</summary>
    public static async Task<HttpResponseMessage> Login(TestGuardian g, string user, string password, string code)
    {
        var first = await Password(g, user, password);
        return first.StatusCode != HttpStatusCode.OK ? first : await Mfa(g, PendingCookie(first), code);
    }

    public static async Task<Admin> AdminOf(HttpResponseMessage response)
    {
        var body = await response.Json();
        return new Admin(SetCookie(response, "__Host-stkg"), body.GetProperty("csrf_token").GetString()!);
    }

    public static async Task<Admin> SignIn(TestGuardian g, string secret, string user = "operador") =>
        await AdminOf(await Login(g, user, TestGuardian.Password, Code(g, secret)));

    public static JsonObject OperatorSeal(string? nonce = null) => new()
    {
        ["envelope_sha256"] = new string('a', 64),
        ["nonce"] = nonce ?? Convert.ToHexString(RandomNumberGenerator.GetBytes(16)),
    };
}
