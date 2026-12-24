using System.Text.RegularExpressions;
using Stk.Guardian.Application;
using Stk.Guardian.Domain;
using Stk.Guardian.Infrastructure;
using Stk.Guardian.Infrastructure.MySql;

namespace Stk.Api.VpsGuardian;

public sealed class ConfigurationException(string message) : Exception(message);

public sealed class LimitSettings
{
    public int ClientPerMinute { get; set; } = 60;
    public int PublicPerMinute { get; set; } = 60;
    public int HealthPerMinute { get; set; } = 600;
    public int AdminPerMinute { get; set; } = 300;
    public int AuthFailuresPerMinute { get; set; } = 20;
    public int LoginFailures { get; set; } = 5;
    public int LoginWindowMinutes { get; set; } = 15;
}

/// <summary>Non-secret settings ("Guardian" section). Relative paths are resolved from the content root.</summary>
public sealed partial class Settings
{
    public const string FileMode = "file";
    public const string MySqlMode = "mysql";

    /// <summary>"file" (JSONL in DataDir) or "mysql".</summary>
    public string Storage { get; set; } = FileMode;
    public MySqlOptions MySql { get; set; } = new();
    /// <summary>Public host name. When set, the DID and the public origin come from it.</summary>
    public string Domain { get; set; } = "";
    /// <summary>Set by the container image: there is no default host name for a server deployment.</summary>
    public bool RequireDomain { get; set; }
    public string ServiceId { get; set; } = "systekna-vps-guardian-001";
    public string Did { get; set; } = "did:web:guardian.systekna.local";
    public string DataDir { get; set; } = "App_Data";
    public string CheckpointDir { get; set; } = "";
    public string KeyPath { get; set; } = "App_Data/guardian-p256-private.pem";
    public string NewKeyPath { get; set; } = "";
    public string RootKeyId { get; set; } = "";
    public string V1LedgerPath { get; set; } = "";
    /// <summary>True when V1LedgerPath was given: then the file has to exist.</summary>
    public bool V1LedgerConfigured { get; private set; }
    public string PublicOrigin { get; set; } = "";
    public string[] TrustedProxies { get; set; } = [];
    public int VerifyIntervalMinutes { get; set; } = 60;
    /// <summary>How often a lost database is noticed and resumed (the wait doubles up to 30 s on failure).</summary>
    public int ResumeSeconds { get; set; } = 5;
    public LimitSettings Limits { get; set; } = new();

    public static Settings Load(IConfiguration configuration, string contentRoot)
    {
        var settings = configuration.GetSection("Guardian").Get<Settings>() ?? new Settings();
        string Full(string path) => string.IsNullOrWhiteSpace(path) ? "" : Path.GetFullPath(path, contentRoot);
        settings.DataDir = Full(settings.DataDir);
        settings.CheckpointDir = Full(settings.CheckpointDir);
        settings.KeyPath = Full(settings.KeyPath);
        settings.NewKeyPath = Full(settings.NewKeyPath);
        settings.V1LedgerConfigured = !string.IsNullOrWhiteSpace(settings.V1LedgerPath);
        settings.V1LedgerPath = !settings.V1LedgerConfigured
            ? Path.Combine(settings.DataDir, "guardian-ledger.jsonl") : Full(settings.V1LedgerPath);

        if (settings.DataDir.Length == 0) throw new ConfigurationException("Configure Guardian:DataDir.");
        var data = Path.TrimEndingDirectorySeparator(settings.DataDir) + Path.DirectorySeparatorChar;
        if (settings.CheckpointDir.Length > 0
            && (settings.CheckpointDir + Path.DirectorySeparatorChar).StartsWith(data, StringComparison.Ordinal))
            throw new ConfigurationException("Guardian:CheckpointDir não pode ficar dentro de Guardian:DataDir.");
        settings.Storage = settings.Storage.Trim().ToLowerInvariant();
        if (settings.Storage is not (FileMode or MySqlMode))
            throw new ConfigurationException("Guardian:Storage deve ser \"file\" ou \"mysql\".");
        settings.Domain = settings.Domain.Trim();
        if (settings.Domain.Length == 0 && settings.RequireDomain)
            throw new ConfigurationException(
                "Informe o domínio público do Guardian em Guardian:Domain (GUARDIAN_DOMAIN no compose). "
                + "Não há valor padrão.");
        if (settings.Domain.Length > 0)
        {
            if (settings.Domain.Length > 200 || !HostName().IsMatch(settings.Domain))
                throw new ConfigurationException(
                    "Guardian:Domain deve ser só o nome do host, em minúsculas, ex.: guardian.example.com.");
            settings.Did = "did:web:" + settings.Domain;
            settings.PublicOrigin = "https://" + settings.Domain;
        }
        if (!Formats.IsPrintable(settings.Did, 256) || !Formats.IsPrintable(settings.ServiceId, 128))
            throw new ConfigurationException("Guardian:Did e Guardian:ServiceId: texto ASCII, até 256 e 128 caracteres.");
        return settings;
    }

    public IGuardianStorage CreateStorage(ISecretSource secrets, IClock clock) => Storage == MySqlMode
        ? new MySqlStorage(MySql, secrets, clock)
        : new FileStorage(DataDir);

    /// <summary>Exclusive use of the ledger (server or administrative command).</summary>
    public static IDisposable Lock(IGuardianStorage storage)
    {
        try { return storage.LockExclusive(); }
        catch (Exception e) when (e is IOException or InvalidOperationException)
        {
            throw new ConfigurationException(e.Message);
        }
    }

    [GeneratedRegex(@"\A([a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}\z")] private static partial Regex HostName();
}
