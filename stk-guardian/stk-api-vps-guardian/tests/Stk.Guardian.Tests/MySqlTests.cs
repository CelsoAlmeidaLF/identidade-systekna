using System.Diagnostics;
using System.Net;
using MySqlConnector;
using Stk.Api.VpsGuardian;
using Stk.Guardian.Application;
using Stk.Guardian.Domain;

namespace Stk.Guardian.Tests;

/// <summary>Behaviour that only exists with MySQL: tampering in the database, permissions and the writer lock.</summary>
public class MySqlTests
{
    private const string Third = "WHERE seq = 3";

    private static async Task<int> Refused(TestGuardian g)
    {
        var admin = await Api.SignIn(g, await Api.CreateOperator(g));
        return (int)(await Api.Send(g, HttpMethod.Post, "/api/v2/admin/seals", Api.OperatorSeal(), admin: admin))
            .StatusCode;
    }

    [MySqlTheory]
    [InlineData("field", "record_hash", 3)]
    [InlineData("signature", "signature", 3)]
    [InlineData("hash", "record_hash", 3)]
    [InlineData("remove-middle", "sequence", 3)]
    [InlineData("swap", "sequence", 2)]
    [InlineData("cut-end", "truncated_below_checkpoint", 4)]
    [InlineData("delete-all-data", "keyring_missing", -1)]
    [InlineData("delete-ledger", "ledger_missing", 1)]
    [InlineData("delete-rows-only", "truncated_below_checkpoint", 1)]
    [InlineData("nonce-column", "format", 3)]
    [InlineData("protocol-column", "format", 3)]
    [InlineData("seq-column", "format", 5)]
    [InlineData("payload-not-canonical", "format", 3)]
    [InlineData("keyring-row", "keyring_invalid", -1)]
    public async Task Ct08_sql_change_is_detected_and_emission_stops(string change, string reason, int sequence)
    {
        await using var g = await TestGuardian.RunningAsync();
        await g.IssueAsync(5);
        await g.StopAsync();
        var db = g.Database!;
        switch (change)
        {
            case "field":
                db.Sql("UPDATE guardian_ledger SET payload = "
                       + "INSERT(payload, LOCATE('\"envelope_sha256\":\"', payload) + 19, 64, REPEAT('b', 64)) " + Third);
                break;
            case "signature":
                var other = db.Query("SELECT signature_b64 FROM guardian_ledger WHERE seq = 1")[0];
                db.Sql("UPDATE guardian_ledger SET signature_b64 = @s " + Third, ("@s", other));
                break;
            case "hash": db.Sql("UPDATE guardian_ledger SET record_hash = REPEAT('c', 64) " + Third); break;
            case "remove-middle": db.Sql("DELETE FROM guardian_ledger " + Third); break;
            case "swap":
                db.Sql("UPDATE guardian_ledger SET seq = -1 WHERE seq = 2");
                db.Sql("UPDATE guardian_ledger SET seq = 2 " + Third);
                db.Sql("UPDATE guardian_ledger SET seq = 3 WHERE seq = -1");
                break;
            case "cut-end": db.Sql("DELETE FROM guardian_ledger WHERE seq > 3"); break;
            case "delete-all-data": g.DeleteLedger(); g.DeleteKeyring(); break;
            case "delete-ledger": g.DeleteLedger(); break;
            case "delete-rows-only": db.Sql("DELETE FROM guardian_ledger"); break;
            case "nonce-column": db.Sql("UPDATE guardian_ledger SET nonce = 'outro-nonce-escondido' " + Third); break;
            case "protocol-column": db.Sql("UPDATE guardian_ledger SET protocol_id = 'outro' " + Third); break;
            case "seq-column": db.Sql("UPDATE guardian_ledger SET seq = 50 WHERE seq = 5"); break;
            case "payload-not-canonical":
                db.Sql("UPDATE guardian_ledger SET payload = CONCAT('{ ', SUBSTRING(payload, 2)) " + Third);
                break;
            case "keyring-row": db.Sql("UPDATE guardian_keyring SET position = 7"); break;
        }
        var damaged = g.LedgerContent();
        var checkpoint = File.ReadAllBytes(g.CheckpointFile);

        Assert.Equal(2, (await g.Command("verificar-livro")).Code);
        await g.StartAsync();
        Assert.Equal(LedgerStatus.Diverged, g.Ledger.Current.Status);
        Assert.Equal(reason, g.Ledger.Current.ReasonCode);
        Assert.Equal(sequence < 0 ? null : sequence, g.Ledger.Current.FirstDivergentSequence);
        Assert.Equal(503, await Refused(g));
        Assert.Equal(damaged, g.LedgerContent());
        Assert.Equal(checkpoint, File.ReadAllBytes(g.CheckpointFile));
    }

