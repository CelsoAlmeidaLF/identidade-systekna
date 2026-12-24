using System.Security.Cryptography;
using System.Text;
using System.Text.Json;
using MySqlConnector;
using Stk.Guardian.Infrastructure;
using Stk.Guardian.Infrastructure.MySql;

namespace Stk.Guardian.Tests;

/// <summary>
/// With STK_GUARDIAN_TEST_MYSQL_PORT (and STK_GUARDIAN_TEST_MYSQL_PASSWORD of "test_admin") the whole suite runs
/// against a real MySQL on the loopback; see testes-integrados/mysql-local.sh.
/// </summary>
public static class TestMySql
{
    public static readonly uint Port =
        uint.TryParse(Environment.GetEnvironmentVariable("STK_GUARDIAN_TEST_MYSQL_PORT"), out var port) ? port : 0;
    public static bool Enabled => Port != 0;

    public static MySqlConnection Admin(string? database = null)
    {
        var connection = new MySqlConnection(new MySqlConnectionStringBuilder
        {
            Server = "127.0.0.1", Port = Port, UserID = "test_admin", Database = database ?? "", Pooling = false,
            Password = Environment.GetEnvironmentVariable("STK_GUARDIAN_TEST_MYSQL_PASSWORD"),
        }.ConnectionString);
        connection.Open();
        return connection;
    }

    /// <summary>The SQL templates delivered for the server, so that the tests exercise the real grants.</summary>
    public static string Template(string file)
    {
        var directory = new DirectoryInfo(AppContext.BaseDirectory);
        while (directory is not null && !Directory.Exists(Path.Combine(directory.FullName, "implantacao")))
            directory = directory.Parent;
        return File.ReadAllText(Path.Combine(directory!.FullName, "implantacao", "mysql", file));
    }

    public static void Execute(MySqlConnection connection, string sql, params (string Name, object? Value)[] values)
    {
        using var command = MySqlDatabase.Command(connection, sql, values);
        command.ExecuteNonQuery();
    }

    public static void Script(MySqlConnection connection, string script)
    {
        var text = string.Join('\n', script.Split('\n').Where(l => !l.StartsWith("--")));
        foreach (var statement in text.Split(';', StringSplitOptions.RemoveEmptyEntries | StringSplitOptions.TrimEntries))
            Execute(connection, statement);
    }

    public static List<string> Query(MySqlConnection connection, string sql)
    {
        using var command = new MySqlCommand(sql, connection);
        using var reader = command.ExecuteReader();
        var rows = new List<string>();
        while (reader.Read())
            rows.Add(string.Join('|', Enumerable.Range(0, reader.FieldCount).Select(i =>
                reader.IsDBNull(i) ? "" : reader.GetValue(i) is byte[] b ? Encoding.UTF8.GetString(b)
                    : Convert.ToString(reader.GetValue(i), System.Globalization.CultureInfo.InvariantCulture))));
        return rows;
    }
}

/// <summary>A disposable database with the three users, created and removed by one test.</summary>
public sealed class TestDatabase : IDisposable
{
    public string Name { get; } = "g_" + Convert.ToHexStringLower(RandomNumberGenerator.GetBytes(8));
    public string App => Name + "_a";
    public string Migration => Name + "_m";
    public string Backup => Name + "_c";
    public string AppPassword { get; } = Secret();
    public string MigrationPassword { get; } = Secret();
    public string BackupPassword { get; } = Secret();

    private static string Secret() => Convert.ToHexString(RandomNumberGenerator.GetBytes(16));

    public string Fill(string script) => script.Replace("__BANCO_GRANT__", Name.Replace("_", "\\_")).Replace("__BANCO__", Name).Replace("__ORIGEM_COPIA__", "127.0.0.1")
        .Replace("__ORIGEM__", "127.0.0.1").Replace("__APP__", App).Replace("__MIG__", Migration)
        .Replace("__COPIA__", Backup).Replace("__SENHA_APP__", AppPassword)
        .Replace("__SENHA_MIG__", MigrationPassword).Replace("__SENHA_COPIA__", BackupPassword);

