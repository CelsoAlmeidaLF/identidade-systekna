using MySqlConnector;
using Stk.Guardian.Application;
using Stk.Guardian.Domain;
using static Stk.Guardian.Infrastructure.MySql.MySqlDatabase;

namespace Stk.Guardian.Infrastructure.MySql;

/// <summary>Append-only: keys are added, never changed or removed.</summary>
public sealed class MySqlKeyringStore(MySqlDatabase database) : IKeyringStore
{
    private sealed record Row(int Position, string LedgerId, string CreatedAtUtc, KeyEntry Key);

    private static List<Row> Rows(MySqlConnection connection, MySqlTransaction? transaction = null)
    {
        var rows = new List<Row>();
        using var command = Command(connection,
            "SELECT position, ledger_id, created_at_utc, key_id, public_key_pem, valid_from_sequence, authorized_by, "
            + "authorization_b64 FROM guardian_keyring ORDER BY position");
        command.Transaction = transaction;
        using var r = command.ExecuteReader();
        while (r.Read())
            rows.Add(new Row(r.GetInt32(0), r.GetString(1), r.GetString(2), new KeyEntry(r.GetString(3), r.GetString(4),
                r.GetInt64(5), r.IsDBNull(6) ? null : r.GetString(6), r.IsDBNull(7) ? null : r.GetString(7))));
        return rows;
    }

    public Keyring? Read()
    {
        var rows = database.Run(c => Rows(c));
        if (rows.Count == 0) return null;
        var first = rows[0];
        if (rows.Where((row, i) => row.Position != i + 1 || row.LedgerId != first.LedgerId
                                   || row.CreatedAtUtc != first.CreatedAtUtc).Any())
            throw new InvalidDataException("Chaveiro incompleto.");
        return new Keyring(first.LedgerId, first.CreatedAtUtc, [.. rows.Select(row => row.Key)]);
    }

    public void Write(Keyring keyring) => database.Run(connection =>
    {
        using var transaction = connection.BeginTransaction();
        var rows = Rows(connection, transaction);
        if (rows.Count > keyring.Keys.Count || rows.Where((row, i) => row.Key != keyring.Keys[i]
                || row.LedgerId != keyring.LedgerId).Any())
            throw new StorageException("O chaveiro no banco difere do esperado. Nada foi alterado.");
        for (var i = rows.Count; i < keyring.Keys.Count; i++) Insert(connection, transaction, keyring, i);
        transaction.Commit();
        return 0;
    });

    internal static void Insert(MySqlConnection connection, MySqlTransaction transaction, Keyring keyring, int index)
    {
        var key = keyring.Keys[index];
        using var command = Command(connection,
            "INSERT INTO guardian_keyring (position, ledger_id, created_at_utc, key_id, public_key_pem, "
            + "valid_from_sequence, authorized_by, authorization_b64) "
            + "VALUES (@position, @ledger, @created, @id, @pem, @from, @by, @authorization)",
            ("@position", index + 1), ("@ledger", keyring.LedgerId), ("@created", keyring.CreatedAtUtc),
            ("@id", key.KeyId), ("@pem", key.PublicKeyPem), ("@from", key.ValidFromSequence),
            ("@by", key.AuthorizedBy), ("@authorization", key.AuthorizationB64));
        command.Transaction = transaction;
        command.ExecuteNonQuery();
    }
}

public sealed class MySqlOperatorStore(MySqlDatabase database) : IOperatorStore
{
    private static List<OperatorRecord> Load(MySqlConnection connection, MySqlTransaction? transaction = null)
    {
        var records = new List<OperatorRecord>();
        using var command = Command(connection, "SELECT username, password_hash, totp_secret_protected, "
            + "last_totp_step, active, recovery_protected FROM guardian_operator ORDER BY username");
        command.Transaction = transaction;
        using var r = command.ExecuteReader();
        while (r.Read())
            records.Add(new OperatorRecord(r.GetString(0), r.GetString(1), r.GetString(2), r.GetInt64(3), r.GetBoolean(4),
                r.GetString(5)));
        return records;
    }

    public IReadOnlyList<OperatorRecord> Read() => database.Run(c => Load(c));

    public T Update<T>(Func<List<OperatorRecord>, T> change) => database.Run(connection =>
    {
        // Serializes read-modify-write between the service and the offline commands.
        var name = database.LockName + ":op";
        if (Convert.ToInt32(Scalar(connection, "SELECT COALESCE(GET_LOCK(@name, 5), 0)", ("@name", name))) != 1)
            throw new StorageException("Cadastro de operadores ocupado.");
        try
        {
            using var transaction = connection.BeginTransaction();
            var operators = Load(connection, transaction);
            var before = operators.ToDictionary(o => o.Username);
            var result = change(operators);
            foreach (var record in operators)
            {
                if (before.TryGetValue(record.Username, out var old) && old == record) continue;
                using var command = Command(connection,
                    "INSERT INTO guardian_operator (username, password_hash, totp_secret_protected, last_totp_step, "
                    + "active, recovery_protected) VALUES (@u, @p, @t, @s, @a, @r) AS new "
                    + "ON DUPLICATE KEY UPDATE password_hash = new.password_hash, "
                    + "totp_secret_protected = new.totp_secret_protected, last_totp_step = new.last_totp_step, "
                    + "active = new.active, recovery_protected = new.recovery_protected",
                    ("@u", record.Username), ("@p", record.PasswordHash), ("@t", record.TotpSecretProtected),
                    ("@s", record.LastTotpStep), ("@a", record.Active), ("@r", record.RecoveryProtected));
                command.Transaction = transaction;
                command.ExecuteNonQuery();
            }
            transaction.Commit();
            return result;
        }
        finally { Execute(connection, "DO RELEASE_LOCK(@name)", ("@name", name)); }
    });
}

