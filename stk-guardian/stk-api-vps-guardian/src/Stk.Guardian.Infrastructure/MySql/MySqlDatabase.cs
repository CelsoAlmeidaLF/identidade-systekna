using System.Data.Common;
using System.Security.Cryptography;
using System.Text;
using MySqlConnector;
using Stk.Guardian.Application;
using Stk.Guardian.Domain;

namespace Stk.Guardian.Infrastructure.MySql;

public sealed class MySqlOptions
{
    public string Server { get; set; } = "127.0.0.1";
    public uint Port { get; set; } = 3306;
    public string Database { get; set; } = "stk_guardian";
    public string User { get; set; } = "guardian_app";
    public string MigrationUser { get; set; } = "guardian_mig";
    /// <summary>None, Preferred, Required, VerifyCA or VerifyFull.</summary>
    public string SslMode { get; set; } = "Preferred";
    public string SslCa { get; set; } = "";
    public int LockWaitSeconds { get; set; } = 5;
}

/// <summary>Connections and error translation. Passwords come only from the secret source.</summary>
public sealed class MySqlDatabase(MySqlOptions options, ISecretSource secrets)
{
    public const string PasswordVariable = "STK_GUARDIAN_DB_PASSWORD";
    public const string MigrationPasswordVariable = "STK_GUARDIAN_DB_MIGRATION_PASSWORD";
    public const int SchemaVersion = 2;

    public MySqlOptions Options => options;

    /// <summary>Server-wide name of the writer lock of this database (at most 64 characters).</summary>
    public string LockName { get; } =
        "stkg:" + Convert.ToHexStringLower(SHA256.HashData(Encoding.UTF8.GetBytes(options.Database)))[..32];

    public MySqlConnection Open(bool migration = false, bool pooled = true)
    {
        var variable = migration ? MigrationPasswordVariable : PasswordVariable;
        var password = secrets.Get(variable);
        if (string.IsNullOrEmpty(password))
            throw new InvalidOperationException($"Defina {variable} (ou {variable}_FILE).");
        if (!Enum.TryParse<MySqlSslMode>(options.SslMode, ignoreCase: true, out var ssl))
            throw new InvalidOperationException("Guardian:MySql:SslMode inválido.");
        var builder = new MySqlConnectionStringBuilder
        {
            Server = options.Server, Port = options.Port, Database = options.Database,
            UserID = migration ? options.MigrationUser : options.User, Password = password,
            SslMode = ssl, SslCa = options.SslCa, Pooling = pooled, MaximumPoolSize = 20,
            ConnectionTimeout = 5, DefaultCommandTimeout = 120, CharacterSet = "utf8mb4",
        };
        var connection = new MySqlConnection(builder.ConnectionString);
        try
        {
            connection.Open();
            // A truncated value would silently change what was signed.
            Execute(connection, "SET SESSION sql_mode = 'STRICT_ALL_TABLES,NO_ENGINE_SUBSTITUTION'");
            return connection;
        }
        catch (Exception e)
        {
            connection.Dispose();
            throw new StorageException("Não foi possível conectar ao MySQL.", e);
        }
    }

    public T Run<T>(Func<MySqlConnection, T> work, bool migration = false)
    {
        using var connection = Open(migration);
        return Guard(() => work(connection));
    }

    /// <summary>Database errors become I/O errors, which the application treats as "fail closed".</summary>
    public static T Guard<T>(Func<T> work)
    {
        try { return work(); }
        catch (Exception e) when (e is DbException or InvalidOperationException or TimeoutException)
        {
            throw new StorageException("Falha no banco de dados.", e);
        }
    }

    public static MySqlCommand Command(
        MySqlConnection connection, string sql, params (string Name, object? Value)[] parameters)
    {
        var command = new MySqlCommand(sql, connection);
        foreach (var (name, value) in parameters) command.Parameters.AddWithValue(name, value ?? DBNull.Value);
        return command;
    }

    public static int Execute(MySqlConnection connection, string sql, params (string Name, object? Value)[] parameters)
    {
        using var command = Command(connection, sql, parameters);
        return command.ExecuteNonQuery();
    }

    public static object? Scalar(MySqlConnection connection, string sql, params (string Name, object? Value)[] parameters)
    {
        using var command = Command(connection, sql, parameters);
        var value = command.ExecuteScalar();
        return value is DBNull ? null : value;
    }

    /// <summary>Creates the tables with the migration user. Safe to run again.</summary>
    public void Migrate(IClock clock)
    {
        using var stream = typeof(MySqlDatabase).Assembly.GetManifestResourceStream("Stk.Guardian.MySql.schema.sql")!;
        using var reader = new StreamReader(stream);
        // Comment lines go first: a statement separator inside one must not split the script.
        var script = string.Join('\n', reader.ReadToEnd().Split('\n').Where(l => !l.StartsWith("--")));
        Run(connection =>
        {
            foreach (var statement in script.Split(';', StringSplitOptions.RemoveEmptyEntries | StringSplitOptions.TrimEntries))
                Execute(connection, statement);
            var current = Convert.ToInt32(Scalar(connection, "SELECT COALESCE(MAX(version), 0) FROM guardian_schema"));
            if (current > SchemaVersion)
                throw new StorageException($"O banco está no esquema {current}, mais novo que este serviço.");
            // Schema 2: verifier of the recovery words. The column is checked, not the version, so that an
            // interrupted migration can simply run again.
            if (Convert.ToInt32(Scalar(connection, "SELECT COUNT(*) FROM information_schema.columns "
                    + "WHERE table_schema = DATABASE() AND table_name = 'guardian_operator' "
                    + "AND column_name = 'recovery_protected'")) == 0)
                Execute(connection, "ALTER TABLE guardian_operator "
                    + "ADD COLUMN recovery_protected VARCHAR(255) NOT NULL DEFAULT ''");
            if (current < SchemaVersion)
                Execute(connection, "INSERT INTO guardian_schema (version, applied_at_utc) VALUES (@v, @at)",
                    ("@v", SchemaVersion), ("@at", Formats.Timestamp(clock.UtcNow)));
            return 0;
        }, migration: true);
    }
}
