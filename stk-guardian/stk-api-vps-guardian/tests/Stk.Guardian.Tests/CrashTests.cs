using System.Diagnostics;
using System.Net;
using System.Net.Http.Json;
using System.Net.Sockets;
using System.Text;
using Stk.Guardian.Application;
using Stk.Guardian.Domain;

namespace Stk.Guardian.Tests;

/// <summary>CT09: interrupted writes.</summary>
public class CrashTests
{
    [FileOnlyFact]
    public async Task Unfinished_final_line_is_quarantined_and_the_ledger_continues()
    {
        await using var g = await TestGuardian.RunningAsync();
        await g.IssueAsync(3);
        await g.StopAsync();
        const string partial = "{\"payload\":{\"algorithm\":\"ECD";
        File.AppendAllText(g.LedgerFile, partial);
        await g.StartAsync();

        Assert.True(g.Ledger.IssuingEnabled, g.Ledger.Current.ReasonCode);
        var quarantine = Assert.Single(Directory.GetFiles(g.Data, "ledger-v2.quarentena-*.bin"));
        Assert.Equal(partial, File.ReadAllText(quarantine));
        var next = (await g.IssueAsync(1))[0];
        Assert.Equal(4, next.Payload.LedgerSequence);
        Assert.Equal(LedgerStatus.Intact, (await g.Ledger.VerifyAsync()).Status);
    }

    [FileOnlyFact]
    public async Task Unfinished_line_covered_by_the_checkpoint_is_divergence()
    {
        await using var g = await TestGuardian.RunningAsync();
        await g.IssueAsync(3);
        await g.StopAsync();
        var bytes = File.ReadAllBytes(g.LedgerFile);
        File.WriteAllBytes(g.LedgerFile, bytes[..^20]);
        await g.StartAsync();

        Assert.Equal("truncated_below_checkpoint", g.Ledger.Current.ReasonCode);
        Assert.False(g.Ledger.IssuingEnabled);
        Assert.Empty(Directory.GetFiles(g.Data, "ledger-v2.quarentena-*.bin"));
        Assert.Equal(bytes.Length - 20, new FileInfo(g.LedgerFile).Length);
    }

    [Fact]
    public async Task Ct09_process_killed_while_writing_keeps_a_contiguous_ledger()
    {
        await using var g = new TestGuardian();
        await g.InitAsync();
        var secret = await Api.CreateOperator(g);
        var accepted = new List<string>();

        for (var round = 0; round < 3; round++)
        {
            var listener = new TcpListener(IPAddress.Loopback, 0);
            listener.Start();
            var port = ((IPEndPoint)listener.LocalEndpoint).Port;
            listener.Stop();

            var start = new ProcessStartInfo("dotnet")
            {
                WorkingDirectory = g.Root, RedirectStandardOutput = true, RedirectStandardError = true,
            };
            start.ArgumentList.Add(Path.Combine(AppContext.BaseDirectory, "Stk.Api.VpsGuardian.dll"));
            start.ArgumentList.Add($"--urls=http://127.0.0.1:{port}");
            foreach (var (key, value) in g.Config) start.Environment[key.Replace(":", "__")] = value;
            foreach (var (key, value) in g.Secrets) start.Environment[key] = value;
            start.Environment["ASPNETCORE_ENVIRONMENT"] = "Production";

            using var process = Process.Start(start)!;
            process.OutputDataReceived += (_, _) => { };
            process.ErrorDataReceived += (_, _) => { };
            process.BeginOutputReadLine();
            process.BeginErrorReadLine();
            try
            {
                var url = $"http://127.0.0.1:{port}";
                using var http = new HttpClient(new SocketsHttpHandler { UseCookies = false }) { BaseAddress = new Uri(url) };
                for (var i = 0; ; i++)
                {
                    try { if ((await http.GetAsync("/health/ready")).IsSuccessStatusCode) break; }
                    catch (HttpRequestException) { }
                    Assert.True(i < 300 && !process.HasExited, "service did not become ready");
                    await Task.Delay(50);
                }

                // A later TOTP step on each round (the child process runs on the real clock).
                async Task<HttpResponseMessage> Post(string path, object body, string? pending = null)
                {
                    var request = new HttpRequestMessage(HttpMethod.Post, path) { Content = JsonContent.Create(body) };
                    request.Headers.Add("Origin", url);
                    if (pending is not null) request.Headers.Add("Cookie", pending);
                    return await http.SendAsync(request);
                }
                var first = await Post("/api/v2/admin/session",
                    new { username = "operador", password = TestGuardian.Password });
                var session = await Post("/api/v2/admin/session/mfa",
                    new { totp_code = Totp.Code(Api.FromBase32(secret), Totp.Step(DateTimeOffset.UtcNow) + round - 1) },
                    Api.PendingCookie(first));
                var csrf = (await session.Json()).GetProperty("csrf_token").GetString()!;
                var cookie = Api.SetCookie(session, "__Host-stkg");

                var writers = Enumerable.Range(0, 8).Select(_ => Task.Run(async () =>
                {
                    while (true)
                    {
                        var request = new HttpRequestMessage(HttpMethod.Post, "/api/v2/admin/seals")
                        {
                            Content = new StringContent(Api.OperatorSeal().ToJsonString(), Encoding.UTF8, "application/json"),
                        };
                        request.Headers.Add("Cookie", cookie);
                        request.Headers.Add("X-CSRF-Token", csrf);
                        request.Headers.Add("Origin", url);
                        try
                        {
                            var response = await http.SendAsync(request);
                            if (response.StatusCode != HttpStatusCode.Created) return;
                            var id = (await response.Json(HttpStatusCode.Created)).GetProperty("record_hash").GetString()!;
                            lock (accepted) accepted.Add(id);
                        }
                        catch (Exception e) when (e is HttpRequestException or IOException or TaskCanceledException) { return; }
                    }
                })).ToArray();

                await Task.Delay(400 + round * 150);
                process.Kill();
                await Task.WhenAll(writers);
            }
            finally
            {
                if (!process.HasExited) process.Kill();
                await process.WaitForExitAsync();
            }

            var (code, output) = await g.Command("verificar-livro");
            // Only an unfinished last line may remain, to be quarantined on the next start.
            if (code != 0) Assert.Contains("incomplete_line", output);
        }

        await g.StartAsync();
        Assert.True(g.Ledger.IssuingEnabled, g.Ledger.Current.ReasonCode);
        var records = g.Lines();
        Assert.NotEmpty(accepted);
        Assert.True(records.Length >= accepted.Count);
        var text = string.Join('\n', records);
        Assert.All(accepted, hash => Assert.Contains($"\"record_hash\":\"{hash}\"", text));
    }
}
