using Stk.Guardian.Domain;

namespace Stk.Guardian.Application;

/// <summary>Offline administration (service stopped): create the ledger and rotate the signing key.</summary>
public sealed class LedgerAdmin(
    IGuardianLedger ledger, IKeyringStore keyrings, ICheckpointStore checkpoints, IClock clock,
    GuardianIdentity identity)
{
    /// <summary>Refuses to run if anything of a previous ledger still exists.</summary>
    public Keyring Initialize(IGuardianSigner signer, Action createEmptyLedger)
    {
        var checkpoint = checkpoints.Read().State;
        if (checkpoint == CheckpointState.NotConfigured)
            throw GuardianException.Invalid("Configure Guardian:CheckpointDir (fora do servidor) antes.");
        bool keyringExists;
        try { keyringExists = keyrings.Read() is not null; }
        catch (InvalidDataException) { keyringExists = true; }
        if (keyringExists || ledger.Scan().Exists || checkpoint != CheckpointState.Missing)
            throw GuardianException.Invalid("Já existe livro ou último registro assinado. Nada foi alterado.");

        var now = clock.UtcNow;
        var keyring = new Keyring(Guid.NewGuid().ToString("D"), Formats.Timestamp(now),
            [new KeyEntry(signer.KeyId, signer.PublicKeyPem, 1, null, null)]);
        // Checkpoint first proves the outside location is writable before anything is created.
        checkpoints.Write(LedgerService.SignCheckpoint(signer, keyring.LedgerId, 0, Formats.ZeroHash, now));
        createEmptyLedger();
        keyrings.Write(keyring);
        return keyring;
    }

    public ChainAnalysis Verify()
    {
        Keyring? keyring = null;
        var unreadable = false;
        try { keyring = keyrings.Read(); }
        catch (InvalidDataException) { unreadable = true; }
        return ChainVerifier.Analyze(new ChainInput(keyring, unreadable, ledger.Scan(), checkpoints.Read(),
            0, Formats.ZeroHash, false, identity.PinnedRootKeyId));
    }

    /// <summary>The current key authorizes the new one from the next sequence on.</summary>
    public Keyring Rotate(IGuardianSigner current, IGuardianSigner next)
    {
        var analysis = Verify();
        if (analysis.Status != LedgerStatus.Intact || analysis.ReasonCode is not null)
            throw GuardianException.Invalid($"Livro não está íntegro ({analysis.ReasonCode}). Troca recusada.");
        var keyring = keyrings.Read()!;
        if (current.KeyId != keyring.Active.KeyId)
            throw GuardianException.Invalid("A chave atual não é a chave ativa do chaveiro.");
        if (keyring.IndexOf(next.KeyId) >= 0)
            throw GuardianException.Invalid("A chave nova já está no chaveiro.");

        var validFrom = analysis.Verified.Count + 1L;
        var authorization = current.Sign(
            Keyring.AuthorizationMessage(keyring.LedgerId, next.KeyId, current.KeyId, validFrom));
        var updated = keyring with
        {
            Keys = [.. keyring.Keys, new KeyEntry(next.KeyId, next.PublicKeyPem, validFrom, current.KeyId,
                Convert.ToBase64String(authorization))],
        };
        keyrings.Write(updated);
        return updated;
    }

    /// <summary>
    /// Takes a version 2 ledger from files into an empty storage without changing a byte. The source must be
    /// intact and agree with the last signed record.
    /// </summary>
    public int Import(
        IGuardianLedger source, IKeyringStore sourceKeys, Action<Keyring, IReadOnlyList<SignedSeal>> persist)
    {
        bool targetKeys;
        try { targetKeys = keyrings.Read() is not null; }
        catch (InvalidDataException) { targetKeys = true; }
        if (targetKeys || ledger.Scan().Exists)
            throw GuardianException.Invalid("O destino já tem livro. Nada foi alterado.");

        Keyring? keyring = null;
        try { keyring = sourceKeys.Read(); }
        catch (InvalidDataException) { }
        var scan = source.Scan();
        var analysis = ChainVerifier.Analyze(new ChainInput(keyring, keyring is null, scan, checkpoints.Read(),
            0, Formats.ZeroHash, false, identity.PinnedRootKeyId));
        if (analysis.Status != LedgerStatus.Intact || analysis.ReasonCode is not null)
            throw GuardianException.Invalid(
                $"Livro de origem recusado ({analysis.ReasonCode}). Confira também Guardian:CheckpointDir.");
        for (var i = 0; i < analysis.Verified.Count; i++)
            if (!scan.Lines[i].Span.SequenceEqual(analysis.Verified[i].ToLine()))
                throw GuardianException.Invalid(
                    $"Linha {i + 1} não está na forma gravada pelo serviço; importar mudaria bytes.");

        persist(keyring!, analysis.Verified);
        return analysis.Verified.Count;
    }
}
