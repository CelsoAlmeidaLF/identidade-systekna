using System.Buffers.Text;
using System.Net;
using System.Security.Cryptography;
using System.Text.Json;
using Stk.Api.VpsGuardian;
using Stk.Guardian.Infrastructure;

namespace Stk.Guardian.Tests;

/// <summary>did:web, required host name, secrets from files and the container health check.</summary>
public class DeploymentTests
{
    private const string Host = "guardian.example.com";

    [Fact]
    public async Task Did_document_matches_the_domain_and_every_key_of_the_keyring()
    {
        await using var g = new TestGuardian();
        g.Config["Guardian:Domain"] = Host;
        g.Config["AllowedHosts"] = Host + ";127.0.0.1;localhost";
        await g.InitAsync();
        g.Secrets["STK_GUARDIAN_NEW_KEY_PASSWORD"] = "outra-senha-descartavel";
        g.Config["Guardian:NewKeyPath"] = g.NewKey("key2.pem", "outra-senha-descartavel");
        Assert.Equal(0, (await g.Command("trocar-chave")).Code);
        g.Config["Guardian:KeyPath"] = g.Config["Guardian:NewKeyPath"];
        g.Secrets["STK_GUARDIAN_KEY_PASSWORD"] = "outra-senha-descartavel";
        await g.StartAsync();

        var response = await g.Http.GetAsync("/.well-known/did.json");
        Assert.Equal("application/did+json", response.Content.Headers.ContentType?.MediaType);
        var document = await response.Json();
        var did = "did:web:" + Host;
        Assert.Equal(did, document.GetProperty("id").GetString());
        var metadata = await (await g.Http.GetAsync("/api/v2/guardian/metadata")).Json();
        Assert.Equal(did, metadata.GetProperty("guardian_did").GetString());

        var methods = document.GetProperty("verificationMethod").EnumerateArray().ToList();
        var keys = metadata.GetProperty("keys").EnumerateArray().ToList();
        Assert.Equal(2, methods.Count);
        for (var i = 0; i < methods.Count; i++)
        {
            Assert.Equal($"{did}#{keys[i].GetProperty("key_id").GetString()}", methods[i].GetProperty("id").GetString());
            Assert.Equal(did, methods[i].GetProperty("controller").GetString());
            var jwk = methods[i].GetProperty("publicKeyJwk");
            Assert.Equal(("EC", "P-256"), (jwk.GetProperty("kty").GetString(), jwk.GetProperty("crv").GetString()));
            Assert.False(jwk.TryGetProperty("d", out _));
            using var key = ECDsa.Create();
            key.ImportFromPem(keys[i].GetProperty("public_key_pem").GetString());
            var point = key.ExportParameters(false).Q;
            Assert.Equal(point.X, Base64Url.DecodeFromChars(jwk.GetProperty("x").GetString()));
            Assert.Equal(point.Y, Base64Url.DecodeFromChars(jwk.GetProperty("y").GetString()));
        }
        Assert.Equal(methods.Select(m => m.GetProperty("id").GetString()),
            document.GetProperty("assertionMethod").EnumerateArray().Select(m => m.GetString()));
    }

    [Fact]
    public async Task Did_document_is_not_served_for_another_name_or_without_keys()
    {
        // The configured DID (guardian.systekna.local) is not the address being asked.
        await using var other = await TestGuardian.RunningAsync();
        Assert.Equal(HttpStatusCode.NotFound, (await other.Http.GetAsync("/.well-known/did.json")).StatusCode);

        await using var empty = new TestGuardian();
        empty.Config["Guardian:Domain"] = Host;
        empty.Config["AllowedHosts"] = Host + ";127.0.0.1";
        await empty.StartAsync();
        Assert.Equal(HttpStatusCode.NotFound, (await empty.Http.GetAsync("/.well-known/did.json")).StatusCode);
    }

    [Fact]
    public async Task Server_image_refuses_to_run_without_a_domain()
    {
        await using var g = new TestGuardian();
        g.Config["Guardian:RequireDomain"] = "true";
        var error = await Assert.ThrowsAsync<ConfigurationException>(() => g.StartAsync());
        Assert.Contains("GUARDIAN_DOMAIN", error.Message);
        Assert.Throws<ConfigurationException>(() => g.Settings());

        foreach (var wrong in new[] { "https://guardian.example.com", "guardian.example.com/x", "guardian", "A.example.com" })
        {
            g.Config["Guardian:Domain"] = wrong;
            Assert.Throws<ConfigurationException>(() => g.Settings());
        }
        g.Config["Guardian:Domain"] = Host;
        Assert.Equal(("did:web:" + Host, "https://" + Host), (g.Settings().Did, g.Settings().PublicOrigin));
        // The host filter must accept the name, or every public request would be refused.
        error = await Assert.ThrowsAsync<ConfigurationException>(() => g.StartAsync());
        Assert.Contains("AllowedHosts", error.Message);
    }

    [Fact]
    public async Task Secrets_can_come_from_files()
    {
        var name = "STK_GUARDIAN_TEST_" + Convert.ToHexString(RandomNumberGenerator.GetBytes(8));
        var file = Path.GetTempFileName();
        var secrets = new EnvironmentSecrets();
        try
        {
            await File.WriteAllTextAsync(file, "valor com espaço \n");
            Environment.SetEnvironmentVariable(name + "_FILE", file);
            Assert.Equal("valor com espaço ", secrets.Get(name));
            Environment.SetEnvironmentVariable(name, "outro");
            Assert.Throws<InvalidOperationException>(() => secrets.Get(name));
            Environment.SetEnvironmentVariable(name, null);
            File.Delete(file);
            Assert.Throws<InvalidOperationException>(() => secrets.Get(name));
            Environment.SetEnvironmentVariable(name + "_FILE", null);
            Assert.Null(secrets.Get(name));
        }
        finally
        {
            Environment.SetEnvironmentVariable(name, null);
            Environment.SetEnvironmentVariable(name + "_FILE", null);
            File.Delete(file);
        }
    }

    [Fact]
    public async Task Health_command_follows_readiness()
    {
        await using var g = await TestGuardian.RunningAsync();
        async Task<int> Health() => await Commands.RunAsync(["saude", g.BaseUrl + "/health/ready"]);
        Assert.Equal(0, await Health());
        g.DeleteLedger();
        await g.Ledger.VerifyAsync();
        Assert.Equal(1, await Health());
        await g.StopAsync();
        Assert.Equal(1, await Health());
    }
}
