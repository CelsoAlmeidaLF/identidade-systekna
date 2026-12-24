using System.Text;
using System.Text.Json;
using Stk.Guardian.Application;
using Stk.Guardian.Domain;

namespace Stk.Guardian.Infrastructure;

public sealed class FileKeyringStore(string dataDir) : IKeyringStore
{
    public const string FileName = "keyring.json";
    private readonly string _path = Path.Combine(dataDir, FileName);

    public Keyring? Read()
    {
        if (!File.Exists(_path)) return null;
        try
        {
            var keyring = JsonSerializer.Deserialize<Keyring>(File.ReadAllBytes(_path), SafeFiles.Json);
            if (keyring?.Keys is not { Count: > 0 } || keyring.Keys.Any(k => k is null))
                throw new InvalidDataException("Chaveiro incompleto.");
            return keyring;
        }
        catch (JsonException) { throw new InvalidDataException("Chaveiro ilegível."); }
    }

    public void Write(Keyring keyring) =>
        SafeFiles.WriteAtomic(_path, JsonSerializer.SerializeToUtf8Bytes(
            new { keyring.LedgerId, keyring.CreatedAtUtc, keyring.Keys }, SafeFiles.Json));
}

/// <summary>The directory is never created here: a missing mount must not produce a fresh record.</summary>
public sealed class FileCheckpointStore(string? directory) : ICheckpointStore
{
    public const string FileName = "checkpoint.json";
    private readonly string? _path = string.IsNullOrWhiteSpace(directory) ? null : Path.Combine(directory, FileName);

    public CheckpointRead Read()
    {
        if (_path is null) return new(CheckpointState.NotConfigured);
        if (!File.Exists(_path)) return new(CheckpointState.Missing);
        if (new FileInfo(_path).Length > 8192) return new(CheckpointState.Invalid);
        return StrictJson.TryParse(File.ReadAllBytes(_path), out var root) && Checkpoint.Parse(root) is { } value
            ? new(CheckpointState.Present, value)
            : new(CheckpointState.Invalid);
    }

    public void Write(Checkpoint checkpoint)
    {
        if (_path is null) throw new IOException("Guardian:CheckpointDir não configurado.");
        SafeFiles.WriteAtomic(_path, JsonSerializer.SerializeToUtf8Bytes(checkpoint, SafeFiles.Json));
    }
}

public sealed class FileHistoryStore(string dataDir) : IHistoryStore
{
    private readonly string _path = Path.Combine(dataDir, "historico", "guardian-ledger-v1.jsonl");

    public HistoryV1 Read() =>
        File.Exists(_path) ? HistoryV1.FromLines(Lines(File.ReadAllBytes(_path))) : HistoryV1.Empty;

    /// <summary>Copies the v1 ledger byte for byte and marks the copy read-only. The source is not touched.</summary>
    public bool Import(string source)
    {
        if (!File.Exists(source) || File.Exists(_path)) return false;
        SafeFiles.EnsureDirectory(Path.GetDirectoryName(_path)!);
        SafeFiles.WriteAtomic(_path, File.ReadAllBytes(source));
        if (!OperatingSystem.IsWindows()) File.SetUnixFileMode(_path, UnixFileMode.UserRead);
        return true;
    }

    private static IEnumerable<ReadOnlyMemory<byte>> Lines(byte[] bytes)
    {
        var start = 0;
        while (start < bytes.Length)
        {
            var end = Array.IndexOf(bytes, (byte)'\n', start);
            if (end < 0) end = bytes.Length;
            var line = bytes.AsMemory(start, end - start);
            if (line.Length > 0 && line.Span[^1] == (byte)'\r') line = line[..^1];
            if (line.Length > 0) yield return line;
            start = end + 1;
        }
    }
}

public sealed class FileOperatorStore(string dataDir) : IOperatorStore
{
    private readonly string _path = Path.Combine(dataDir, "operators.json");
    private readonly object _sync = new();

    public IReadOnlyList<OperatorRecord> Read() => Load();

    public T Update<T>(Func<List<OperatorRecord>, T> change)
    {
        lock (_sync)
        {
            using var processLock = SafeFiles.Lock(_path + ".lock", TimeSpan.FromSeconds(5));
            var operators = Load();
            var before = operators.ToArray();
            var result = change(operators);
            if (!before.SequenceEqual(operators))
                SafeFiles.WriteAtomic(_path, JsonSerializer.SerializeToUtf8Bytes(operators, SafeFiles.Json));
            return result;
        }
    }

    private List<OperatorRecord> Load() => File.Exists(_path)
        ? JsonSerializer.Deserialize<List<OperatorRecord>>(File.ReadAllBytes(_path), SafeFiles.Json) ?? []
        : [];
}

public sealed class FileClientStore(string dataDir) : IClientStore
{
    private readonly string _path = Path.Combine(dataDir, "clients.json");

    public IReadOnlyList<ClientRecord> Read() => File.Exists(_path)
        ? JsonSerializer.Deserialize<List<ClientRecord>>(File.ReadAllBytes(_path), SafeFiles.Json) ?? []
        : [];

    public void Write(IReadOnlyList<ClientRecord> clients) =>
        SafeFiles.WriteAtomic(_path, JsonSerializer.SerializeToUtf8Bytes(clients, SafeFiles.Json));
}

public sealed class FileAuditLog(string dataDir) : IAuditLog
{
    private const int TailBytes = 256 * 1024;
    private readonly string _path = Path.Combine(dataDir, "audit.jsonl");
    private readonly object _sync = new();

    public void Append(AuditEntry entry)
    {
        var line = Encoding.UTF8.GetBytes(JsonSerializer.Serialize(entry, SafeFiles.Json) + "\n");
        lock (_sync)
        {
            using var processLock = SafeFiles.Lock(_path + ".lock", TimeSpan.FromSeconds(5));
            using var stream = new FileStream(_path, SafeFiles.Options(FileMode.OpenOrCreate, FileAccess.Write, FileShare.Read));
            stream.Seek(0, SeekOrigin.End);
            stream.Write(line);
            stream.Flush();
        }
    }

    public IReadOnlyList<AuditEntry> Latest(int limit)
    {
        if (!File.Exists(_path)) return [];
        using var stream = new FileStream(_path, FileMode.Open, FileAccess.Read, FileShare.ReadWrite);
        var size = (int)Math.Min(stream.Length, TailBytes);
        var buffer = new byte[size];
        stream.Seek(-size, SeekOrigin.End);
        stream.ReadExactly(buffer);
        var result = new List<AuditEntry>();
        var lines = Encoding.UTF8.GetString(buffer).Split('\n', StringSplitOptions.RemoveEmptyEntries);
        for (var i = lines.Length - 1; i >= 0 && result.Count < limit; i--)
        {
            try
            {
                if (JsonSerializer.Deserialize<AuditEntry>(lines[i], SafeFiles.Json) is { } entry) result.Add(entry);
            }
            catch (JsonException) { /* first line of the window may be cut */ }
        }
        return result;
    }
}
