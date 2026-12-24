using Stk.Guardian.Application;
using Stk.Guardian.Domain;

namespace Stk.Api.VpsGuardian.Http;

public static class ClientEndpoints
{
    public static void Map(IEndpointRouteBuilder app)
    {
        var group = app.MapGroup("/api/v2/guardian/seals").AddEndpointFilter(RequestContext.RequireClient)
            .WithTags("Client");

        group.MapPost("", async (HttpContext context, SealRequestValidator validator, LedgerService ledger) =>
        {
            var client = RequestContext.Client(context);
            var content = validator.Validate(Middleware.Json(context), client);
            var seal = await ledger.IssueAsync(content, context.RequestAborted);
            RequestContext.Audit(context, $"client:{client.CredentialId}", "seal.issue", seal.Payload.ProtocolId, "ok");
            return Results.Created($"/api/v2/guardian/seals/{seal.Payload.ProtocolId}", seal);
        }).Accepts<SealRequestBody>("application/json").Produces<SignedSeal>(201).WithSummary("Emite um selo");

        group.MapGet("/{protocolId}", (string protocolId, HttpContext context, IGuardianLedger ledger) =>
        {
            var seal = ledger.FindByProtocol(protocolId);
            // A seal of someone else is indistinguishable from a missing one.
            return seal is not null && seal.Payload.CredentialId == RequestContext.Client(context).CredentialId
                ? Results.Ok(seal)
                : throw GuardianException.NotFound();
        }).Produces<SignedSeal>().WithSummary("Consulta um selo próprio");
    }
}

public sealed record SealRequestPayload(
    string Schema, string GuardianDid, string ClientDid, string EnvelopeSha256, string? VcSha256,
    string? CertificateSha256, string Nonce, string RequestedAtUtc);
public sealed record SealRequestBody(SealRequestPayload Payload, string ClientSignatureB64);
