using System.Net;
using System.Text.Json.Nodes;
using Stk.Guardian.Application;

namespace Stk.Guardian.Tests;

/// <summary>CT12, CT14, CA12.</summary>
public class ClientTests
{
    [Fact]
    public async Task Ct12_200_simultaneous_emissions_and_60_repeats_of_one_nonce()
    {
        await using var g = await TestGuardian.RunningAsync();
        var client = TestClient.Register(g);
        var requests = Enumerable.Range(0, 200).Select(_ => client.Request(g)).ToList();
        var responses = await Task.WhenAll(requests.Select(r => client.SendAsync(g, r)));
        Assert.All(responses, r => Assert.Equal(HttpStatusCode.Created, r.StatusCode));

        var repeated = client.Request(g);
        var bodies = Enumerable.Range(0, 60).Select(_ => repeated.DeepClone()).ToList();
        var replays = await Task.WhenAll(bodies.Select(b => client.SendAsync(g, b)));
        Assert.Equal(1, replays.Count(r => r.StatusCode == HttpStatusCode.Created));
        Assert.Equal(59, replays.Count(r => r.StatusCode == HttpStatusCode.Conflict));

        Assert.Equal(201, g.Lines().Length);
        var result = await g.Ledger.VerifyAsync();
        Assert.Equal("intact", result.Status);
        Assert.Equal("match", result.CheckpointStatus);
        Assert.Equal(201, result.Records);
    }

    [Fact]
    public async Task Ct14_one_client_cannot_read_or_issue_as_another_and_revocation_is_immediate()
    {
        await using var g = await TestGuardian.RunningAsync();
        var a = TestClient.Register(g, "a");
        var b = TestClient.Register(g, "b");
        var seal = await (await a.SendAsync(g, a.Request(g))).Json(HttpStatusCode.Created);
        var payload = seal.GetProperty("payload");
        var id = payload.GetProperty("protocol_id").GetString();
        Assert.Equal("client", payload.GetProperty("origin").GetString());
        Assert.Equal(a.Did, payload.GetProperty("client_did").GetString());
        Assert.Equal(a.Id, payload.GetProperty("credential_id").GetString());

        await (await Api.Send(g, HttpMethod.Get, $"/api/v2/guardian/seals/{id}", bearer: a.Credential)).Json();
        await (await Api.Send(g, HttpMethod.Get, $"/api/v2/guardian/seals/{id}", bearer: b.Credential))
            .Json(HttpStatusCode.NotFound);

        // B signs with its key but claims to be A; A's request sent with B's credential.
        await (await b.SendAsync(g, b.Request(g, did: a.Did))).Json(HttpStatusCode.Forbidden);
        await (await Api.Send(g, HttpMethod.Post, "/api/v2/guardian/seals", a.Request(g), b.Credential))
            .Json(HttpStatusCode.Forbidden);

        g.Get<ClientService>().Revoke(a.Id);
        await (await a.SendAsync(g, a.Request(g))).Json(HttpStatusCode.Unauthorized);
        await (await Api.Send(g, HttpMethod.Get, $"/api/v2/guardian/seals/{id}", bearer: a.Credential))
            .Json(HttpStatusCode.Unauthorized);
        await g.RestartAsync();
        await (await a.SendAsync(g, a.Request(g))).Json(HttpStatusCode.Unauthorized);
        Assert.Single(g.Lines());
    }

    [Fact]
    public async Task Forged_stale_or_malformed_requests_are_refused()
    {
        await using var g = await TestGuardian.RunningAsync();
        var client = TestClient.Register(g);

        var tampered = client.Request(g);
        tampered["payload"]!["envelope_sha256"] = new string('f', 64);
        await (await client.SendAsync(g, tampered)).Json(HttpStatusCode.Forbidden);
        await (await client.SendAsync(g, client.Request(g, at: g.Clock.UtcNow.AddMinutes(-6))))
            .Json(HttpStatusCode.Forbidden);
        await (await client.SendAsync(g, client.Request(g, at: g.Clock.UtcNow.AddMinutes(6))))
            .Json(HttpStatusCode.Forbidden);
        var extra = client.Request(g);
        extra["payload"]!["admin"] = true;
        await (await client.SendAsync(g, extra)).Json(HttpStatusCode.BadRequest);
        await (await client.SendAsync(g, client.Request(g, nonce: "curto"))).Json(HttpStatusCode.BadRequest);
        await (await client.SendAsync(g, new JsonObject())).Json(HttpStatusCode.BadRequest);

        foreach (var bearer in new[] { null, "x", "stkg_" + client.Id + "_" + new string('0', 64), client.Credential + "a" })
            await (await Api.Send(g, HttpMethod.Post, "/api/v2/guardian/seals", client.Request(g), bearer))
                .Json(HttpStatusCode.Unauthorized);
        Assert.Empty(g.Lines());

        var stored = g.Stored("clients");
        Assert.DoesNotContain(client.Credential.Split('_')[2], stored);
    }

    [Fact]
    public async Task Client_name_has_1_to_100_visible_characters()
    {
        await using var g = await TestGuardian.RunningAsync();
        var clients = g.Get<ClientService>();
        var did = new TestClient().Did;
        Assert.Equal("Joana & Cia <x>", clients.Create("  Joana & Cia <x> ", did).Client.Name);
        clients.Create(new string('a', 100), did);
        foreach (var bad in new[] { "", "   ", new string('a', 101), "a\nb", "a\u202Eb", "a\u200Bb", "a\u2028b", null })
            Assert.Throws<GuardianException>(() => clients.Create(bad, did));
    }

    [Fact]
    public async Task Version_1_routes_are_gone_and_there_is_no_cors()
    {
        await using var g = await TestGuardian.RunningAsync();
        foreach (var path in new[] { "/api/v1/guardian/metadata", "/api/v1/guardian/seals/VG-1" })
            await (await g.Http.GetAsync(path)).Json(HttpStatusCode.Gone);
        await (await Api.Send(g, HttpMethod.Post, "/api/v1/guardian/seals", new JsonObject())).Json(HttpStatusCode.Gone);

        var preflight = await Api.Send(g, HttpMethod.Options, "/api/v2/guardian/seals", change: r =>
        {
            r.Headers.Add("Origin", "https://evil.example");
            r.Headers.Add("Access-Control-Request-Method", "POST");
        });
        Assert.False(preflight.Headers.Contains("Access-Control-Allow-Origin"));
        await (await g.Http.GetAsync("/api/v2/nada")).Json(HttpStatusCode.NotFound);
    }
}
