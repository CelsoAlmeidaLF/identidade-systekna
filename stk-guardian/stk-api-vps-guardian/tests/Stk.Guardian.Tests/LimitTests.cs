using System.Net;
using System.Text;

namespace Stk.Guardian.Tests;

/// <summary>CT15, CA13 and the HTTP surface.</summary>
public class LimitTests
{
    [Fact]
    public async Task Ct15_large_bodies_are_refused_and_the_ledger_does_not_grow()
    {
        await using var g = await TestGuardian.RunningAsync();
        var huge = new string('a', 20 * 1024 * 1024);
        foreach (var chunked in new[] { false, true })
        {
            var request = new HttpRequestMessage(HttpMethod.Post, "/api/v2/guardian/seals/verify")
            {
                Content = new StringContent(huge, Encoding.UTF8, "application/json"),
            };
            if (chunked) request.Headers.TransferEncodingChunked = true;
            else request.Headers.ExpectContinue = true;
            try { Assert.Equal(HttpStatusCode.RequestEntityTooLarge, (await g.Http.SendAsync(request)).StatusCode); }
            // The server may close the connection before the client finishes sending.
            catch (HttpRequestException) { }
        }
        var justOver = await g.Http.PostAsync("/api/v2/guardian/seals/verify",
            new StringContent(new string('a', 8193), Encoding.UTF8, "application/json"));
        Assert.Equal(HttpStatusCode.RequestEntityTooLarge, justOver.StatusCode);
        Assert.Empty(g.Lines());
    }

    [Fact]
    public async Task Ct15_bursts_get_429_with_retry_after()
    {
        await using var g = await TestGuardian.RunningAsync(t =>
        {
            t.Config["Guardian:Limits:ClientPerMinute"] = "5";
            t.Config["Guardian:Limits:PublicPerMinute"] = "5";
            t.Config["Guardian:Limits:AuthFailuresPerMinute"] = "3";
            t.Config["Guardian:Limits:AdminPerMinute"] = "4";
        });
        var client = TestClient.Register(g);
        var statuses = new List<HttpStatusCode>();
        for (var i = 0; i < 9; i++) statuses.Add((await client.SendAsync(g, client.Request(g))).StatusCode);
        Assert.Equal(5, statuses.Count(s => s == HttpStatusCode.Created));
        Assert.Equal(4, statuses.Count(s => s == HttpStatusCode.TooManyRequests));
        Assert.Equal(5, g.Lines().Length);

        for (var i = 0; i < 5; i++) await g.Http.GetAsync("/api/v2/guardian/metadata");
        var limited = await g.Http.GetAsync("/api/v2/guardian/metadata");
        Assert.Equal(HttpStatusCode.TooManyRequests, limited.StatusCode);
        Assert.True(limited.Headers.RetryAfter!.Delta > TimeSpan.Zero);
        // Health has its own quota: the panel polls it all the time.
        for (var i = 0; i < 80; i++)
            Assert.Equal(HttpStatusCode.OK, (await g.Http.GetAsync("/health/ready")).StatusCode);

        for (var i = 0; i < 3; i++)
            Assert.Equal(HttpStatusCode.Unauthorized,
                (await Api.Send(g, HttpMethod.Get, "/api/v2/guardian/seals/x", bearer: "errada")).StatusCode);
        Assert.Equal(HttpStatusCode.TooManyRequests,
            (await Api.Send(g, HttpMethod.Get, "/api/v2/guardian/seals/x", bearer: "errada")).StatusCode);

        for (var i = 0; i < 4; i++) await g.Http.GetAsync("/api/v2/admin/session");
        Assert.Equal(HttpStatusCode.TooManyRequests, (await g.Http.GetAsync("/api/v2/admin/session")).StatusCode);

        g.Clock.Advance(TimeSpan.FromMinutes(2));
        Assert.Equal(HttpStatusCode.Created, (await client.SendAsync(g, client.Request(g))).StatusCode);
    }

    [Fact]
    public async Task Panel_is_served_with_strict_headers_and_no_server_files()
    {
        await using var g = await TestGuardian.RunningAsync();
        var page = await g.Http.GetAsync("/");
        Assert.Equal(HttpStatusCode.OK, page.StatusCode);
        Assert.Equal("text/html", page.Content.Headers.ContentType!.MediaType);
        var csp = page.Headers.GetValues("Content-Security-Policy").Single();
        Assert.Contains("default-src 'self'", csp);
        Assert.DoesNotContain("unsafe", csp);
        Assert.Equal("nosniff", page.Headers.GetValues("X-Content-Type-Options").Single());
        Assert.False(page.Headers.Contains("Server"));
        foreach (var path in new[] { "/fonts/OFL-Inter.txt", "/fonts/OFL-Outfit.txt", "/api.js",
                     "/fonts/inter-latin-wght-normal.woff2" })
            Assert.Equal(HttpStatusCode.OK, (await g.Http.GetAsync(path)).StatusCode);
        foreach (var path in new[] { "/server.py", "/.arquivo/server-1.x.py", "/server-1.x.py", "/README.md", "/README",
                     "/appsettings.json", "/swagger/index.html", "/swagger/v1/swagger.json", "/%2e%2e/appsettings.json",
                     "/keyring.json" })
            Assert.Equal(HttpStatusCode.NotFound, (await g.Http.GetAsync(path)).StatusCode);
        var published = Directory.EnumerateFiles(Path.Combine(AppContext.BaseDirectory, "wwwroot"), "*",
            SearchOption.AllDirectories);
        Assert.DoesNotContain(published, f => f.EndsWith(".py") || f.EndsWith(".md") || f.Contains(".arquivo"));
    }

    [Theory]
    [InlineData("AllowedHosts", "*")]
    [InlineData("AllowedHosts", "")]
    [InlineData("FORWARDEDHEADERS_ENABLED", "true")]
    public async Task Unsafe_configuration_refuses_to_start(string key, string value)
    {
        await using var g = new TestGuardian();
        g.Config[key] = value;
        await Assert.ThrowsAsync<Stk.Api.VpsGuardian.ConfigurationException>(g.StartAsync);
    }

    [Fact]
    public async Task Forwarded_headers_count_only_from_a_configured_proxy()
    {
        await using var g = await TestGuardian.RunningAsync(t => t.Config["Guardian:Limits:PublicPerMinute"] = "2");
        Task<HttpResponseMessage> From(string ip) => Api.Send(g, HttpMethod.Get, "/api/v2/guardian/metadata",
            change: r => r.Headers.Add("X-Forwarded-For", ip));
        await From("203.0.113.1");
        await From("203.0.113.2");
        Assert.Equal(HttpStatusCode.TooManyRequests, (await From("203.0.113.3")).StatusCode);

        g.Config["Guardian:TrustedProxies:0"] = "127.0.0.1";
        await g.RestartAsync();
        for (var i = 1; i <= 4; i++) Assert.Equal(HttpStatusCode.OK, (await From($"203.0.113.{i}")).StatusCode);
    }
}
