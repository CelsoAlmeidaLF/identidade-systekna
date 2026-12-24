using Stk.Guardian.Domain;

namespace Stk.Guardian.Infrastructure;

/// <summary>In-memory index of the verified records, shared by the file and the MySQL ledgers.</summary>
internal sealed class LedgerIndex
{
    private readonly ReaderWriterLockSlim _sync = new();
    private List<SignedSeal> _records = [];
    private Dictionary<string, SignedSeal> _byProtocol = [];
    private Dictionary<string, SignedSeal> _byHash = [];
    private HashSet<string> _nonces = [];

    public void Load(IReadOnlyList<SignedSeal> verified)
    {
        _sync.EnterWriteLock();
        try
        {
            _records = [.. verified];
            _byProtocol = verified.ToDictionary(s => s.Payload.ProtocolId, StringComparer.Ordinal);
            _byHash = verified.ToDictionary(s => s.RecordHash, StringComparer.Ordinal);
            _nonces = verified.Select(s => s.Payload.Nonce).ToHashSet(StringComparer.Ordinal);
        }
        finally { _sync.ExitWriteLock(); }
    }

    public void Add(SignedSeal seal)
    {
        _sync.EnterWriteLock();
        try
        {
            _records.Add(seal);
            _byProtocol.Add(seal.Payload.ProtocolId, seal);
            _byHash.Add(seal.RecordHash, seal);
            _nonces.Add(seal.Payload.Nonce);
        }
        finally { _sync.ExitWriteLock(); }
    }

    public long Count => Read(() => _records.Count);
    public SignedSeal? Head => Read(() => _records.Count == 0 ? null : _records[^1]);
    public string HeadHash => Head?.RecordHash ?? Formats.ZeroHash;
    public SignedSeal? FindByProtocol(string protocolId) => Read(() => _byProtocol.GetValueOrDefault(protocolId));
    public SignedSeal? FindByRecordHash(string recordHash) => Read(() => _byHash.GetValueOrDefault(recordHash));
    public bool NonceUsed(string nonce) => Read(() => _nonces.Contains(nonce));

    /// <summary>Newest first, strictly below <paramref name="before"/>.</summary>
    public IReadOnlyList<SignedSeal> Page(long? before, int limit) => Read(() =>
    {
        // Index i holds sequence i + 1, because only a verified prefix is ever loaded.
        var end = (int)Math.Clamp((before ?? long.MaxValue) - 1, 0, _records.Count);
        var start = Math.Max(0, end - limit);
        var page = _records.GetRange(start, end - start);
        page.Reverse();
        return page;
    });

    private T Read<T>(Func<T> query)
    {
        _sync.EnterReadLock();
        try { return query(); }
        finally { _sync.ExitReadLock(); }
    }
}
