using Stk.Guardian.Application;
using Stk.Guardian.Domain;

namespace Stk.Guardian.Infrastructure;

/// <summary>Append-only JSONL file with an in-memory index; the file is only re-read on verification.</summary>
public sealed class FileGuardianLedger(string dataDir) : IGuardianLedger
{
    // The lock is an open file held by this process: it cannot be lost while the service runs.
    public bool HasWriteAccess() => true;
    public bool CanReacquire => false;
    public void Reacquire() => throw new NotSupportedException("Reinicie o serviço.");

    public const string FileName = "ledger-v2.jsonl";
    private readonly string _path = Path.Combine(dataDir, FileName);
    private readonly LedgerIndex _records = new();
    // Expected state of the file, used to notice outside changes before appending.
    private long _length;
    private DateTime _writtenAt;
    private long _scannedLength;
    private long _tailLength;

    public void CreateEmpty()
    {
        using var stream = new FileStream(_path, SafeFiles.Options(FileMode.CreateNew, FileAccess.Write, FileShare.None));
        stream.Flush(flushToDisk: true);
    }

    public LedgerScan Scan()
    {
        if (!File.Exists(_path)) return LedgerScan.Absent;
        var bytes = File.ReadAllBytes(_path);
        var lines = new List<ReadOnlyMemory<byte>>();
        var start = 0;
        while (start < bytes.Length)
        {
            var end = Array.IndexOf(bytes, (byte)'\n', start);
            if (end < 0) break;
            lines.Add(bytes.AsMemory(start, end - start));
            start = end + 1;
        }
        _scannedLength = bytes.Length;
        _tailLength = bytes.Length - start;
        return new LedgerScan(true, lines, bytes.AsMemory(start));
    }

    public void Load(IReadOnlyList<SignedSeal> verified)
    {
        _records.Load(verified);
        _length = _scannedLength;
        _writtenAt = File.Exists(_path) ? File.GetLastWriteTimeUtc(_path) : default;
    }

    public bool IsUnchanged()
    {
        var info = new FileInfo(_path);
        if (!info.Exists || info.Length != _length || info.LastWriteTimeUtc != _writtenAt) return false;
        if (_records.Head is not { } head) return true;
        // The last line as found on disk must still describe the head kept in memory.
        using var stream = new FileStream(_path, FileMode.Open, FileAccess.Read, FileShare.ReadWrite);
        var size = (int)Math.Min(stream.Length, 8192);
        var buffer = new byte[size];
        stream.Seek(-size, SeekOrigin.End);
        stream.ReadExactly(buffer);
        var start = buffer.AsSpan(0, size - 1).LastIndexOf((byte)'\n') + 1;
        return buffer[^1] == (byte)'\n'
            && StrictJson.TryParse(buffer.AsMemory(start, size - 1 - start), out var root)
            && SignedSeal.Parse(root) == head;
    }

    public void Append(SignedSeal seal)
    {
        byte[] line = [.. seal.ToLine(), (byte)'\n'];
        using (var stream = new FileStream(_path, SafeFiles.Options(FileMode.Open, FileAccess.Write, FileShare.Read)))
        {
            stream.Seek(_length, SeekOrigin.Begin);
            try
            {
                stream.Write(line);
                stream.Flush(flushToDisk: true);
            }
            catch (IOException)
            {
                // Do not leave half a record behind (for example on a full disk).
                try { stream.SetLength(_length); } catch (IOException) { }
                throw;
            }
        }

        _length += line.Length;
        _writtenAt = File.GetLastWriteTimeUtc(_path);
        _records.Add(seal);
    }

    public void QuarantineTail()
    {
        if (_tailLength <= 0) return;
        var keep = _scannedLength - _tailLength;
        using (var stream = new FileStream(_path, SafeFiles.Options(FileMode.Open, FileAccess.ReadWrite, FileShare.Read)))
        {
            var tail = new byte[_tailLength];
            stream.Seek(keep, SeekOrigin.Begin);
            stream.ReadExactly(tail);
            var name = $"ledger-v2.quarentena-{DateTime.UtcNow:yyyyMMddTHHmmssfff}.bin";
            // The copy is durable before the ledger is shortened.
            SafeFiles.WriteAtomic(Path.Combine(dataDir, name), tail);
            stream.SetLength(keep);
            stream.Flush(flushToDisk: true);
        }
        _length = _scannedLength = keep;
        _tailLength = 0;
        _writtenAt = File.GetLastWriteTimeUtc(_path);
    }

    public long Count => _records.Count;
    public string HeadHash => _records.HeadHash;
    public SignedSeal? FindByProtocol(string protocolId) => _records.FindByProtocol(protocolId);
    public SignedSeal? FindByRecordHash(string recordHash) => _records.FindByRecordHash(recordHash);
    public bool NonceUsed(string nonce) => _records.NonceUsed(nonce);
    public IReadOnlyList<SignedSeal> Page(long? before, int limit) => _records.Page(before, limit);
}