    [MySqlFact]
    public async Task Service_user_cannot_change_the_schema_or_rewrite_the_ledger()
    {
        await using var g = await TestGuardian.RunningAsync();
        await g.IssueAsync(2);
        await Api.CreateOperator(g);
        var db = g.Database!;
        using var app = new MySqlConnection(new MySqlConnectionStringBuilder
        {
            Server = "127.0.0.1", Port = TestMySql.Port, Database = db.Name, UserID = db.App,
            Password = db.AppPassword, Pooling = false,
        }.ConnectionString);
        app.Open();
        var forbidden = new List<string>
        {
            "CREATE TABLE intruder (id INT)", "DROP TABLE guardian_ledger", "TRUNCATE TABLE guardian_ledger",
            "ALTER TABLE guardian_ledger DROP INDEX uq_guardian_ledger_nonce", "DROP DATABASE `" + db.Name + "`",
            "CREATE TRIGGER t BEFORE INSERT ON guardian_ledger FOR EACH ROW SET NEW.seq = 1",
            "DELETE FROM guardian_operator", "DELETE FROM guardian_client", "SELECT * FROM mysql.user",
        };
        foreach (var table in new[] { "ledger", "ledger_origin", "keyring", "audit" })
        {
            var column = table switch { "ledger" => "record_hash", "ledger_origin" => "created_at_utc",
                "keyring" => "key_id", _ => "actor" };
            forbidden.Add($"UPDATE guardian_{table} SET {column} = {column}");
            forbidden.Add($"DELETE FROM guardian_{table}");
        }
        foreach (var sql in forbidden)
        {
            var error = Assert.Throws<MySqlException>(() => TestMySql.Execute(app, sql));
            Assert.True(error.Number is 1044 or 1142 or 1143 or 1227 or 1419, $"{sql}: {error.Number} {error.Message}");
        }
        Assert.Equal(2, g.Lines().Length);
        var grants = string.Join('\n', TestMySql.Query(app, "SHOW GRANTS"));
        Assert.DoesNotContain("ALL PRIVILEGES", grants);
        Assert.DoesNotContain("DELETE", grants);
    }

    [MySqlFact]
    public async Task Only_one_instance_holds_the_ledger()
    {
        await using var g = new TestGuardian();
        g.Config["Guardian:MySql:LockWaitSeconds"] = "1";
        await g.InitAsync();
        await g.StartAsync();

        foreach (var command in new[] { "verificar-livro", "trocar-chave", "iniciar-livro" })
        {
            var error = await Assert.ThrowsAsync<ConfigurationException>(() => g.Command(command));
            Assert.Contains("em uso", error.Message);
        }
        var second = GuardianApp.Create([], configuration: c =>
                Microsoft.Extensions.Configuration.MemoryConfigurationBuilderExtensions
                    .AddInMemoryCollection(c, g.Config),
            overrides: s => Microsoft.Extensions.DependencyInjection.ServiceCollectionServiceExtensions
                .AddSingleton<ISecretSource>(s, g.Secrets));
        await Assert.ThrowsAsync<ConfigurationException>(() => GuardianApp.StartVerificationAsync(second));
        await second.DisposeAsync();

        await g.IssueAsync(1);
        await g.StopAsync();
        Assert.Equal(0, (await g.Command("verificar-livro")).Code);
    }

    [MySqlFact]
    public async Task Losing_the_writer_session_stops_emission_and_readiness()
    {
        await using var g = await TestGuardian.RunningAsync();
        await g.IssueAsync(2);
        await (await g.Http.GetAsync("/health/ready")).Json();
        var db = g.Database!;
        var writer = db.Query($"SELECT id FROM information_schema.processlist WHERE db = '{db.Name}' AND time >= 0 "
                              + "AND id = (SELECT IS_USED_LOCK(CONCAT('stkg:', LEFT(SHA2('" + db.Name + "', 256), 32))))");
        db.Sql("KILL " + Assert.Single(writer));

        await (await g.Http.GetAsync("/health/ready")).Json(HttpStatusCode.ServiceUnavailable);
        await Assert.ThrowsAsync<GuardianException>(() => g.Ledger.IssueAsync(TestGuardian.Content()));
        Assert.Equal(2, g.Lines().Length);
        Assert.False(g.Ledger.IssuingEnabled);

        await g.RestartAsync();
        Assert.True(g.Ledger.IssuingEnabled, g.Ledger.Current.ReasonCode);
        Assert.Equal(3, (await g.IssueAsync(1))[0].Payload.LedgerSequence);
    }

