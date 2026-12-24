using System.Text;
using MySqlConnector;
using Stk.Guardian.Application;
using Stk.Guardian.Domain;
using static Stk.Guardian.Infrastructure.MySql.MySqlDatabase;

namespace Stk.Guardian.Infrastructure.MySql;

/// <summary>
/// One row per record with the exact canonical payload, hash and signature. All writes go through the
/// session that holds the database lock: if the session is lost, the lock is lost and nothing else is written.
/// </summary>
public sealed class MySqlGuardianLedger(MySqlDatabase database) : IGuardianLedger
{
    private const string Columns = "seq, payload, record_hash, signature_b64, nonce, protocol_id";
    private const string InsertSql =
        "INSERT INTO guardian_ledger (seq, payload, record_hash, signature_b64, nonce, protocol_id) "
        + "VALUES (@seq, @payload, @hash, @signature, @nonce, @protocol)";

    // Never a valid record: marks a row that the verification must report as "format".
    private static readonly byte[] Corrupt = "row-does-not-match-its-columns"u8.ToArray();

    private readonly LedgerIndex _records = new();
    private MySqlConnection? _writer;
    private long _writerId;
    private string _instanceLock = "";
    private volatile bool _released;

    private sealed record Row(long Seq, byte[] Payload, byte[] Hash, byte[] Signature, byte[] Nonce, byte[] Protocol)
    {
        public byte[] Line() =>
        [
            .. "{\"payload\":"u8, .. Payload, .. ",\"record_hash\":\""u8, .. Hash,
            .. "\",\"signature_b64\":\""u8, .. Signature, .. "\"}"u8,
        ];
    }

    private static Row ReadRow(MySqlDataReader r) => new(r.GetInt64(0), (byte[])r.GetValue(1), (byte[])r.GetValue(2),
        (byte[])r.GetValue(3), (byte[])r.GetValue(4), (byte[])r.GetValue(5));

    // ---- Writer lock ----

    public IDisposable Lock()
    {
        var connection = database.Open(pooled: false);
        try
        {
            return Guard<IDisposable>(() =>
            {
                Execute(connection, "SET SESSION wait_timeout = 31536000");
                if (Convert.ToInt32(Scalar(connection, "SELECT @@innodb_flush_log_at_trx_commit")) != 1)
                    throw new StorageException(
                        "O MySQL precisa de innodb_flush_log_at_trx_commit = 1 para não perder selos em uma queda.");
                var schema = Convert.ToInt32(
                    Scalar(connection, "SELECT COALESCE(MAX(version), 0) FROM guardian_schema"));
                if (schema != SchemaVersion)
                    throw new StorageException(
                        $"Esquema do banco é o {schema} e este serviço exige o {SchemaVersion}. "
                        + (schema < SchemaVersion ? "Rode o comando migrar." : "Use a versão mais nova do serviço."));
                if (Convert.ToInt32(Scalar(connection, "SELECT COALESCE(GET_LOCK(@name, @wait), 0)",
                        ("@name", database.LockName), ("@wait", database.Options.LockWaitSeconds))) != 1)
                    throw new StorageException("O livro está em uso por outra instância. Pare o serviço antes.");
                // Connection ids start again after a server restart: a name nobody else knows proves
                // that the owner of the lock is this session and not a later one with the same id.
                _instanceLock = "stkg-i:" + Guid.NewGuid().ToString("N");
                if (Convert.ToInt32(Scalar(connection, "SELECT COALESCE(GET_LOCK(@name, 0), 0)",
                        ("@name", _instanceLock))) != 1)
                    throw new StorageException("Não foi possível marcar a sessão de escrita.");
                _writerId = Convert.ToInt64(Scalar(connection, "SELECT CONNECTION_ID()"));
                _writer = connection;
                return new Release(this);
            });
        }
        catch
        {
            connection.Dispose();
            throw;
        }
    }

    private sealed class Release(MySqlGuardianLedger ledger) : IDisposable
    {
        // The connection is not pooled: closing it releases the lock.
        public void Dispose()
        {
            ledger._released = true;
            Interlocked.Exchange(ref ledger._writer, null)?.Dispose();
        }
    }

    /// <summary>Whether the writer session still holds the lock (asked from another connection).</summary>
    public bool HasWriteAccess()
    {
        if (_writer is null) return false;
        try
        {
            return database.Run(c => new[] { database.LockName, _instanceLock }.All(name =>
                Scalar(c, "SELECT IS_USED_LOCK(@name)", ("@name", name)) is { } owner
                && Convert.ToInt64(owner) == _writerId));
        }
        catch (StorageException) { return false; }
    }

    public bool CanReacquire => true;

    public void Reacquire()
    {
        if (_released) throw new StorageException("O serviço está encerrando.");
        Interlocked.Exchange(ref _writer, null)?.Dispose();
        Lock();
    }

    private MySqlConnection Writer =>
        _writer ?? throw new StorageException("Sem a trava de escrita do livro.");

    public void CreateEmpty(string createdAtUtc)
    {
        var writer = Writer;
        Guard(() => Execute(writer, "INSERT INTO guardian_ledger_origin (id, created_at_utc) VALUES (1, @at)",
            ("@at", createdAtUtc)));
    }

    // ---- Reading ----

