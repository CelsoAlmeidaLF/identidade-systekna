using System.Net;
using System.Text.Json.Nodes;
using Stk.Guardian.Application;
using Stk.Guardian.Domain;

namespace Stk.Guardian.Tests;

/// <summary>CT08 and CA08.</summary>
public class LedgerTamperTests
{
    private static string Edit(string line, Action<JsonNode> change)
    {
        var node = JsonNode.Parse(line)!;
        change(node);
        return node.ToJsonString();
    }

    [Theory]
    [InlineData("field", "record_hash", 3)]
    [InlineData("signature", "signature", 3)]
    [InlineData("hash", "record_hash", 3)]
    [InlineData("remove-middle", "sequence", 3)]
    [InlineData("swap", "sequence", 2)]
    [InlineData("cut-end", "truncated_below_checkpoint", 4)]
    [InlineData("delete-all-data", "keyring_missing", -1)]
    [InlineData("delete-ledger", "ledger_missing", 1)]
    public async Task Ct08_change_is_detected_and_emission_stops(string change, string reason, int sequence)
    {
        await using var g = await TestGuardian.RunningAsync();
        var seals = await g.IssueAsync(5);
        var secret = await Api.CreateOperator(g);
        await g.StopAsync();

        var lines = g.Lines().ToList();
        switch (change)
        {
            case "field": lines[2] = Edit(lines[2], n => n["payload"]!["envelope_sha256"] = new string('b', 64)); break;
            case "signature": lines[2] = Edit(lines[2], n => n["signature_b64"] = seals[0].SignatureB64); break;
            case "hash": lines[2] = Edit(lines[2], n => n["record_hash"] = new string('c', 64)); break;
            case "remove-middle": lines.RemoveAt(2); break;
            case "swap": (lines[1], lines[2]) = (lines[2], lines[1]); break;
            case "cut-end": lines.RemoveRange(3, 2); break;
        }
        if (change == "delete-all-data")
        {
            g.DeleteLedger();
            g.DeleteKeyring();
        }
        else if (change == "delete-ledger") g.DeleteLedger();
        else g.WriteLines(lines);
        var damaged = g.LedgerContent();
        var checkpoint = File.ReadAllBytes(g.CheckpointFile);

        Assert.Equal(2, (await g.Command("verificar-livro")).Code);
        await g.StartAsync();

        var result = g.Ledger.Current;
        Assert.Equal(LedgerStatus.Diverged, result.Status);
        Assert.Equal(reason, result.ReasonCode);
        Assert.Equal(sequence < 0 ? null : sequence, result.FirstDivergentSequence);

        var admin = await Api.SignIn(g, secret);
        var refused = await Api.Send(g, HttpMethod.Post, "/api/v2/admin/seals", Api.OperatorSeal(), admin: admin);
        Assert.Equal(HttpStatusCode.ServiceUnavailable, refused.StatusCode);
        await (await g.Http.GetAsync("/health/ready")).Json(HttpStatusCode.ServiceUnavailable);
        await (await g.Http.GetAsync("/health/live")).Json();
        // Queries keep working over what was verified.
        if (sequence > 1)
            await (await Api.Send(g, HttpMethod.Get, $"/api/v2/admin/seals/{seals[0].Payload.ProtocolId}", admin: admin))
                .Json();
        // Nothing was repaired, recreated or signed over the evidence.
        Assert.Equal(damaged, g.LedgerContent());
        Assert.Equal(checkpoint, File.ReadAllBytes(g.CheckpointFile));
    }

    [Fact]
    public async Task Ct08_everything_erased_never_creates_a_new_ledger()
    {
        await using var g = await TestGuardian.RunningAsync();
        await g.IssueAsync(2);
        await g.StopAsync();
        g.DeleteLedger();
        g.DeleteKeyring();
        File.Delete(g.CheckpointFile);
        await g.StartAsync();

        Assert.Equal(LedgerStatus.NotInitialized, g.Ledger.Current.Status);
        Assert.False(g.Ledger.IssuingEnabled);
        Assert.False(g.LedgerExists);
        Assert.False(g.KeyringExists);
        Assert.False(File.Exists(g.CheckpointFile));
    }

    [Fact]
    public async Task Restoring_the_right_ledger_reopens_emission_only_after_restart()
    {
        await using var g = await TestGuardian.RunningAsync();
        await g.IssueAsync(3);
        var good = g.Lines();
        g.WriteLines(g.Lines().Take(2));
        Assert.Equal(LedgerStatus.Diverged, (await g.Ledger.VerifyAsync()).Status);
        g.WriteLines(good);
        Assert.Equal(LedgerStatus.Diverged, (await g.Ledger.VerifyAsync()).Status);
        Assert.False(g.Ledger.IssuingEnabled);

        await g.RestartAsync();
        Assert.True(g.Ledger.IssuingEnabled);
        await g.IssueAsync(1);
    }

    [Theory]
    [InlineData("middle-same-size")]
    [InlineData("truncate")]
    [InlineData("append-copy")]
    [InlineData("keyring")]
    public async Task Change_while_running_is_noticed_and_never_covered(string change)
    {
        await using var g = await TestGuardian.RunningAsync();
        await g.IssueAsync(3);
        var lines = g.Lines().ToList();
        switch (change)
        {
            case "middle-same-size":
                var hash = JsonNode.Parse(lines[1])!["record_hash"]!.GetValue<string>();
                lines[1] = lines[1].Replace(hash, new string('d', 64));
                g.WriteLines(lines);
                break;
            case "truncate": g.WriteLines(lines.Take(2)); break;
            case "append-copy": g.AppendCopy(lines[2]); break;
            case "keyring": g.KeyringText = "{}"; break;
        }
        var damaged = g.LedgerContent();

        // MySQL: the check before emitting sees the number of rows and the last one; a middle row edited in place
        // (needs a database administrator) is found by the verification below.
        if (change != "keyring" && !(g.IsMySql && change == "middle-same-size"))
        {
            // The emission itself must refuse, without waiting for the periodic verification.
            await Assert.ThrowsAsync<GuardianException>(() => g.Ledger.IssueAsync(TestGuardian.Content()));
            Assert.Equal(damaged, g.LedgerContent());
        }
        var result = await g.Ledger.VerifyAsync();
        Assert.Equal(LedgerStatus.Diverged, result.Status);
        Assert.False(g.Ledger.IssuingEnabled);
    }

    [Fact]
    public async Task Repeated_nonce_on_the_operator_route_is_409_even_when_emission_is_blocked()
    {
        await using var g = await TestGuardian.RunningAsync();
        var admin = await Api.SignIn(g, await Api.CreateOperator(g));
        Task<HttpResponseMessage> Issue(string nonce) =>
            Api.Send(g, HttpMethod.Post, "/api/v2/admin/seals", Api.OperatorSeal(nonce), admin: admin);
        const string nonce = "reenvio-do-painel-0001";
        await (await Issue(nonce)).Json(HttpStatusCode.Created);
        var again = await (await Issue(nonce)).Json(HttpStatusCode.Conflict);
        Assert.Equal("nonce_reused", again.GetProperty("error").GetProperty("code").GetString());
        File.Delete(g.CheckpointFile);
        await (await Issue("outro-nonce-do-painel")).Json(HttpStatusCode.ServiceUnavailable);
        await (await Issue(nonce)).Json(HttpStatusCode.Conflict);
        Assert.Single(g.Lines());
    }
}
