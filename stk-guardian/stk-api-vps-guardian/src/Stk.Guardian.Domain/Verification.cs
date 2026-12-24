using System.Security.Cryptography;

namespace Stk.Guardian.Domain;

public static class LedgerStatus
{
    public const string Intact = "intact", Diverged = "diverged", NotInitialized = "not_initialized", Unavailable = "unavailable";
}

public static class CheckpointStatus
{
    public const string Match = "match", Behind = "behind", Mismatch = "mismatch", Missing = "missing",
        WriteFailed = "write_failed", NotConfigured = "not_configured";
}

public sealed record VerificationResult(
    string Status, long Records, long? FirstDivergentSequence, string? ReasonCode, string Message,
    string CheckpointStatus, long? CheckpointSequence, string LastVerifiedAtUtc, long DurationMs);

/// <summary>Raw content of the ledger: complete lines and, possibly, a final line without newline.</summary>
public sealed record LedgerScan(bool Exists, IReadOnlyList<ReadOnlyMemory<byte>> Lines, ReadOnlyMemory<byte> Tail)
{
    public static readonly LedgerScan Absent = new(false, [], default);
}

public sealed record ChainInput(
    Keyring? Keyring, bool KeyringUnreadable, LedgerScan Scan, CheckpointRead Checkpoint,
    long KnownSequence, string KnownHash, bool Running, string? PinnedRootKeyId);

/// <summary><paramref name="Verified"/> is the prefix of records that passed every check.</summary>
public sealed record ChainAnalysis(
    string Status, long? FirstDivergentSequence, string? ReasonCode, string CheckpointStatus,
    long? CheckpointSequence, IReadOnlyList<SignedSeal> Verified, bool RecoverableTail);

public static class ChainVerifier
{
    public static ChainAnalysis Analyze(ChainInput input)
    {
        var (keyring, scan, cp) = (input.Keyring, input.Scan, input.Checkpoint);
        var cpSequence = cp.Value?.Payload.Sequence;
        var cpStatus = cp.State switch
        {
            CheckpointState.Missing => CheckpointStatus.Missing,
            CheckpointState.NotConfigured => CheckpointStatus.NotConfigured,
            _ => CheckpointStatus.Mismatch,
        };

        ChainAnalysis Fail(long? sequence, string reason, IReadOnlyList<SignedSeal>? verified = null) =>
            new(LedgerStatus.Diverged, sequence, reason, cpStatus, cpSequence, verified ?? [], false);

        if (keyring is null && !input.KeyringUnreadable && !scan.Exists && input.KnownSequence == 0
            && cp.State is CheckpointState.Missing or CheckpointState.NotConfigured)
            return new(LedgerStatus.NotInitialized, null, "not_initialized", cpStatus, null, [], false);

        if (input.KeyringUnreadable) return Fail(null, "keyring_invalid");
        if (keyring is null) return Fail(null, "keyring_missing");
        if (!keyring.IsValid(input.PinnedRootKeyId)) return Fail(null, "keyring_invalid");
        if (!scan.Exists) return Fail(1, "ledger_missing");

        var verified = new List<SignedSeal>(scan.Lines.Count);
        var (firstBad, reason) = CheckRecords(keyring, scan.Lines, verified);
        if (reason is not null) return Fail(firstBad, reason, verified);

        var count = verified.Count;
        string HashAt(long sequence) => sequence == 0 ? Formats.ZeroHash : verified[(int)sequence - 1].RecordHash;

        // What this process has already seen must still be there, unchanged.
        if (input.KnownSequence > count || HashAt(input.KnownSequence) != input.KnownHash)
            return Fail(Math.Min(input.KnownSequence, count + 1), "known_record_lost", verified);
        if (input.Running && (input.KnownSequence != count || !scan.Tail.IsEmpty))
            return Fail(input.KnownSequence + 1, "file_changed", verified);

        if (cp.State == CheckpointState.Present)
        {
            var value = cp.Value!.Payload;
            if (!cp.Value.IsAuthentic(keyring)) return Fail(null, "checkpoint_invalid", verified);
            if (value.Sequence > count) return Fail(count + 1, "truncated_below_checkpoint", verified);
            if (value.RecordHash != HashAt(value.Sequence)) return Fail(value.Sequence, "checkpoint_mismatch", verified);
            cpStatus = value.Sequence == count ? CheckpointStatus.Match : CheckpointStatus.Behind;
        }
        else if (cp.State == CheckpointState.Invalid)
        {
            return Fail(null, "checkpoint_invalid", verified);
        }

        if (!scan.Tail.IsEmpty)
        {
            // An unfinished write is only recoverable when the outside checkpoint proves it was never committed.
            var recoverable = cp.State == CheckpointState.Present;
            return new(LedgerStatus.Diverged, count + 1, "incomplete_line", cpStatus, cpSequence, verified, recoverable);
        }

        var blocking = cp.State switch
        {
            CheckpointState.Missing => "checkpoint_missing",
            CheckpointState.NotConfigured => "checkpoint_not_configured",
            _ => null,
        };
        return new(LedgerStatus.Intact, null, blocking, cpStatus, cpSequence, verified, false);
    }

    private static (long?, string?) CheckRecords(
        Keyring keyring, IReadOnlyList<ReadOnlyMemory<byte>> lines, List<SignedSeal> verified)
    {
        // The expensive part (parse, hash, signature) runs in parallel; chaining is sequential.
        var parsed = new SignedSeal?[lines.Count];
        var errors = new string?[lines.Count];
        Parallel.For(0, lines.Count,
            () => new Dictionary<int, ECDsa>(),
            (i, _, keys) =>
            {
                if (!StrictJson.TryParse(lines[i], out var root) || SignedSeal.Parse(root) is not { } seal)
                {
                    errors[i] = "format";
                    return keys;
                }
                parsed[i] = seal;
                var canonical = seal.Payload.Canonical();
                var index = keyring.IndexForSequence(i + 1);
                if (seal.Payload.LedgerSequence != i + 1) errors[i] = "sequence";
                else if (seal.Payload.LedgerId != keyring.LedgerId) errors[i] = "ledger_id";
                else if (Formats.Sha256Hex(canonical) != seal.RecordHash) errors[i] = "record_hash";
                else if (index < 0 || keyring.Keys[index].KeyId != seal.Payload.KeyId) errors[i] = "key_id";
                else
                {
                    if (!keys.TryGetValue(index, out var key))
                        keys[index] = key = KeyMath.Load(keyring.Keys[index].PublicKeyPem);
                    if (!KeyMath.Verify(key, canonical, seal.SignatureB64)) errors[i] = "signature";
                }
                return keys;
            },
            keys => { foreach (var key in keys.Values) key.Dispose(); });

        var nonces = new HashSet<string>(StringComparer.Ordinal);
        var protocols = new HashSet<string>(StringComparer.Ordinal);
        var previous = Formats.ZeroHash;
        for (var i = 0; i < lines.Count; i++)
        {
            var error = errors[i];
            var seal = parsed[i];
            if (error is null && seal!.Payload.PreviousLedgerHash != previous) error = "previous_hash";
            if (error is null && !nonces.Add(seal!.Payload.Nonce)) error = "nonce_repeated";
            if (error is null && !protocols.Add(seal!.Payload.ProtocolId)) error = "protocol_repeated";
            if (error is not null) return (i + 1, error);
            verified.Add(seal!);
            previous = seal!.RecordHash;
        }
        return (null, null);
    }
}