    public LedgerScan Scan()
    {
        // A server that lost the lock must notice it in the periodic verification.
        if (_writer is not null && !HasWriteAccess()) throw new StorageException("A trava de escrita do livro foi perdida.");
        var (rows, created) = ReadAll();
        if (!created && rows.Count == 0) return LedgerScan.Absent;

        var lines = new ReadOnlyMemory<byte>[rows.Count];
        Parallel.For(0, rows.Count, i => lines[i] = Checked(rows[i], i + 1));
        return new LedgerScan(true, lines, default);
    }

    private static byte[] Checked(Row row, long position)
    {
        var line = row.Line();
        if (!StrictJson.TryParse(line, out var root) || SignedSeal.Parse(root) is not { } seal) return line;
        // The stored payload must be the signed bytes themselves, not merely equivalent JSON.
        if (!line.AsSpan().SequenceEqual(seal.ToLine())) return Corrupt;
        // Out of order rows are reported by the chain verification ("sequence"); here only hidden columns.
        if (seal.Payload.LedgerSequence != position) return line;
        return row.Seq == position
            && row.Nonce.AsSpan().SequenceEqual(Encoding.ASCII.GetBytes(seal.Payload.Nonce))
            && row.Protocol.AsSpan().SequenceEqual(Encoding.ASCII.GetBytes(seal.Payload.ProtocolId))
                ? line : Corrupt;
    }

    private (List<Row> Rows, bool Created) ReadAll() => database.Run(connection =>
    {
        var rows = new List<Row>();
        using (var command = Command(connection, $"SELECT {Columns} FROM guardian_ledger ORDER BY seq"))
        using (var reader = command.ExecuteReader())
            while (reader.Read()) rows.Add(ReadRow(reader));
        var created = Convert.ToInt32(Scalar(connection, "SELECT COUNT(*) FROM guardian_ledger_origin")) > 0;
        return (rows, created);
    });

    public byte[]? ReadBytes()
    {
        var (rows, created) = ReadAll();
        if (!created && rows.Count == 0) return null;
        using var content = new MemoryStream();
        foreach (var row in rows)
        {
            content.Write(row.Line());
            content.WriteByte((byte)'\n');
        }
        return content.ToArray();
    }

    public void Load(IReadOnlyList<SignedSeal> verified) => _records.Load(verified);

    /// <summary>
    /// Cheap check before appending: same number of rows and same last row. A change in the middle that keeps
    /// both is found by the verification (start, periodic, on demand).
    /// </summary>
    public bool IsUnchanged()
    {
        var writer = Writer;
        return Guard(() =>
        {
            if (Convert.ToInt32(Scalar(writer, "SELECT COUNT(*) FROM guardian_ledger_origin")) != 1) return false;
            if (Convert.ToInt64(Scalar(writer, "SELECT COUNT(*) FROM guardian_ledger")) != _records.Count) return false;
            if (_records.Head is not { } head) return true;
            using var command = Command(writer, $"SELECT {Columns} FROM guardian_ledger ORDER BY seq DESC LIMIT 1");
            using var reader = command.ExecuteReader();
            if (!reader.Read()) return false;
            var row = ReadRow(reader);
            return row.Seq == _records.Count && row.Line().AsSpan().SequenceEqual(head.ToLine());
        });
    }

    // ---- Writing ----

    public void Append(SignedSeal seal)
    {
        var writer = Writer;
        // A single statement is a transaction: the record is durable when this returns, or does not exist.
        Guard(() => Insert(writer, null, seal));
        _records.Add(seal);
    }

    private static int Insert(MySqlConnection connection, MySqlTransaction? transaction, SignedSeal seal)
    {
        using var command = Command(connection, InsertSql,
            ("@seq", seal.Payload.LedgerSequence), ("@payload", seal.Payload.Canonical()),
            ("@hash", Encoding.ASCII.GetBytes(seal.RecordHash)),
            ("@signature", Encoding.ASCII.GetBytes(seal.SignatureB64)),
            ("@nonce", Encoding.ASCII.GetBytes(seal.Payload.Nonce)),
            ("@protocol", Encoding.ASCII.GetBytes(seal.Payload.ProtocolId)));
        command.Transaction = transaction;
        return command.ExecuteNonQuery();
    }

    /// <summary>Writes a whole verified ledger and its keyring into an empty database, all or nothing.</summary>
    public void Import(Keyring keyring, IReadOnlyList<SignedSeal> seals, string createdAtUtc)
    {
        var writer = Writer;
        Guard(() =>
        {
            using var transaction = writer.BeginTransaction();
            using (var origin = Command(writer, "INSERT INTO guardian_ledger_origin (id, created_at_utc) VALUES (1, @at)",
                       ("@at", createdAtUtc)))
            {
                origin.Transaction = transaction;
                origin.ExecuteNonQuery();
            }
            foreach (var seal in seals) Insert(writer, transaction, seal);
            for (var i = 0; i < keyring.Keys.Count; i++) MySqlKeyringStore.Insert(writer, transaction, keyring, i);
            transaction.Commit();
            return 0;
        });
    }

    public void QuarantineTail()
    {
        // Transactions leave no unfinished record.
    }

    public long Count => _records.Count;
    public string HeadHash => _records.HeadHash;
    public SignedSeal? FindByProtocol(string protocolId) => _records.FindByProtocol(protocolId);
    public SignedSeal? FindByRecordHash(string recordHash) => _records.FindByRecordHash(recordHash);
    public bool NonceUsed(string nonce) => _records.NonceUsed(nonce);
    public IReadOnlyList<SignedSeal> Page(long? before, int limit) => _records.Page(before, limit);
}
