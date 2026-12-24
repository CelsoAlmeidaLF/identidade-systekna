using Stk.Api.VpsGuardian;
using System.Security.Cryptography;
using System.Text;
using System.Text.Json;
using System.Text.Json.Nodes;
using Stk.Guardian.Domain;

namespace Stk.Guardian.Tests;

/// <summary>CA10: the five real version 1 records (copied to a temporary folder; the original is only read).</summary>
public class LegacyTests
{
    private const string RealHash = "c10f8281962bb22aafb4d405faaa26b86a3892320f7ccf0061740fc1f4970424";

    private static string RealLedger()
    {
        var directory = new DirectoryInfo(AppContext.BaseDirectory);
        while (directory is not null && !File.Exists(Path.Combine(directory.FullName, "stk-api-vps-guardian.sln")))
            directory = directory.Parent;
        return Path.Combine(directory!.FullName, "src", "Stk.Api.VpsGuardian", "App_Data", "guardian-ledger.jsonl");
    }

    private static string Hash(string path) => Convert.ToHexStringLower(SHA256.HashData(File.ReadAllBytes(path)));

    private static async Task<JsonElement> Verify(TestGuardian g, JsonNode body) =>
        await (await Api.Send(g, HttpMethod.Post, "/api/v2/guardian/seals/verify", body)).Json();

    [Fact]
    public async Task Ca10_history_is_a_byte_copy_and_hashes_and_chain_still_match()
    {
        await using var g = new TestGuardian();
        var source = Path.Combine(g.Root, "v1.jsonl");
        File.Copy(RealLedger(), source);
        g.Config["Guardian:V1LedgerPath"] = source;
        await g.InitAsync();
        await g.StartAsync();

        var copy = Path.Combine(g.Data, "historico", "guardian-ledger-v1.jsonl");
        Assert.Equal(RealHash, Hash(copy));
        Assert.Equal(RealHash, Hash(source));
        Assert.Equal(RealHash, Hash(RealLedger()));
        if (!OperatingSystem.IsWindows()) Assert.Equal(UnixFileMode.UserRead, File.GetUnixFileMode(copy));

        var admin = await Api.SignIn(g, await Api.CreateOperator(g));
        var history = await (await Api.Send(g, HttpMethod.Get, "/api/v2/admin/history", admin: admin)).Json();
        Assert.Equal(5, history.GetProperty("items").GetArrayLength());
        Assert.True(history.GetProperty("record_hash_ok").GetBoolean());
        Assert.True(history.GetProperty("chain_ok").GetBoolean());
        Assert.Equal("not_verifiable", history.GetProperty("signature").GetString());

        var first = history.GetProperty("items")[0];
        // The v1 record is the flat seal: these fields, nothing wrapped.
        Assert.Equal(new[] { "schema", "protocol_id", "guardian_service_id", "guardian_did", "algorithm", "envelope_sha256",
                "client_did", "vc_sha256", "certificate_sha256", "issued_at_utc", "nonce", "ledger_sequence",
                "previous_ledger_hash", "record_hash", "signature_b64" },
            first.EnumerateObject().Select(p => p.Name));
        var one = await (await Api.Send(g, HttpMethod.Get,
            $"/api/v2/admin/seals/{first.GetProperty("protocol_id").GetString()}", admin: admin)).Json();
        Assert.True(one.GetProperty("legacy").GetBoolean());
        Assert.Equal(first.GetRawText(), one.GetProperty("record").GetRawText());

        foreach (var item in history.GetProperty("items").EnumerateArray())
        {
            var result = await Verify(g, JsonNode.Parse(item.GetRawText())!);
            Assert.Equal("not_verifiable", result.GetProperty("result").GetString());
            Assert.Equal("pass", result.GetProperty("checks").GetProperty("record_hash").GetString());
        }
        var altered = JsonNode.Parse(first.GetRawText())!;
        altered["envelope_sha256"] = new string('1', 64);
        Assert.Equal("invalid", (await Verify(g, altered)).GetProperty("result").GetString());
    }

    [Fact]
    public void Altered_history_is_reported()
    {
        var lines = File.ReadAllLines(RealLedger()).Select(l => (ReadOnlyMemory<byte>)Encoding.UTF8.GetBytes(l)).ToList();
        Assert.True(HistoryV1.FromLines(lines) is { RecordHashOk: true, ChainOk: true });
        Assert.False(HistoryV1.FromLines(lines.Skip(1)).ChainOk);
        Assert.False(HistoryV1.FromLines([.. lines, "lixo"u8.ToArray()]).RecordHashOk);
    }

    [Fact]
    public async Task Public_verification_of_v2_seals()
    {
        await using var g = await TestGuardian.RunningAsync();
        var seal = (await g.IssueAsync(1))[0];
        var good = JsonNode.Parse(seal.ToLine())!;
        var result = await Verify(g, good);
        Assert.Equal("valid", result.GetProperty("result").GetString());
        Assert.Equal("pass", result.GetProperty("checks").GetProperty("in_ledger").GetString());

        var changed = good.DeepClone();
        changed["payload"]!["envelope_sha256"] = new string('2', 64);
        result = await Verify(g, changed);
        Assert.Equal("invalid", result.GetProperty("result").GetString());
        Assert.Equal("fail", result.GetProperty("checks").GetProperty("record_hash").GetString());

        var unknownKey = good.DeepClone();
        unknownKey["payload"]!["key_id"] = "p256-" + new string('0', 64);
        Assert.Equal("fail", (await Verify(g, unknownKey)).GetProperty("checks").GetProperty("signature").GetString());
        Assert.Equal("fail", (await Verify(g, new JsonObject { ["a"] = 1 }))
            .GetProperty("checks").GetProperty("format").GetString());

        var checkpoint = await (await g.Http.GetAsync("/api/v2/guardian/ledger/checkpoint")).Json();
        Assert.Equal(seal.RecordHash, checkpoint.GetProperty("payload").GetProperty("record_hash").GetString());
    }
    [Fact]
    public async Task Init_stops_when_the_configured_v1_file_is_missing()
    {
        await using var g = new TestGuardian();
        g.Config["Guardian:V1LedgerPath"] = Path.Combine(g.Root, "nao-existe.jsonl");
        var error = await Assert.ThrowsAsync<ConfigurationException>(() => g.Command("iniciar-livro"));
        Assert.Contains("nao-existe.jsonl", error.Message);
        Assert.False(g.LedgerExists);
        Assert.False(g.KeyringExists);
        // Without the setting there is simply nothing to import.
        g.Config.Remove("Guardian:V1LedgerPath");
        Assert.Equal(0, (await g.Command("iniciar-livro")).Code);
    }

}
