using System.Diagnostics;
using System.Net;
using Stk.Guardian.Application;
using Stk.Guardian.Domain;
using Stk.Guardian.Infrastructure;
using Xunit.Abstractions;

namespace Stk.Guardian.Tests;

/// <summary>Local measurement, run only with STK_GUARDIAN_PERF=1.</summary>
public class PerformanceTests(ITestOutputHelper output)
{
    [Fact]
    public async Task Emission_and_verification_with_100k_records()
    {
        if (Environment.GetEnvironmentVariable("STK_GUARDIAN_PERF") != "1") return;
        await using var g = new TestGuardian();
        await g.InitAsync();
        var signer = PemGuardianSigner.Load(g.Config["Guardian:KeyPath"], g.Secrets["STK_GUARDIAN_KEY_PASSWORD"]);
        var keyring = g.NewStorage().Keyrings.Read()!;
        var ledgerId = keyring.LedgerId;
        var previous = Formats.ZeroHash;
        // With MySQL the records are generated in a folder and brought in with "importar-livro".
        var source = g.IsMySql ? Directory.CreateDirectory(Path.Combine(g.Root, "origem")).FullName : g.Data;
        if (g.IsMySql) new FileKeyringStore(source).Write(keyring);
        await using (var file = new FileStream(Path.Combine(source, "ledger-v2.jsonl"), FileMode.Append))
        {
            for (var i = 1; i <= 100_000; i++)
            {
                var payload = new SealPayload(SealPayload.SchemaV2, ledgerId, $"VG-20261223-{i:X32}",
                    "systekna-vps-guardian-001", "did:web:guardian.systekna.local", SealPayload.AlgorithmName,
                    signer.KeyId, new string('a', 64), null, null, null, null, SealOrigins.Operator,
                    Formats.Timestamp(DateTimeOffset.UtcNow), $"perf-nonce-{i:D12}", i, previous);
                var canonical = payload.Canonical();
                previous = Formats.Sha256Hex(canonical);
                file.Write(new SignedSeal(payload, previous, Convert.ToBase64String(signer.Sign(canonical))).ToLine());
                file.WriteByte((byte)'\n');
            }
        }
        new FileCheckpointStore(g.Outside).Write(
            LedgerService.SignCheckpoint(signer, ledgerId, 100_000, previous, DateTimeOffset.UtcNow));

        var watch = Stopwatch.StartNew();
        if (g.IsMySql)
        {
            g.DeleteLedger();
            g.DeleteKeyring();
            Assert.Equal(0, (await g.Command("importar-livro", source)).Code);
            output.WriteLine($"importar-livro {watch.ElapsedMilliseconds} ms");
            watch.Restart();
        }
        await g.StartAsync();
        output.WriteLine($"{(g.IsMySql ? "mysql" : "file")}: {new FileInfo(Path.Combine(source, "ledger-v2.jsonl")).Length / 1_000_000} MB; "
            + $"start with verification {watch.ElapsedMilliseconds} ms");
        Assert.True(g.Ledger.IssuingEnabled, g.Ledger.Current.ReasonCode);
        output.WriteLine($"verification on demand {(await g.Ledger.VerifyAsync()).DurationMs} ms");


        var admin = await Api.SignIn(g, await Api.CreateOperator(g));
        var times = new List<double>();
        var slow = new List<string>();
        for (var i = 0; i < 300; i++)
        {
            var one = Stopwatch.StartNew();
            await (await Api.Send(g, HttpMethod.Post, "/api/v2/admin/seals", Api.OperatorSeal(), admin: admin))
                .Json(HttpStatusCode.Created);
            times.Add(one.Elapsed.TotalMilliseconds);
            if (one.Elapsed.TotalMilliseconds > 200) slow.Add($"#{i + 1}: {one.Elapsed.TotalMilliseconds:F0} ms");
        }
        output.WriteLine($"emissions above 200 ms: {slow.Count} {string.Join(", ", slow.Take(5))}");
        times.Sort();
        output.WriteLine($"emission over HTTP, 300 sequential: p50 {times[149]:F1} ms, p95 {times[284]:F1} ms, max {times[^1]:F1} ms");
        // Cost of each periodic verification: processor time and how long an emission waits for it.
        // Measured after the database settled, three times.
        for (var round = 0; round < 3; round++)
        {
            await Task.Delay(TimeSpan.FromSeconds(3));
            var cpu = Process.GetCurrentProcess().TotalProcessorTime;
            var running = Task.Run(() => g.Ledger.VerifyAsync());
            var waits = new List<double>();
            while (!running.IsCompleted)
            {
                var one = Stopwatch.StartNew();
                await g.Ledger.IssueAsync(TestGuardian.Content());
                waits.Add(one.Elapsed.TotalMilliseconds);
            }
            var result = await running;
            output.WriteLine($"verification of {result.Records}: {result.DurationMs} ms, processor time "
                             + $"{(Process.GetCurrentProcess().TotalProcessorTime - cpu).TotalSeconds:F1} s, "
                             + $"{waits.Count} emissions meanwhile, longest {waits.Max():F0} ms");
        }
        output.WriteLine($"temp folder: {g.Root}; filesystem of temp: {Path.GetTempPath()}");
    }
}
