using System.Diagnostics;
using System.Security.Cryptography;
using Stk.Guardian.Domain;

namespace Stk.Guardian.Application;

public sealed record GuardianIdentity(string ServiceId, string Did, string? PinnedRootKeyId = null);

public sealed record SealContent(
    string EnvelopeSha256, string? VcSha256, string? CertificateSha256, string Nonce,
    string Origin, string? ClientDid, string? CredentialId);

/// <summary>
/// Owns the ledger state and is the only answer to "can it emit, and if not, why".
/// An integrity failure latches emission off until the process restarts; a lost database only suspends it
/// until the whole ledger is verified again. Queries keep working over the records that passed verification.
/// </summary>
public sealed class LedgerService(
    IGuardianLedger ledger, IKeyringStore keyrings, ICheckpointStore checkpoints, ISignerProvider signers,
    IClock clock, GuardianIdentity identity)
{
    private readonly SemaphoreSlim _gate = new(1, 1);
    private readonly SemaphoreSlim _verifying = new(1, 1);
    private VerificationResult _result = new(LedgerStatus.Unavailable, 0, null, "not_verified",
        "Livro ainda não verificado.", CheckpointStatus.Missing, null, "", 0);
    private bool _blocked = true;
    private bool _latched;
    private volatile bool _lost;
    private SignedSeal? _pending;
    private bool _started;
    private Keyring? _keyring;

    public VerificationResult Current => _lost && !_latched
        ? _result with
        {
            Status = LedgerStatus.Unavailable, ReasonCode = "storage_unavailable",
            Message = "Banco de dados indisponível. A emissão está parada até o livro ser conferido de novo.",
        }
        : _result;
    public bool IssuingEnabled => !_blocked && !_lost;
    public Keyring? Keyring => _keyring;
    public string HeadHash => ledger.HeadHash;
    /// <summary>Why the last attempt to resume could not even read the ledger, for the service log.</summary>
    public string? ResumeFailure { get; private set; }

    /// <summary>Asks the storage whether it can still be written; a "no" suspends emission.</summary>
    public bool CheckAccess()
    {
        if (_started && !_lost && ledger.CanReacquire && !ledger.HasWriteAccess()) _lost = true;
        return IssuingEnabled;
    }

    /// <summary>
    /// After a loss: takes the exclusive right again, reads everything and verifies it against what this
    /// process had and against the outside checkpoint. Any difference keeps emission off until a restart.
    /// </summary>
    public async Task<bool> TryResumeAsync(CancellationToken cancellation = default)
    {
        if (!_lost) return !_blocked;
        await _verifying.WaitAsync(cancellation);
        try
        {
            await _gate.WaitAsync(cancellation);
            try { return _lost ? Resume() : !_blocked; }
            finally { _gate.Release(); }
        }
        finally { _verifying.Release(); }
    }

    private bool Resume()
    {
        if (_latched) return false;
        var watch = Stopwatch.StartNew();
        ChainInput input;
        try
        {
            ledger.Reacquire();
            input = Snapshot();
            ResumeFailure = null;
        }
        catch (Exception e) when (e is IOException or UnauthorizedAccessException)
        {
            ResumeFailure = e.InnerException is { } inner ? $"{e.Message} {inner.Message}" : e.Message;
            return false;
        }

        // The count may differ here, so it is judged below; known records are still required.
        var analysis = ChainVerifier.Analyze(input with { Running = false });
        var reason = analysis.ReasonCode;
        var status = analysis.Status;
        var divergent = analysis.FirstDivergentSequence;
        if (status == LedgerStatus.Intact && reason is null)
        {
            // Only the record this process tried to store, whose answer was lost, may have appeared.
            var extra = analysis.Verified.Count - ledger.Count;
            if (extra != 0 && !(extra == 1 && analysis.Verified[^1].RecordHash == _pending?.RecordHash))
                (status, reason, divergent) = (LedgerStatus.Diverged, "changed_during_outage", ledger.Count + 1);
            else if (signers.Current is not { } signer) reason = "signing_key_unavailable";
            else if (signer.KeyId != _keyring!.Active.KeyId) reason = "signing_key_not_active";
        }

        var result = new VerificationResult(status, input.Scan.Lines.Count, divergent, reason,
            Describe(status, reason), analysis.CheckpointStatus, analysis.CheckpointSequence,
            Now(), watch.ElapsedMilliseconds);
        if (status != LedgerStatus.Intact || reason is not null)
        {
            Latch(result);
            return false;
        }
        ledger.Load(analysis.Verified);
        _pending = null;
        _result = result;
        _lost = false;
        return true;
    }

    private GuardianException Suspend()
    {
        _lost = true;
        return GuardianException.IssuingBlocked();
    }

    public async Task<VerificationResult> VerifyAsync(CancellationToken cancellation = default)
    {
        // While suspended, verifying is the attempt to resume.
        if (_lost && !_latched)
        {
            await TryResumeAsync(cancellation);
            return Current;
        }
        await _verifying.WaitAsync(cancellation);
        try
        {
            var watch = Stopwatch.StartNew();
            ChainInput input;
            await _gate.WaitAsync(cancellation);
            try { input = Snapshot(); }
            catch (StorageException) when (_started && ledger.CanReacquire)
            {
                _lost = true;
                return Current;
            }
            catch (Exception e) when (e is IOException or UnauthorizedAccessException)
            {
                return Latch(_result with
                {
                    Status = LedgerStatus.Unavailable, ReasonCode = "read_error",
                    Message = "Não foi possível ler o livro.", LastVerifiedAtUtc = Now(),
                });
            }
            finally { _gate.Release(); }

            var analysis = ChainVerifier.Analyze(input);

            await _gate.WaitAsync(cancellation);
            try { return Apply(input, analysis, watch); }
            finally { _gate.Release(); }
        }
        finally { _verifying.Release(); }
    }

    private ChainInput Snapshot()
    {
        Keyring? keyring = null;
        var unreadable = false;
        try { keyring = keyrings.Read(); }
        catch (InvalidDataException) { unreadable = true; }

        // The keyring cannot change while the service runs (rotation requires the data lock).
        if (_started && _keyring is not null && keyring is not null
            && (keyring.LedgerId != _keyring.LedgerId || !keyring.Keys.SequenceEqual(_keyring.Keys)))
            unreadable = true;

        return new ChainInput(keyring, unreadable, ledger.Scan(), checkpoints.Read(),
            _started ? ledger.Count : 0, _started ? ledger.HeadHash : Formats.ZeroHash,
            _started, identity.PinnedRootKeyId);
    }

    private VerificationResult Apply(ChainInput input, ChainAnalysis analysis, Stopwatch watch)
    {
        var first = !_started;
        if (first)
        {
            ledger.Load(analysis.Verified);
            if (analysis.RecoverableTail)
            {
                ledger.QuarantineTail();
                analysis = analysis with { Status = LedgerStatus.Intact, FirstDivergentSequence = null, ReasonCode = null };
            }
            if (analysis.ReasonCode != "keyring_invalid") _keyring = input.Keyring;
            _started = true;
        }

        var reason = analysis.ReasonCode;
        if (analysis.Status == LedgerStatus.Intact && reason is null)
        {
            if (signers.Current is not { } signer) reason = "signing_key_unavailable";
            else if (signer.KeyId != _keyring!.Active.KeyId) reason = "signing_key_not_active";
        }

        var result = new VerificationResult(analysis.Status, input.Scan.Lines.Count, analysis.FirstDivergentSequence,
            reason, Describe(analysis.Status, reason), analysis.CheckpointStatus, analysis.CheckpointSequence,
            Now(), watch.ElapsedMilliseconds);

        if (result.Status != LedgerStatus.Intact || reason is not null) return Latch(result);
        if (first) _blocked = false;
        // A failure latched earlier stays reported until restart.
        if (_latched) return _result = _result with { LastVerifiedAtUtc = result.LastVerifiedAtUtc };
        // Emissions may have happened while the snapshot was being checked.
        if (ledger.Count != result.Records)
            result = result with
            {
                Records = ledger.Count, CheckpointSequence = ledger.Count, CheckpointStatus = CheckpointStatus.Match,
            };
        return _result = result;
    }

    public async Task<SignedSeal> IssueAsync(SealContent content, CancellationToken cancellation = default)
    {
        await _gate.WaitAsync(cancellation);
        try
        {
            // Checked first: a caller retrying a lost response learns that the record exists.
            if (ledger.NonceUsed(content.Nonce)) throw GuardianException.NonceReused();
            if (_blocked || _lost) throw GuardianException.IssuingBlocked();

            var keyring = _keyring!;
            var signer = signers.Current;
            if (signer is null || signer.KeyId != keyring.Active.KeyId) throw Block("signing_key_not_active");

            try
            {
                if (!ledger.IsUnchanged()) throw Block("file_changed", LedgerStatus.Diverged);
                // Re-read the outside record before writing: it is never overwritten if it disagrees.
                EnsureCheckpointAgrees(keyring);
            }
            catch (StorageException) when (ledger.CanReacquire) { throw Suspend(); }
            catch (Exception e) when (e is IOException or UnauthorizedAccessException)
            {
                throw Block("read_error", LedgerStatus.Unavailable);
            }

            var now = clock.UtcNow;
            var sequence = ledger.Count + 1;
            var payload = new SealPayload(
                SealPayload.SchemaV2, keyring.LedgerId,
                $"VG-{now.UtcDateTime:yyyyMMdd}-{Convert.ToHexString(RandomNumberGenerator.GetBytes(16))}",
                identity.ServiceId, identity.Did, SealPayload.AlgorithmName, signer.KeyId,
                content.EnvelopeSha256, content.VcSha256, content.CertificateSha256,
                content.ClientDid, content.CredentialId, content.Origin, Formats.Timestamp(now),
                content.Nonce, sequence, ledger.HeadHash);
            var canonical = payload.Canonical();
            var seal = new SignedSeal(payload, Formats.Sha256Hex(canonical), Convert.ToBase64String(signer.Sign(canonical)));

            try { ledger.Append(seal); }
            catch (StorageException) when (ledger.CanReacquire)
            {
                // It may or may not have been stored: the next resume finds out.
                _pending = seal;
                throw Suspend();
            }
            catch (Exception e) when (e is IOException or UnauthorizedAccessException)
            {
                throw Block("ledger_write_failed", LedgerStatus.Unavailable);
            }

            _result = _result with { Records = sequence };
            try
            {
                checkpoints.Write(SignCheckpoint(signer, keyring.LedgerId, sequence, seal.RecordHash, now));
                _result = _result with { CheckpointSequence = sequence, CheckpointStatus = CheckpointStatus.Match };
            }
            catch (Exception e) when (e is IOException or UnauthorizedAccessException)
            {
                // The record is committed, so it is returned; the next emission is refused.
                _result = _result with { CheckpointStatus = CheckpointStatus.WriteFailed };
                Block("checkpoint_write_failed");
            }
            return seal;
        }
        finally { _gate.Release(); }
    }

    public static Checkpoint SignCheckpoint(
        IGuardianSigner signer, string ledgerId, long sequence, string recordHash, DateTimeOffset now)
    {
        var payload = new CheckpointPayload(
            CheckpointPayload.SchemaV1, ledgerId, sequence, recordHash, signer.KeyId, Formats.Timestamp(now));
        return new Checkpoint(payload, Convert.ToBase64String(signer.Sign(payload.Canonical())));
    }

    private void EnsureCheckpointAgrees(Keyring keyring)
    {
        var read = checkpoints.Read();
        if (read.State != CheckpointState.Present)
        {
            var missing = read.State == CheckpointState.Missing;
            _result = _result with { CheckpointStatus = missing ? CheckpointStatus.Missing : CheckpointStatus.Mismatch };
            throw Block(missing ? "checkpoint_missing" : "checkpoint_invalid");
        }
        var value = read.Value!.Payload;
        var known = value.Sequence == 0
            ? Formats.ZeroHash
            : value.Sequence <= ledger.Count ? ledger.Page(value.Sequence + 1, 1)[0].RecordHash : null;
        if (!read.Value.IsAuthentic(keyring) || known != value.RecordHash)
        {
            _result = _result with { CheckpointStatus = CheckpointStatus.Mismatch, CheckpointSequence = value.Sequence };
            throw Block("checkpoint_mismatch", LedgerStatus.Diverged);
        }
    }

    private GuardianException Block(string reason, string? status = null)
    {
        status ??= _result.Status;
        Latch(_result with
        {
            Status = status, ReasonCode = reason, Message = Describe(status, reason), LastVerifiedAtUtc = Now(),
        });
        return GuardianException.IssuingBlocked();
    }

    private VerificationResult Latch(VerificationResult failure)
    {
        _blocked = true;
        // Keep the first evidence; later runs only refresh the timestamp.
        if (_latched) return _result = _result with { LastVerifiedAtUtc = failure.LastVerifiedAtUtc };
        _latched = true;
        return _result = failure;
    }

    private string Now() => Formats.Timestamp(clock.UtcNow);

    private static string Describe(string status, string? reason) => (status, reason) switch
    {
        (LedgerStatus.NotInitialized, _) => "Livro não iniciado. Use o comando iniciar-livro.",
        (LedgerStatus.Diverged, _) => "Divergência no livro. A emissão está bloqueada.",
        (LedgerStatus.Unavailable, _) => "Livro indisponível. A emissão está bloqueada.",
        (_, null) => "Livro íntegro.",
        _ => "Livro lido sem divergência, mas a emissão está bloqueada.",
    };
}
