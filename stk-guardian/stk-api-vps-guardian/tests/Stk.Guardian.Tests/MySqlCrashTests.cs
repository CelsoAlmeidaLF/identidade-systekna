using System.Diagnostics;
using System.Net;
using System.Security.Cryptography;
using Stk.Guardian.Application;
using Stk.Guardian.Domain;

namespace Stk.Guardian.Tests;

/// <summary>
/// The MySQL server itself is killed during emission. It restarts the server, so it runs alone:
/// STK_GUARDIAN_TEST_MYSQL_DIR (folder given to mysql-local.sh) plus --filter MySqlCrashTests.
/// </summary>
public class MySqlCrashTests
{
    private static string Script(string action, string folder)
    {
        var directory = new DirectoryInfo(AppContext.BaseDirectory);
        while (!Directory.Exists(Path.Combine(directory!.FullName, "testes-integrados"))) directory = directory.Parent;
        var start = new ProcessStartInfo("bash");
        foreach (var argument in new[] { Path.Combine(directory.FullName, "testes-integrados", "mysql-local.sh"),
                     action, folder, TestMySql.Port.ToString() })
            start.ArgumentList.Add(argument);
        using var process = Process.Start(start)!;
        process.WaitForExit();
        Assert.Equal(0, process.ExitCode);
        return "";
    }

    [MySqlServerFact]
    public async Task Database_killed_while_emitting_loses_no_returned_seal()
    {
        var folder = Environment.GetEnvironmentVariable("STK_GUARDIAN_TEST_MYSQL_DIR")!;
        await using var g = await TestGuardian.RunningAsync();
        var returned = new List<SignedSeal>();

        for (var round = 0; round < 3; round++)
        {
            var writers = Enumerable.Range(0, 8).Select(_ => Task.Run(async () =>
            {
                while (true)
                {
                    try
                    {
                        var seal = await g.Ledger.IssueAsync(TestGuardian.Content(
                            Convert.ToHexString(RandomNumberGenerator.GetBytes(16))));
                        lock (returned) returned.Add(seal);
                    }
                    catch (GuardianException) { return; }
                }
            })).ToArray();
            await Task.Delay(400 + round * 150);
            Script("kill", folder);
            await Task.WhenAll(writers);
            Assert.False(g.Ledger.IssuingEnabled);

            await g.StopAsync();
            Script("start", folder);
            await g.StartAsync();
            Assert.True(g.Ledger.IssuingEnabled, g.Ledger.Current.ReasonCode);
        }

        Assert.NotEmpty(returned);
        var stored = string.Join('\n', g.Lines());
        Assert.All(returned, seal => Assert.Contains($"\"record_hash\":\"{seal.RecordHash}\"", stored));
        Assert.Equal(LedgerStatus.Intact, (await g.Ledger.VerifyAsync()).Status);
    }

    /// <summary>A real server restart: the same process takes the lock again and goes on, without being restarted.</summary>
    [MySqlServerFact]
    public async Task Database_restarted_and_the_service_resumes_by_itself()
    {
        var folder = Environment.GetEnvironmentVariable("STK_GUARDIAN_TEST_MYSQL_DIR")!;
        await using var g = await TestGuardian.RunningAsync(x => x.Config["Guardian:ResumeSeconds"] = "1");
        await g.IssueAsync(3);

        Script("kill", folder);
        await Assert.ThrowsAsync<GuardianException>(() => g.Ledger.IssueAsync(TestGuardian.Content()));
        Assert.Equal(HttpStatusCode.ServiceUnavailable, (await g.Http.GetAsync("/health/ready")).StatusCode);
        Script("start", folder);

        var limit = DateTime.UtcNow.AddSeconds(90);
        while ((await g.Http.GetAsync("/health/ready")).StatusCode != HttpStatusCode.OK)
        {
            Assert.True(DateTime.UtcNow < limit, $"não voltou: {g.Ledger.Current.ReasonCode}");
            await Task.Delay(500);
        }
        Assert.Equal(4, (await g.IssueAsync(1))[0].Payload.LedgerSequence);
        Assert.Equal(LedgerStatus.Intact, (await g.Ledger.VerifyAsync()).Status);
    }
}
