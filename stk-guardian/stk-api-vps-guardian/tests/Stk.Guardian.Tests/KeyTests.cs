using System.Net;
using System.Security.Cryptography;
using System.Text.Json.Nodes;
using Stk.Guardian.Application;
using Stk.Guardian.Domain;

namespace Stk.Guardian.Tests;

/// <summary>CT10 and key rotation.</summary>
public class KeyTests
{
    private const string NewVariable = "STK_GUARDIAN_NEW_KEY_PASSWORD";

    private static async Task Rotate(TestGuardian g, string name)
    {
        g.Secrets[NewVariable] = "outra-senha-descartavel-" + name;
        g.Config["Guardian:NewKeyPath"] = g.NewKey(name, g.Secrets[NewVariable]!);
        Assert.Equal(0, (await g.Command("trocar-chave")).Code);
        g.Config["Guardian:KeyPath"] = g.Config["Guardian:NewKeyPath"];
        g.Secrets["STK_GUARDIAN_KEY_PASSWORD"] = g.Secrets[NewVariable];
    }

    [Fact]
    public async Task Ct10_another_key_without_the_procedure_does_not_sign()
    {
        await using var g = await TestGuardian.RunningAsync();
        await g.IssueAsync(2);
        g.Config["Guardian:KeyPath"] = g.NewKey("intruder.pem", g.Secrets["STK_GUARDIAN_KEY_PASSWORD"]!);
        await g.RestartAsync();

        Assert.Equal(LedgerStatus.Intact, g.Ledger.Current.Status);
        Assert.Equal("signing_key_not_active", g.Ledger.Current.ReasonCode);
        await Assert.ThrowsAsync<GuardianException>(() => g.Ledger.IssueAsync(TestGuardian.Content()));
        await (await g.Http.GetAsync("/health")).Json(HttpStatusCode.ServiceUnavailable);
        Assert.Equal(2, g.Lines().Length);
    }

    [Fact]
    public async Task Wrong_key_password_keeps_queries_and_blocks_emission()
    {
        await using var g = await TestGuardian.RunningAsync();
        await g.IssueAsync(1);
        g.Secrets["STK_GUARDIAN_KEY_PASSWORD"] = "senha-errada-para-a-chave";
        await g.RestartAsync();
        Assert.Equal("signing_key_unavailable", g.Ledger.Current.ReasonCode);
        Assert.False(g.Ledger.IssuingEnabled);
    }

    [Fact]
    public async Task Rotation_keeps_old_seals_valid_including_two_in_a_row()
    {
        await using var g = await TestGuardian.RunningAsync();
        var first = (await g.IssueAsync(2))[0];
        await g.StopAsync();
        await Rotate(g, "key2.pem");
        await Rotate(g, "key3.pem");
        await g.StartAsync();

        // The outside record still carries the old key: accepted.
        Assert.True(g.Ledger.IssuingEnabled, g.Ledger.Current.ReasonCode);
        var last = (await g.IssueAsync(1))[0];
        Assert.NotEqual(first.Payload.KeyId, last.Payload.KeyId);
        Assert.Equal(LedgerStatus.Intact, (await g.Ledger.VerifyAsync()).Status);
        foreach (var seal in new[] { first, last })
        {
            var result = await (await Api.Send(g, HttpMethod.Post, "/api/v2/guardian/seals/verify",
                JsonNode.Parse(seal.ToLine())!)).Json();
            Assert.Equal("valid", result.GetProperty("result").GetString());
        }
        var metadata = await (await g.Http.GetAsync("/api/v2/guardian/metadata")).Json();
        Assert.Equal(3, metadata.GetProperty("keys").GetArrayLength());
        // metadata carries everything the keyring file has, so it can be used as a copy of it.
        using var ring = System.Text.Json.JsonDocument.Parse(g.KeyringText);
        foreach (var name in new[] { "ledger_id", "created_at_utc", "keys" })
            Assert.Equal(System.Text.Json.JsonSerializer.Serialize(ring.RootElement.GetProperty(name)),
                System.Text.Json.JsonSerializer.Serialize(metadata.GetProperty(name)));
        Assert.Equal(last.Payload.KeyId, metadata.GetProperty("active_key_id").GetString());
    }

    [Fact]
    public async Task Key_added_without_authorization_and_wrong_pinned_root_are_refused()
    {
        await using var g = await TestGuardian.RunningAsync();
        await g.IssueAsync(1);
        await g.StopAsync();
        var original = g.KeyringText;
        var ring = JsonNode.Parse(original)!;
        var extra = ring["keys"]![0]!.DeepClone();
        using (var key = ECDsa.Create(ECCurve.NamedCurves.nistP256))
        {
            extra["key_id"] = KeyMath.KeyId(key);
            extra["public_key_pem"] = key.ExportSubjectPublicKeyInfoPem();
            extra["authorized_by"] = ring["keys"]![0]!["key_id"]!.DeepClone();
            extra["authorization_b64"] = Convert.ToBase64String(new byte[70]);
            extra["valid_from_sequence"] = 2;
        }
        ring["keys"]!.AsArray().Add(extra);
        g.KeyringText = ring.ToJsonString();
        await g.StartAsync();
        Assert.Equal("keyring_invalid", g.Ledger.Current.ReasonCode);

        await g.StopAsync();
        g.KeyringText = original;
        g.Config["Guardian:RootKeyId"] = "p256-" + new string('0', 64);
        await g.StartAsync();
        Assert.Equal("keyring_invalid", g.Ledger.Current.ReasonCode);
    }

    [Fact]
    public async Task Rotation_is_refused_on_a_damaged_ledger()
    {
        await using var g = await TestGuardian.RunningAsync();
        await g.IssueAsync(2);
        await g.StopAsync();
        g.WriteLines(g.Lines().Take(1));
        g.Secrets[NewVariable] = "outra-senha-descartavel";
        g.Config["Guardian:NewKeyPath"] = g.NewKey("k2.pem", g.Secrets[NewVariable]!);
        await Assert.ThrowsAsync<GuardianException>(() => g.Command("trocar-chave"));
    }
}
