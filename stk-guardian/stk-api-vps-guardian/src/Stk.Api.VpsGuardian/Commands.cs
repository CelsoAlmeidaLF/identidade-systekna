using System.Text;
using System.Text.Json;
using Stk.Guardian.Application;
using Stk.Guardian.Domain;
using Stk.Guardian.Infrastructure;
using Stk.Guardian.Infrastructure.MySql;

namespace Stk.Api.VpsGuardian;

/// <summary>Administrative commands. Secrets come from the environment or standard input, never from arguments.</summary>
public static class Commands
{
    private const string Usage =
        "Comandos: iniciar-livro | criar-operador <usuário> | redefinir-acesso <usuário> | desativar-operador <usuário>\n"
        + "          trocar-chave | verificar-livro\n"
        + "          migrar | exportar-livro <pasta> | importar-livro <pasta> | saude [url]";

    public static async Task<int> RunAsync(string[] args)
    {
        // The container health check needs neither configuration nor secrets.
        if (args is ["saude"] or ["saude", _]) return await HealthAsync(args.Length > 1 ? args[1] : DefaultHealthUrl);
        try
        {
            var builder = WebApplication.CreateBuilder();
            var settings = Settings.Load(builder.Configuration, builder.Environment.ContentRootPath);
            return await RunAsync(args, settings, new EnvironmentSecrets(), ReadPassword, Console.Out);
        }
        catch (Exception e) when (e is ConfigurationException or GuardianException or InvalidOperationException
                                      or IOException or UnauthorizedAccessException)
        {
            Console.Error.WriteLine(e.Message);
            return 1;
        }
    }

    public static Task<int> RunAsync(
        string[] args, Settings settings, ISecretSource secrets, Func<string> readPassword, TextWriter output)
    {
        var clock = new SystemClock();
        var storage = settings.CreateStorage(secrets, clock);
        var audit = storage.Audit;
        var admin = new LedgerAdmin(storage.Ledger, storage.Keyrings,
            new FileCheckpointStore(settings.CheckpointDir), clock,
            new GuardianIdentity(settings.ServiceId, settings.Did, settings.RootKeyId));
        OperatorService Operators() => new(storage.Operators, new Pbkdf2PasswordHasher(),
            new AesGcmSecretProtector(secrets), clock);
        void Audit(string action, string? target) => audit.Append(
            new AuditEntry(Formats.Timestamp(clock.UtcNow), "cli", action, target, "ok", null));

        switch (args)
        {
            case ["iniciar-livro"]:
            {
                if (settings.V1LedgerConfigured && !File.Exists(settings.V1LedgerPath))
                    throw new ConfigurationException(
                        $"Guardian:V1LedgerPath aponta para um arquivo que não existe: {settings.V1LedgerPath}. "
                        + "Nada foi criado.");
                using var data = Settings.Lock(storage);
                var signer = PemGuardianSigner.Load(settings.KeyPath, secrets.Get("STK_GUARDIAN_KEY_PASSWORD"));
                var keyring = admin.Initialize(signer, storage.CreateEmptyLedger);
                var imported = new FileHistoryStore(settings.DataDir).Import(settings.V1LedgerPath);
                Audit("ledger.init", keyring.LedgerId);
                output.WriteLine($"Livro criado.\nledger_id: {keyring.LedgerId}\nkey_id: {signer.KeyId}");
                output.WriteLine(imported ? "Registros v1 copiados para historico/." : "Nenhum registro v1 copiado.");
                return Task.FromResult(0);
            }
            case ["criar-operador", var username]:
            {
                SafeFiles.EnsureDirectory(settings.DataDir);
                if (!AesGcmSecretProtector.IsValidKey(secrets.Get(AesGcmSecretProtector.Variable)))
                    throw new ConfigurationException($"Defina {AesGcmSecretProtector.Variable} (32 bytes em Base64).");
                Operators().Create(username, readPassword());
                Audit("operator.create", username);
                output.WriteLine("Operador criado. Entre no painel agora com usuário e senha:");
                output.WriteLine("o aplicativo autenticador (MFA) é cadastrado no primeiro acesso.");
                return Task.FromResult(0);
            }
            case ["redefinir-acesso", var username]:
            {
                if (!OperatorService.IsUsername(username) || Operators().FindActive(username) is null)
                    throw new ConfigurationException("Operador ativo não encontrado.");
                Operators().ResetAccess(username, readPassword());
                Audit("operator.reset", username);
                output.WriteLine("Acesso redefinido: senha nova, sem MFA e sem as 12 palavras antigas.");
                output.WriteLine("As sessões abertas deixam de valer. Entre no painel agora para cadastrar o MFA.");
                return Task.FromResult(0);
            }
            case ["desativar-operador", var username]:
            {
                Operators().Disable(username);
                Audit("operator.disable", username);
                output.WriteLine("Operador desativado; as sessões dele deixam de valer.");
                return Task.FromResult(0);
            }
            case ["trocar-chave"]:
            {
                using var data = Settings.Lock(storage);
                var current = PemGuardianSigner.Load(settings.KeyPath, secrets.Get("STK_GUARDIAN_KEY_PASSWORD"));
                var next = PemGuardianSigner.Load(settings.NewKeyPath, secrets.Get("STK_GUARDIAN_NEW_KEY_PASSWORD"));
                var keyring = admin.Rotate(current, next);
                Audit("key.rotate", next.KeyId);
                output.WriteLine($"Chave nova autorizada: {next.KeyId} (a partir do registro {keyring.Active.ValidFromSequence}).");
                output.WriteLine("Aponte Guardian:KeyPath e STK_GUARDIAN_KEY_PASSWORD para a chave nova antes de iniciar.");
                return Task.FromResult(0);
            }
            case ["verificar-livro"]:
            {
                using var data = Settings.Lock(storage);
                var analysis = admin.Verify();
                output.WriteLine(JsonSerializer.Serialize(new
                {
                    analysis.Status, Records = analysis.Verified.Count, analysis.FirstDivergentSequence,
                    analysis.ReasonCode, analysis.CheckpointStatus, analysis.CheckpointSequence,
                }, SafeFiles.Json));
                return Task.FromResult(analysis is { Status: LedgerStatus.Intact, ReasonCode: null } ? 0 : 2);
            }
            case ["migrar"]:
            {
                if (storage is not MySqlStorage mysql)
                    throw new ConfigurationException("migrar só se aplica a Guardian:Storage = mysql.");
                mysql.Database.Migrate(clock);
                output.WriteLine($"Esquema {MySqlDatabase.SchemaVersion} aplicado em {settings.MySql.Database}.");
                return Task.FromResult(0);
            }
            case ["exportar-livro", var folder]:
                return Task.FromResult(Export(storage, settings, Path.GetFullPath(folder), output));
            case ["importar-livro", var folder]:
            {
                if (storage is not MySqlStorage mysql)
                    throw new ConfigurationException(
                        "importar-livro só se aplica a Guardian:Storage = mysql (no modo arquivo, copie os arquivos).");
                var source = Path.GetFullPath(folder);
                if (!Directory.Exists(source)) throw new ConfigurationException("Pasta de origem não encontrada.");
                using var data = Settings.Lock(storage);
                var count = admin.Import(new FileGuardianLedger(source), new FileKeyringStore(source), mysql.Import);
                var history = new FileHistoryStore(settings.DataDir)
                    .Import(Path.Combine(source, "historico", "guardian-ledger-v1.jsonl"));
                Audit("ledger.import", storage.Keyrings.Read()!.LedgerId);
                output.WriteLine($"Livro importado sem alterar bytes: {count} registros.");
                if (history) output.WriteLine("Registros v1 copiados para historico/.");
                return Task.FromResult(0);
            }
            default:
                output.WriteLine(Usage);
                return Task.FromResult(64);
        }
    }

