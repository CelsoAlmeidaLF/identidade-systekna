using System.Net;
using System.Text.Json;
using Microsoft.AspNetCore.HttpOverrides;
using Microsoft.Extensions.FileProviders;
using Stk.Api.VpsGuardian.Http;
using Stk.Guardian.Application;
using Stk.Guardian.Domain;
using Stk.Guardian.Infrastructure;

namespace Stk.Api.VpsGuardian;

public static class GuardianApp
{
    public const string Version = "2.3.0";

    public static WebApplication Create(
        string[] args, WebApplicationOptions? options = null, Action<ConfigurationManager>? configuration = null,
        Action<IServiceCollection>? overrides = null)
    {
        var builder = WebApplication.CreateBuilder(options ?? new WebApplicationOptions { Args = args });
        configuration?.Invoke(builder.Configuration);
        builder.WebHost.ConfigureKestrel(kestrel =>
        {
            kestrel.AddServerHeader = false;
            kestrel.Limits.MaxRequestBodySize = Middleware.MaxBodyBytes;
            kestrel.Limits.MaxRequestHeadersTotalSize = 16 * 1024;
        });

        var services = builder.Services;
        var settings = Settings.Load(builder.Configuration, builder.Environment.ContentRootPath);
        var allowedHosts = builder.Configuration["AllowedHosts"];
        if (string.IsNullOrWhiteSpace(allowedHosts) || allowedHosts.Split(';').Any(h => h.Trim() is "*" or "0.0.0.0" or "[::]"))
            throw new ConfigurationException("Configure AllowedHosts com os nomes reais do serviço (sem curinga).");
        if (string.Equals(builder.Configuration["FORWARDEDHEADERS_ENABLED"], "true", StringComparison.OrdinalIgnoreCase))
            throw new ConfigurationException("Remova ASPNETCORE_FORWARDEDHEADERS_ENABLED; use Guardian:TrustedProxies.");

        if (settings.Domain.Length > 0 && !allowedHosts.Split(';').Select(h => h.Trim()).Contains(settings.Domain))
            throw new ConfigurationException("AllowedHosts precisa incluir o domínio de Guardian:Domain.");

        services.Configure<Microsoft.AspNetCore.HostFiltering.HostFilteringOptions>(o => o.IncludeFailureMessage = false);
        services.AddSingleton(settings);
        services.AddSingleton<IClock, SystemClock>();
        services.AddSingleton<ISecretSource, EnvironmentSecrets>();
        services.AddSingleton(new GuardianIdentity(settings.ServiceId, settings.Did, settings.RootKeyId));
        services.AddSingleton(p => settings.CreateStorage(
            p.GetRequiredService<ISecretSource>(), p.GetRequiredService<IClock>()));
        services.AddSingleton(p => p.GetRequiredService<IGuardianStorage>().Ledger);
        services.AddSingleton(p => p.GetRequiredService<IGuardianStorage>().Keyrings);
        services.AddSingleton(p => p.GetRequiredService<IGuardianStorage>().Operators);
        services.AddSingleton(p => p.GetRequiredService<IGuardianStorage>().Clients);
        services.AddSingleton(p => p.GetRequiredService<IGuardianStorage>().Audit);
        services.AddSingleton<ICheckpointStore>(new FileCheckpointStore(settings.CheckpointDir));
        services.AddSingleton<IHistoryStore>(new FileHistoryStore(settings.DataDir));
        services.AddSingleton<ISignerProvider>(p => new PemSignerProvider(settings.KeyPath, p.GetRequiredService<ISecretSource>()));
        services.AddSingleton<IEd25519Verifier, BouncyEd25519Verifier>();
        services.AddSingleton<IPasswordHasher, Pbkdf2PasswordHasher>();
        services.AddSingleton<ISecretProtector, AesGcmSecretProtector>();
        services.AddSingleton<LedgerService>();
        services.AddSingleton<SealVerifier>();
        services.AddSingleton<SealRequestValidator>();
        services.AddSingleton<ClientService>();
        services.AddSingleton<OperatorService>();
        services.AddSingleton<SessionService>();
        services.AddSingleton<PendingLogins>();
        services.AddSingleton<Limiters>();
        services.AddSingleton<DataLock>();
        services.AddHostedService<PeriodicVerification>();
        services.AddHostedService<StorageRecovery>();

        services.ConfigureHttpJsonOptions(o => o.SerializerOptions.PropertyNamingPolicy = JsonNamingPolicy.SnakeCaseLower);
        services.AddEndpointsApiExplorer();
        services.AddSwaggerGen(Documentation.Configure);

        overrides?.Invoke(services);
        var app = builder.Build();
        if (!AesGcmSecretProtector.IsValidKey(app.Services.GetRequiredService<ISecretSource>().Get(AesGcmSecretProtector.Variable)))
            throw new ConfigurationException($"Defina {AesGcmSecretProtector.Variable} com 32 bytes aleatórios em Base64.");

        if (settings.TrustedProxies.Length > 0)
        {
            var forwarded = new ForwardedHeadersOptions
            {
                ForwardedHeaders = ForwardedHeaders.XForwardedFor | ForwardedHeaders.XForwardedProto,
                ForwardLimit = 1,
            };
            forwarded.KnownProxies.Clear();
            forwarded.KnownIPNetworks.Clear();
            foreach (var proxy in settings.TrustedProxies) forwarded.KnownProxies.Add(IPAddress.Parse(proxy));
            app.UseForwardedHeaders(forwarded);
        }

        app.UseMiddleware<Middleware>();
        if (app.Environment.IsDevelopment())
        {
            app.UseSwagger();
            app.UseSwaggerUI();
        }

        // Panel files are public; no data lives under this folder.
        var webRoot = Path.Combine(AppContext.BaseDirectory, "wwwroot");
        if (Directory.Exists(webRoot))
        {
            var files = new PhysicalFileProvider(webRoot);
            app.UseDefaultFiles(new DefaultFilesOptions { FileProvider = files });
            app.UseStaticFiles(new StaticFileOptions
            {
                FileProvider = files,
                OnPrepareResponse = c => c.Context.Response.Headers.CacheControl = "no-cache",
            });
        }
        app.UseRouting();
        PublicEndpoints.Map(app);
        ClientEndpoints.Map(app);
        AdminEndpoints.Map(app);
        return app;
    }

