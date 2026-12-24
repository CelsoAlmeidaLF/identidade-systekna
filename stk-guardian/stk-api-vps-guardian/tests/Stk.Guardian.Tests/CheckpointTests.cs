using Stk.Guardian.Application;
using Stk.Guardian.Domain;

namespace Stk.Guardian.Tests;

public class CheckpointTests
{
    [Fact]
    public async Task Failed_checkpoint_write_keeps_the_record_and_stops_the_next_emission()
    {
        if (OperatingSystem.IsWindows()) return;
        await using var g = await TestGuardian.RunningAsync();
        await g.IssueAsync(1);
        var before = File.ReadAllBytes(g.CheckpointFile);
        File.SetUnixFileMode(g.Outside, UnixFileMode.UserRead | UnixFileMode.UserExecute);

        var seal = await g.Ledger.IssueAsync(TestGuardian.Content());
        Assert.Equal(2, seal.Payload.LedgerSequence);
        Assert.Equal(CheckpointStatus.WriteFailed, g.Ledger.Current.CheckpointStatus);
        await Assert.ThrowsAsync<GuardianException>(() => g.Ledger.IssueAsync(TestGuardian.Content()));
        Assert.Equal(before, File.ReadAllBytes(g.CheckpointFile));
        Assert.Equal(2, g.Lines().Length);

        // After restart the ledger is ahead of the outside record, which is accepted.
        File.SetUnixFileMode(g.Outside, UnixFileMode.UserRead | UnixFileMode.UserWrite | UnixFileMode.UserExecute);
        await g.RestartAsync();
        Assert.Equal(CheckpointStatus.Behind, g.Ledger.Current.CheckpointStatus);
        await g.IssueAsync(1);
        Assert.Equal(CheckpointStatus.Match, (await g.Ledger.VerifyAsync()).CheckpointStatus);
    }

    [Theory]
    [InlineData("missing", "checkpoint_missing", "intact")]
    [InlineData("garbage", "checkpoint_invalid", "diverged")]
    [InlineData("forged", "checkpoint_invalid", "diverged")]
    public async Task Bad_outside_record_stops_emission_and_is_not_rewritten(string kind, string reason, string status)
    {
        await using var g = await TestGuardian.RunningAsync();
        await g.IssueAsync(2);
        if (kind == "missing") File.Delete(g.CheckpointFile);
        else if (kind == "garbage") File.WriteAllText(g.CheckpointFile, "nada");
        else File.WriteAllText(g.CheckpointFile,
            File.ReadAllText(g.CheckpointFile).Replace("\"sequence\":2", "\"sequence\":1"));
        var content = File.Exists(g.CheckpointFile) ? File.ReadAllText(g.CheckpointFile) : null;

        await Assert.ThrowsAsync<GuardianException>(() => g.Ledger.IssueAsync(TestGuardian.Content()));
        await g.RestartAsync();
        Assert.Equal(status, g.Ledger.Current.Status);
        Assert.Equal(reason, g.Ledger.Current.ReasonCode);
        Assert.False(g.Ledger.IssuingEnabled);
        Assert.Equal(content, File.Exists(g.CheckpointFile) ? File.ReadAllText(g.CheckpointFile) : null);
    }

    [Fact]
    public async Task Without_outside_folder_nothing_is_issued_and_inside_data_is_refused()
    {
        await using var g = new TestGuardian();
        await g.InitAsync();
        g.Config["Guardian:CheckpointDir"] = "";
        await g.StartAsync();
        Assert.Equal(CheckpointStatus.NotConfigured, g.Ledger.Current.CheckpointStatus);
        Assert.False(g.Ledger.IssuingEnabled);
        g.Config["Guardian:CheckpointDir"] = Path.Combine(g.Data, "cp");
        Assert.Throws<Stk.Api.VpsGuardian.ConfigurationException>(() => g.Settings());
    }

    [Fact]
    public async Task Init_refuses_when_anything_of_a_previous_ledger_exists()
    {
        await using var g = new TestGuardian();
        await g.InitAsync();
        await Assert.ThrowsAsync<GuardianException>(() => g.Command("iniciar-livro"));
        g.DeleteLedger();
        g.DeleteKeyring();
        await Assert.ThrowsAsync<GuardianException>(() => g.Command("iniciar-livro"));
        Assert.False(g.LedgerExists);
    }
}