    private const string DefaultHealthUrl = "http://127.0.0.1:8080/health/ready";

    private static async Task<int> HealthAsync(string url)
    {
        try
        {
            using var http = new HttpClient { Timeout = TimeSpan.FromSeconds(5) };
            using var response = await http.GetAsync(url);
            return response.IsSuccessStatusCode ? 0 : 1;
        }
        catch (Exception e) when (e is HttpRequestException or TaskCanceledException or UriFormatException
                                      or InvalidOperationException)
        {
            return 1;
        }
    }

    /// <summary>Files read by the independent verifier, with the bytes exactly as persisted.</summary>
    private static int Export(IGuardianStorage storage, Settings settings, string folder, TextWriter output)
    {
        if (Directory.Exists(folder) && Directory.EnumerateFileSystemEntries(folder).Any())
            throw new ConfigurationException("A pasta de destino precisa estar vazia ou não existir.");
        var ledger = storage.ReadLedgerBytes()
                     ?? throw new ConfigurationException("Não há livro para exportar.");
        SafeFiles.EnsureDirectory(folder);
        SafeFiles.WriteAtomic(Path.Combine(folder, FileGuardianLedger.FileName), ledger);

        var complete = true;
        try
        {
            if (storage.Keyrings.Read() is { } keyring) new FileKeyringStore(folder).Write(keyring);
            else complete = false;
        }
        catch (InvalidDataException) { complete = false; }

        var history = Path.Combine(settings.DataDir, "historico", "guardian-ledger-v1.jsonl");
        if (File.Exists(history)) new FileHistoryStore(folder).Import(history);

        output.WriteLine($"Livro exportado para {folder}.");
        if (!complete) output.WriteLine("Atenção: chaveiro ausente ou ilegível; keyring.json não foi exportado.");
        return complete ? 0 : 2;
    }

    private static string ReadPassword()
    {
        if (Console.IsInputRedirected) return Console.In.ReadLine() ?? "";
        var first = Prompt("Senha (mínimo 12): ");
        return Prompt("Repita a senha: ") == first ? first : throw new ConfigurationException("As senhas não conferem.");

        static string Prompt(string label)
        {
            Console.Error.Write(label);
            var text = new StringBuilder();
            while (Console.ReadKey(intercept: true) is var key && key.Key != ConsoleKey.Enter)
            {
                if (key.Key == ConsoleKey.Backspace) { if (text.Length > 0) text.Length--; }
                else if (!char.IsControl(key.KeyChar)) text.Append(key.KeyChar);
            }
            Console.Error.WriteLine();
            return text.ToString();
        }
    }
}
