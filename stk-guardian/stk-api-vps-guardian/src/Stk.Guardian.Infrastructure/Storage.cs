using Stk.Guardian.Application;

namespace Stk.Guardian.Infrastructure;

/// <summary>Where the ledger, keyring, operators, credentials and access log live (file or MySQL).</summary>
public interface IGuardianStorage
{
    IGuardianLedger Ledger { get; }
    IKeyringStore Keyrings { get; }
    IOperatorStore Operators { get; }
    IClientStore Clients { get; }
    IAuditLog Audit { get; }

    /// <summary>Exclusive right to write the ledger (server or offline command), held until disposed.</summary>
    IDisposable LockExclusive();
    void CreateEmptyLedger();
    /// <summary>The ledger exactly as persisted, for export; null when it does not exist.</summary>
    byte[]? ReadLedgerBytes();
}

public sealed class FileStorage(string dataDir) : IGuardianStorage
{
    private readonly FileGuardianLedger _ledger = new(dataDir);

    public IGuardianLedger Ledger => _ledger;
    public IKeyringStore Keyrings { get; } = new FileKeyringStore(dataDir);
    public IOperatorStore Operators { get; } = new FileOperatorStore(dataDir);
    public IClientStore Clients { get; } = new FileClientStore(dataDir);
    public IAuditLog Audit { get; } = new FileAuditLog(dataDir);

    public void CreateEmptyLedger() => _ledger.CreateEmpty();

    public byte[]? ReadLedgerBytes()
    {
        var path = Path.Combine(dataDir, FileGuardianLedger.FileName);
        return File.Exists(path) ? File.ReadAllBytes(path) : null;
    }

    public IDisposable LockExclusive()
    {
        SafeFiles.EnsureDirectory(dataDir);
        try
        {
            return new FileStream(Path.Combine(dataDir, ".lock"),
                SafeFiles.Options(FileMode.OpenOrCreate, FileAccess.ReadWrite, FileShare.None));
        }
        catch (IOException e)
        {
            throw new StorageException("A pasta de dados está em uso. Pare o serviço antes.", e);
        }
    }
}