    [MySqlFact]
    public async Task Migration_can_run_again_and_missing_password_is_explained()
    {
        await using var g = new TestGuardian();
        Assert.Equal(0, (await g.Command("migrar")).Code);
        g.Secrets.Remove("STK_GUARDIAN_DB_PASSWORD");
        var error = await Assert.ThrowsAsync<ConfigurationException>(() => g.Command("verificar-livro"));
        Assert.Contains("STK_GUARDIAN_DB_PASSWORD", error.Message);
    }

    [MySqlFact]
    public async Task Underscore_in_the_database_name_is_not_a_wildcard_in_the_grants()
    {
        await using var g = new TestGuardian();
        var db = g.Database!;
        var neighbour = db.Name.Replace('_', 'x');
        using var admin = TestMySql.Admin();
        TestMySql.Execute(admin, $"CREATE DATABASE `{neighbour}`");
        try
        {
            TestMySql.Execute(admin, $"CREATE TABLE `{neighbour}`.other (id INT)");
            foreach (var (user, password) in new[] { (db.Migration, db.MigrationPassword), (db.Backup, db.BackupPassword) })
            {
                using var connection = new MySqlConnection(new MySqlConnectionStringBuilder
                {
                    Server = "127.0.0.1", Port = TestMySql.Port, UserID = user, Password = password, Pooling = false,
                }.ConnectionString);
                connection.Open();
                var error = Assert.Throws<MySqlException>(
                    () => TestMySql.Query(connection, $"SELECT id FROM `{neighbour}`.other"));
                Assert.True(error.Number is 1044 or 1142, $"{error.Number} {error.Message}");
                TestMySql.Query(connection, $"SELECT version FROM `{db.Name}`.guardian_schema");
            }
        }
        finally { TestMySql.Execute(admin, $"DROP DATABASE `{neighbour}`"); }
    }

    /// <summary>A restore creates the database before (or after) the users: the script must accept it.</summary>
    [MySqlFact]
    public void Users_script_works_when_the_database_already_exists()
    {
        using var db = new TestDatabase();
        using var admin = TestMySql.Admin();
        TestMySql.Execute(admin, $"CREATE DATABASE `{db.Name}` CHARACTER SET utf8mb4 COLLATE utf8mb4_bin");
        TestMySql.Script(admin, db.Fill(TestMySql.Template("01-banco-e-usuarios.sql")));
        TestMySql.Script(admin, db.Fill(TestMySql.Template("01-banco-e-usuarios.sql")));
    }