    public void Create(MapSecrets secrets, Dictionary<string, string?> config)
    {
        secrets[MySqlDatabase.PasswordVariable] = AppPassword;
        secrets[MySqlDatabase.MigrationPasswordVariable] = MigrationPassword;
        config["Guardian:Storage"] = "mysql";
        config["Guardian:MySql:Port"] = TestMySql.Port.ToString();
        config["Guardian:MySql:Database"] = Name;
        config["Guardian:MySql:User"] = App;
        config["Guardian:MySql:MigrationUser"] = Migration;
        using var admin = TestMySql.Admin();
        TestMySql.Script(admin, Fill(TestMySql.Template("01-banco-e-usuarios.sql")));
        new MySqlDatabase(new MySqlOptions
        {
            Port = TestMySql.Port, Database = Name, User = App, MigrationUser = Migration,
        }, secrets).Migrate(new SystemClock());
        TestMySql.Script(admin, Fill(TestMySql.Template("02-permissoes.sql")));
    }

    public MySqlConnection Admin() => TestMySql.Admin(Name);

    public void Sql(string sql, params (string Name, object? Value)[] values)
    {
        using var admin = Admin();
        TestMySql.Execute(admin, sql, values);
    }

    public List<string> Query(string sql)
    {
        using var admin = Admin();
        return TestMySql.Query(admin, sql);
    }

    public void InsertRow(long seq, JsonElement record, string? nonce = null, string? protocol = null)
    {
        var payload = record.GetProperty("payload");
        static byte[] Bytes(string value) => Encoding.UTF8.GetBytes(value);
        Sql("INSERT INTO guardian_ledger (seq, payload, record_hash, signature_b64, nonce, protocol_id) "
            + "VALUES (@seq, @payload, @hash, @signature, @nonce, @protocol)",
            ("@seq", seq), ("@payload", Bytes(payload.GetRawText())),
            ("@hash", Bytes(record.GetProperty("record_hash").GetString()!)),
            ("@signature", Bytes(record.GetProperty("signature_b64").GetString()!)),
            ("@nonce", Bytes(nonce ?? payload.GetProperty("nonce").GetString()!)),
            ("@protocol", Bytes(protocol ?? payload.GetProperty("protocol_id").GetString()!)));
    }

    public void Dispose()
    {
        using var admin = TestMySql.Admin();
        foreach (var user in new[] { App, Migration, Backup })
            TestMySql.Execute(admin, $"DROP USER IF EXISTS '{user}'@'127.0.0.1'");
        TestMySql.Execute(admin, $"DROP DATABASE IF EXISTS `{Name}`");
        MySqlConnection.ClearAllPools();
    }
}

/// <summary>Only for behaviour that exists in the file storage (unfinished lines).</summary>
public sealed class FileOnlyFactAttribute : FactAttribute
{
    public FileOnlyFactAttribute()
    {
        if (TestMySql.Enabled) Skip = "Só no modo arquivo: no MySQL não existe linha incompleta.";
    }
}

public sealed class MySqlTheoryAttribute : TheoryAttribute
{
    public MySqlTheoryAttribute()
    {
        if (!TestMySql.Enabled) Skip = "Exige STK_GUARDIAN_TEST_MYSQL_PORT.";
    }
}

/// <summary>Restarts the test server: only when its folder is given, and filtered to run alone.</summary>
public sealed class MySqlServerFactAttribute : FactAttribute
{
    public MySqlServerFactAttribute()
    {
        if (!TestMySql.Enabled || string.IsNullOrEmpty(Environment.GetEnvironmentVariable("STK_GUARDIAN_TEST_MYSQL_DIR")))
            Skip = "Exige STK_GUARDIAN_TEST_MYSQL_DIR e deve rodar sozinho.";
    }
}

public sealed class MySqlFactAttribute : FactAttribute
{
    public MySqlFactAttribute()
    {
        if (!TestMySql.Enabled) Skip = "Exige STK_GUARDIAN_TEST_MYSQL_PORT.";
    }
}