    /// <summary>Takes the data directory and verifies the whole ledger before any request is served.</summary>
    public static async Task StartVerificationAsync(WebApplication app)
    {
        _ = app.Services.GetRequiredService<DataLock>();
        var result = await app.Services.GetRequiredService<LedgerService>().VerifyAsync();
        app.Logger.LogInformation("Ledger {Status} ({Reason}), {Records} records, checkpoint {Checkpoint}, {Duration} ms",
            result.Status, result.ReasonCode, result.Records, result.CheckpointStatus, result.DurationMs);
    }
}

public sealed class DataLock(IGuardianStorage storage) : IDisposable
{
    private readonly IDisposable _lock = Settings.Lock(storage);
    public void Dispose() => _lock.Dispose();
}

public sealed class PeriodicVerification(LedgerService ledger, Settings settings, ILogger<PeriodicVerification> logger)
    : BackgroundService
{
    protected override async Task ExecuteAsync(CancellationToken stopping)
    {
        using var timer = new PeriodicTimer(TimeSpan.FromMinutes(Math.Clamp(settings.VerifyIntervalMinutes, 1, 1440)));
        try
        {
            while (await timer.WaitForNextTickAsync(stopping))
            {
                try
                {
                    var result = await ledger.VerifyAsync(stopping);
                    if (result.Status != LedgerStatus.Intact)
                        logger.LogCritical("Ledger {Status}: {Reason}", result.Status, result.ReasonCode);
                }
                catch (Exception e) when (e is not OperationCanceledException)
                {
                    logger.LogError(e, "Periodic verification failed");
                }
            }
        }
        catch (OperationCanceledException) { /* shutting down */ }
    }
}

/// <summary>
/// Notices a lost database and resumes when it is safe, waiting longer after each failed attempt. Also writes
/// again the revocations that could not be written (file storage and MySQL).
/// </summary>
public sealed class StorageRecovery(
    LedgerService ledger, ClientService clients, Settings settings, ILogger<StorageRecovery> logger)
    : BackgroundService
{
    private static readonly TimeSpan Slowest = TimeSpan.FromSeconds(30);

    protected override async Task ExecuteAsync(CancellationToken stopping)
    {
        var usual = TimeSpan.FromSeconds(Math.Clamp(settings.ResumeSeconds, 1, 3600));
        var wait = usual;
        var suspended = false;
        try
        {
            while (true)
            {
                await Task.Delay(wait, stopping);
                WriteRevocations();
                try
                {
                    ledger.CheckAccess();
                    if (ledger.Current.ReasonCode != "storage_unavailable")
                    {
                        if (suspended) logger.LogWarning("Storage is back, ledger {Status} ({Reason})",
                            ledger.Current.Status, ledger.Current.ReasonCode);
                        (suspended, wait) = (false, usual);
                        continue;
                    }
                    if (!suspended) logger.LogError("Storage lost: emission suspended until the ledger is verified");
                    suspended = true;
                    if (await ledger.TryResumeAsync(stopping)) WriteRevocations();
                    else
                    {
                        wait = wait * 2 < Slowest ? wait * 2 : usual > Slowest ? usual : Slowest;
                        logger.LogWarning("Not resumed ({Reason}); next attempt in {Seconds} s",
                            ledger.ResumeFailure ?? ledger.Current.ReasonCode, wait.TotalSeconds);
                    }
                }
                catch (Exception e) when (e is not OperationCanceledException)
                {
                    logger.LogError(e, "Storage recovery failed");
                }
            }
        }
        catch (OperationCanceledException) { /* shutting down */ }
    }

    public override async Task StopAsync(CancellationToken cancellationToken)
    {
        await base.StopAsync(cancellationToken);
        // Last chance before the memory of them is gone.
        WriteRevocations();
    }

    private void WriteRevocations()
    {
        try
        {
            foreach (var id in clients.WritePendingRevocations())
                logger.LogWarning("Revocation of credential {Id} is now written", id);
        }
        catch (Exception e)
        {
            logger.LogError(e, "Revocations still pending: blocked now, but active again if the service restarts");
        }
    }
}