    /// <summary>Exported files are the exact bytes and pass the independent verifier; imported back, identical.</summary>
    [MySqlFact]
    public async Task Export_is_read_by_the_independent_verifier_and_import_keeps_every_byte()
    {
        // The source is a file storage, as the current installation.
        await using var source = new TestGuardian(mysql: false);
        await source.InitAsync();
        await source.StartAsync();
        await source.IssueAsync(5);
        await source.StopAsync();
        source.Secrets["STK_GUARDIAN_NEW_KEY_PASSWORD"] = "outra-senha-descartavel";
        source.Config["Guardian:NewKeyPath"] = source.NewKey("key2.pem", "outra-senha-descartavel");
        Assert.Equal(0, (await source.Command("trocar-chave")).Code);
        source.Config["Guardian:KeyPath"] = source.Config["Guardian:NewKeyPath"];
        source.Secrets["STK_GUARDIAN_KEY_PASSWORD"] = "outra-senha-descartavel";
        await source.StartAsync();
        await source.IssueAsync(3);
        await source.StopAsync();
        var original = File.ReadAllBytes(source.LedgerFile);

        await using var target = new TestGuardian(mysql: true);
        target.Config["Guardian:CheckpointDir"] = source.Outside;
        target.Config["Guardian:KeyPath"] = source.Config["Guardian:KeyPath"];
        target.Secrets["STK_GUARDIAN_KEY_PASSWORD"] = source.Secrets["STK_GUARDIAN_KEY_PASSWORD"];
        var (code, output) = await target.Command("importar-livro", source.Data);
        Assert.True(code == 0, output);
        Assert.Equal(original, target.LedgerContent());
        await Assert.ThrowsAsync<GuardianException>(() => target.Command("importar-livro", source.Data));

        await target.StartAsync();
        Assert.True(target.Ledger.IssuingEnabled, target.Ledger.Current.ReasonCode);
        Assert.Equal(9, (await target.IssueAsync(1))[0].Payload.LedgerSequence);
        await target.StopAsync();

        var folder = Path.Combine(target.Root, "exportado");
        Assert.Equal(0, (await target.Command("exportar-livro", folder)).Code);
        var exported = File.ReadAllBytes(Path.Combine(folder, "ledger-v2.jsonl"));
        Assert.Equal(original, exported[..original.Length]);
        await Assert.ThrowsAsync<ConfigurationException>(() => target.Command("exportar-livro", folder));
        Verifier(0, folder, source.CheckpointFile);

        // Damage in the database goes to the export as it is, and the verifier reports it.
        target.Database!.Sql("DELETE FROM guardian_ledger WHERE seq = 4");
        var damaged = Path.Combine(target.Root, "exportado-adulterado");
        Assert.Equal(0, (await target.Command("exportar-livro", damaged)).Code);
        Assert.Equal(8, File.ReadAllLines(Path.Combine(damaged, "ledger-v2.jsonl")).Length);
        Verifier(1, damaged, source.CheckpointFile);
    }

    [MySqlTheory]
    [InlineData("tampered")]
    [InlineData("reformatted")]
    [InlineData("truncated")]
    [InlineData("unfinished")]
    [InlineData("no-checkpoint")]
    public async Task Import_refuses_a_source_it_cannot_take_byte_for_byte(string problem)
    {
        await using var source = new TestGuardian(mysql: false);
        await source.InitAsync();
        await source.StartAsync();
        await source.IssueAsync(3);
        await source.StopAsync();
        var lines = source.Lines().ToList();
        switch (problem)
        {
            case "tampered": lines[1] = lines[1].Replace("\"operator\"", "\"client\""); break;
            case "reformatted": lines[1] = lines[1].Replace("{\"payload\":", "{ \"payload\":"); break;
            case "truncated": lines.RemoveAt(2); break;
        }
        source.WriteLines(lines);
        if (problem == "unfinished") File.AppendAllText(source.LedgerFile, "{\"payload\"");

        await using var target = new TestGuardian();
        target.Config["Guardian:CheckpointDir"] = problem == "no-checkpoint" ? target.Outside : source.Outside;
        await Assert.ThrowsAsync<GuardianException>(() => target.Command("importar-livro", source.Data));
        Assert.False(target.LedgerExists);
        Assert.False(target.KeyringExists);
    }

    /// <summary>Runs the Python verifier; without its environment the test fails instead of passing unchecked.</summary>
    private static void Verifier(int expected, string folder, string checkpoint)
    {
        var python = Environment.GetEnvironmentVariable("STK_GUARDIAN_VERIFIER_PYTHON");
        Assert.False(string.IsNullOrEmpty(python),
            "Defina STK_GUARDIAN_VERIFIER_PYTHON com o python do ambiente do stk-guardian-verificador.");
        var directory = new DirectoryInfo(AppContext.BaseDirectory);
        while (!Directory.Exists(Path.Combine(directory!.FullName, "stk-guardian-verificador")))
            directory = directory.Parent;
        var start = new ProcessStartInfo(python!)
        {
            WorkingDirectory = Path.Combine(directory.FullName, "stk-guardian-verificador"),
            RedirectStandardOutput = true, RedirectStandardError = true,
        };
        foreach (var argument in new[] { "-B", "-m", "stk_guardian_verificador", "livro", folder, "--chaveiro",
                     Path.Combine(folder, "keyring.json"), "--checkpoint", checkpoint })
            start.ArgumentList.Add(argument);
        using var process = Process.Start(start)!;
        var text = process.StandardOutput.ReadToEnd() + process.StandardError.ReadToEnd();
        process.WaitForExit();
        Assert.True(expected == process.ExitCode, $"verificador {process.ExitCode}: {text}");
    }
}
