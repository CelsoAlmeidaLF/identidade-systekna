using Stk.Guardian.Domain;

namespace Stk.Guardian.Application;

public interface IClock { DateTimeOffset UtcNow { get; } }

/// <summary>Secrets come only from here (environment variables in production), never from arguments or files.</summary>
public interface ISecretSource { string? Get(string name); }

public interface IGuardianLedger
{
    /// <summary>Reads everything that is persisted, without trusting it.</summary>
    LedgerScan Scan();
    /// <summary>Replaces the in-memory index with the verified records of the last scan.</summary>
    void Load(IReadOnlyList<SignedSeal> verified);
    /// <summary>Cheap check that nobody else changed the storage since the last load or append.</summary>
    bool IsUnchanged();
    /// <summary>Durably appends one record and indexes it.</summary>
    void Append(SignedSeal seal);
    /// <summary>False when the storage cannot be reached or the exclusive right to write was lost.</summary>
    bool HasWriteAccess();
    /// <summary>Whether a lost right to write can be taken again without restarting the service.</summary>
    bool CanReacquire { get; }
    /// <summary>Takes the exclusive right again; throws <see cref="IOException"/> while it is not possible.</summary>
    void Reacquire();
    /// <summary>Moves an unfinished final line aside.</summary>
    void QuarantineTail();

    long Count { get; }
    string HeadHash { get; }
    SignedSeal? FindByProtocol(string protocolId);
    SignedSeal? FindByRecordHash(string recordHash);
    bool NonceUsed(string nonce);
    /// <summary>Newest first, strictly below <paramref name="before"/>.</summary>
    IReadOnlyList<SignedSeal> Page(long? before, int limit);
}

public interface IKeyringStore
{
    /// <summary>Null when absent; throws <see cref="InvalidDataException"/> when unreadable.</summary>
    Keyring? Read();
    void Write(Keyring keyring);
}

public interface ICheckpointStore
{
    CheckpointRead Read();
    void Write(Checkpoint checkpoint);
}

public interface IGuardianSigner
{
    string KeyId { get; }
    string PublicKeyPem { get; }
    byte[] Sign(byte[] data);
}

/// <summary>Null when the private key cannot be loaded.</summary>
public interface ISignerProvider { IGuardianSigner? Current { get; } }

public interface IHistoryStore { HistoryV1 Read(); }

public interface IEd25519Verifier { bool Verify(byte[] publicKey, byte[] data, byte[] signature); }

public sealed record AuditEntry(string AtUtc, string Actor, string Action, string? Target, string Result, string? RemoteIp);

public interface IAuditLog
{
    void Append(AuditEntry entry);
    IReadOnlyList<AuditEntry> Latest(int limit);
}

/// <summary>Empty TOTP secret: MFA not registered. Empty recovery verifier: no recovery words.</summary>
public sealed record OperatorRecord(
    string Username, string PasswordHash, string TotpSecretProtected, long LastTotpStep, bool Active,
    string RecoveryProtected = "");

public interface IOperatorStore
{
    IReadOnlyList<OperatorRecord> Read();
    /// <summary>Read-modify-write under a lock shared between processes.</summary>
    T Update<T>(Func<List<OperatorRecord>, T> change);
}

public sealed record ClientRecord(
    string CredentialId, string Name, string ClientDid, string SecretSha256, string Status,
    string CreatedAtUtc, string? RevokedAtUtc, string? LastUsedAtUtc);

public interface IClientStore
{
    IReadOnlyList<ClientRecord> Read();
    void Write(IReadOnlyList<ClientRecord> clients);
}

public interface IPasswordHasher
{
    string Hash(string password);
    /// <summary>With a null hash, spends the same time and returns false.</summary>
    bool Verify(string password, string? hash);
}

public interface ISecretProtector
{
    string Protect(byte[] secret, string context);
    byte[]? Unprotect(string protectedValue, string context);
}