/// <summary>Credentials are never deleted; only the rows that changed are written.</summary>
public sealed class MySqlClientStore(MySqlDatabase database) : IClientStore
{
    private readonly object _sync = new();
    private Dictionary<string, ClientRecord> _known = [];

    public IReadOnlyList<ClientRecord> Read()
    {
        lock (_sync)
        {
            var records = database.Run(connection =>
            {
                var list = new List<ClientRecord>();
                using var command = Command(connection, "SELECT credential_id, name, client_did, secret_sha256, status, "
                    + "created_at_utc, revoked_at_utc, last_used_at_utc FROM guardian_client ORDER BY ordinal");
                using var r = command.ExecuteReader();
                while (r.Read())
                    list.Add(new ClientRecord(r.GetString(0), r.GetString(1), r.GetString(2), r.GetString(3),
                        r.GetString(4), r.GetString(5), r.IsDBNull(6) ? null : r.GetString(6),
                        r.IsDBNull(7) ? null : r.GetString(7)));
                return list;
            });
            _known = records.ToDictionary(c => c.CredentialId);
            return records;
        }
    }

    public void Write(IReadOnlyList<ClientRecord> clients)
    {
        lock (_sync)
        {
            var changed = clients.Where(c => !_known.TryGetValue(c.CredentialId, out var old) || old != c).ToList();
            database.Run(connection =>
            {
                using var transaction = connection.BeginTransaction();
                foreach (var c in changed)
                {
                    // An update must not go through INSERT: it would consume ordinals on every "last used".
                    using var command = Command(connection, _known.ContainsKey(c.CredentialId)
                            ? "UPDATE guardian_client SET status = @status, revoked_at_utc = @revoked, "
                              + "last_used_at_utc = @used WHERE credential_id = @id"
                            : "INSERT INTO guardian_client (credential_id, name, client_did, secret_sha256, status, "
                              + "created_at_utc, revoked_at_utc, last_used_at_utc) "
                              + "VALUES (@id, @name, @did, @secret, @status, @created, @revoked, @used)",
                        ("@id", c.CredentialId), ("@name", c.Name), ("@did", c.ClientDid), ("@secret", c.SecretSha256),
                        ("@status", c.Status), ("@created", c.CreatedAtUtc), ("@revoked", c.RevokedAtUtc),
                        ("@used", c.LastUsedAtUtc));
                    command.Transaction = transaction;
                    command.ExecuteNonQuery();
                }
                transaction.Commit();
                return 0;
            });
            foreach (var c in changed) _known[c.CredentialId] = c;
        }
    }
}

public sealed class MySqlAuditLog(MySqlDatabase database) : IAuditLog
{
    public void Append(AuditEntry entry) => database.Run(connection => Execute(connection,
        "INSERT INTO guardian_audit (at_utc, actor, action, target, result, remote_ip) "
        + "VALUES (@at, @actor, @action, @target, @result, @ip)",
        ("@at", entry.AtUtc), ("@actor", entry.Actor), ("@action", entry.Action), ("@target", entry.Target),
        ("@result", entry.Result), ("@ip", entry.RemoteIp)));

    public IReadOnlyList<AuditEntry> Latest(int limit) => database.Run(connection =>
    {
        var entries = new List<AuditEntry>();
        using var command = Command(connection,
            "SELECT at_utc, actor, action, target, result, remote_ip FROM guardian_audit ORDER BY id DESC LIMIT @limit",
            ("@limit", limit));
        using var r = command.ExecuteReader();
        while (r.Read())
            entries.Add(new AuditEntry(r.GetString(0), r.GetString(1), r.GetString(2),
                r.IsDBNull(3) ? null : r.GetString(3), r.GetString(4), r.IsDBNull(5) ? null : r.GetString(5)));
        return entries;
    });
}

public sealed class MySqlStorage : IGuardianStorage
{
    private readonly MySqlGuardianLedger _ledger;
    private readonly IClock _clock;

    public MySqlStorage(MySqlOptions options, ISecretSource secrets, IClock clock)
    {
        Database = new MySqlDatabase(options, secrets);
        _clock = clock;
        _ledger = new MySqlGuardianLedger(Database);
        Keyrings = new MySqlKeyringStore(Database);
        Operators = new MySqlOperatorStore(Database);
        Clients = new MySqlClientStore(Database);
        Audit = new MySqlAuditLog(Database);
    }

    public MySqlDatabase Database { get; }
    public IGuardianLedger Ledger => _ledger;
    public IKeyringStore Keyrings { get; }
    public IOperatorStore Operators { get; }
    public IClientStore Clients { get; }
    public IAuditLog Audit { get; }

    public IDisposable LockExclusive() => _ledger.Lock();
    public void CreateEmptyLedger() => _ledger.CreateEmpty(Formats.Timestamp(_clock.UtcNow));
    public byte[]? ReadLedgerBytes() => _ledger.ReadBytes();
    public void Import(Keyring keyring, IReadOnlyList<SignedSeal> seals) =>
        _ledger.Import(keyring, seals, Formats.Timestamp(_clock.UtcNow));
}
