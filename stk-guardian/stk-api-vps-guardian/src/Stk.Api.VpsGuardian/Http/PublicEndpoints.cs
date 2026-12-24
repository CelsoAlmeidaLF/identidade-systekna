using Stk.Guardian.Application;
using Stk.Guardian.Domain;
using Stk.Guardian.Infrastructure;

namespace Stk.Api.VpsGuardian.Http;

public sealed record LiveResponse(string Status, string Version);
public sealed record ReadyResponse(string Status, string LedgerStatus, string Version);
public sealed record MetadataResponse(
    string Service, string Version, string ServiceId, string GuardianDid, string Algorithm, string? LedgerId,
    string? ActiveKeyId, string? CreatedAtUtc, IReadOnlyList<KeyEntry> Keys);

public static class PublicEndpoints
{
    public static void Map(IEndpointRouteBuilder app)
    {
        RouteGroupBuilder Limited(Func<Limiters, SlidingWindowLimiter> pick) =>
            app.MapGroup("").AddEndpointFilter(async (invocation, next) =>
            {
                var limiters = invocation.HttpContext.RequestServices.GetRequiredService<Limiters>();
                Limiters.Require(pick(limiters), RequestContext.Ip(invocation.HttpContext));
                return await next(invocation);
            }).WithTags("Public");
        // Health is polled by the panel and by monitors, so it does not share the public quota.
        var health = Limited(l => l.Health);
        var group = Limited(l => l.Public);

        health.MapGet("/health/live", () => Results.Ok(new LiveResponse("alive", GuardianApp.Version)))
            .Produces<LiveResponse>().WithSummary("Processo ativo");
        foreach (var route in new[] { "/health/ready", "/health" })
            health.MapGet(route, (LedgerService ledger) =>
            {
                // With MySQL, a lost connection or lock must show before the next emission fails.
                var ready = ledger.CheckAccess();
                return Results.Json(new ReadyResponse(ready ? "ready" : "not_ready", ledger.Current.Status,
                    GuardianApp.Version), statusCode: ready ? 200 : 503);
            }).Produces<ReadyResponse>().Produces<ReadyResponse>(503).WithSummary("Pronto para emitir");

        group.MapGet("/api/v2/guardian/metadata", (LedgerService ledger, GuardianIdentity identity) =>
        {
            var ring = ledger.Keyring;
            return Results.Ok(new MetadataResponse("stk-api-vps-guardian", GuardianApp.Version, identity.ServiceId,
                identity.Did, SealPayload.AlgorithmName, ring?.LedgerId, ring?.Active.KeyId,
                ring?.CreatedAtUtc, ring?.Keys ?? []));
        }).Produces<MetadataResponse>().WithSummary("Identidade e chaves públicas");

        group.MapGet("/.well-known/did.json", (HttpContext context, LedgerService ledger, GuardianIdentity identity,
                Settings settings) =>
            DidDocument.Build(identity.Did, Authority(context, settings), ledger.Keyring) is { } document
                ? Results.Json(document, DidDocument.Json, "application/did+json")
                : throw GuardianException.NotFound())
            .WithSummary("Documento did:web com as chaves do chaveiro");

        group.MapPost("/api/v2/guardian/seals/verify", (HttpContext context, SealVerifier verifier) =>
                Results.Ok(verifier.Verify(Middleware.Json(context))))
            .Accepts<SignedSeal>("application/json").Produces<SealVerification>()
            .WithSummary("Verifica um selo v2 (ou v1)");

        group.MapGet("/api/v2/guardian/ledger/checkpoint", (ICheckpointStore checkpoints, LedgerService ledger) =>
        {
            var read = checkpoints.Read();
            return read.Value is { } value && ledger.Keyring is { } ring && value.IsAuthentic(ring)
                ? Results.Ok(value)
                : throw new GuardianException(404, "checkpoint_unavailable", "Último registro assinado indisponível.");
        }).Produces<Checkpoint>().WithSummary("Último registro assinado");

        app.Map("/api/v1/{**path}", () => Results.Json(
                new ErrorBody(new ErrorDetail("gone", "A API v1 foi encerrada. Use /api/v2.")), statusCode: 410))
            .ExcludeFromDescription();
    }

    private static string Authority(HttpContext context, Settings settings) =>
        Uri.TryCreate(settings.PublicOrigin, UriKind.Absolute, out var origin)
            ? origin.Authority
            : context.Request.Host.Value ?? "";
}
