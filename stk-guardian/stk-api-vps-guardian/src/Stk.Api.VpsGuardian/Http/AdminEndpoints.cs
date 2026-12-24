using Stk.Guardian.Application;
using Stk.Guardian.Domain;

namespace Stk.Api.VpsGuardian.Http;

public sealed record LoginBody(string Username, string Password);
public sealed record CodeBody(string TotpCode);
public sealed record WordsBody(string Words);
public sealed record RecoverBody(string Username, string Words, string TotpCode, string NewPassword);
/// <summary>"mfa": send the code. "enroll": register the authenticator with the secret given here.</summary>
public sealed record PendingResponse(string Next, string ExpiresAtUtc, string? Secret, string? OtpauthUri);
public sealed record SessionResponse(string Username, string CsrfToken, string ExpiresAtUtc, bool RecoveryWords);
/// <summary>The words appear only here, once; they count after POST /admin/recovery-words/confirm.</summary>
public sealed record SessionWordsResponse(
    string Username, string CsrfToken, string ExpiresAtUtc, bool RecoveryWords, IReadOnlyList<string> Words);
public sealed record NewWordsResponse(IReadOnlyList<string> Words);
public sealed record OperatorSealBody(string EnvelopeSha256, string? VcSha256, string? CertificateSha256, string Nonce);
public sealed record ClientBody(string Name, string ClientDid);
public sealed record ClientResponse(
    string CredentialId, string Name, string ClientDid, string Status, string CreatedAtUtc,
    string? RevokedAtUtc, string? LastUsedAtUtc)
{
    public static ClientResponse From(ClientRecord c) =>
        new(c.CredentialId, c.Name, c.ClientDid, c.Status, c.CreatedAtUtc, c.RevokedAtUtc, c.LastUsedAtUtc);
}
public sealed record CreatedClientResponse(
    string CredentialId, string Name, string ClientDid, string Status, string CreatedAtUtc,
    string? RevokedAtUtc, string? LastUsedAtUtc, string Credential);
public sealed record ClientList(IReadOnlyList<ClientResponse> Items);
public sealed record StatusResponse(
    string ServerTimeUtc, string Version, string ServiceId, string GuardianDid, string? ActiveKeyId,
    VerificationResult Ledger, string HeadHash, bool IssuingEnabled, int ClientsActive);
public sealed record SealPage(IReadOnlyList<SignedSeal> Items, long? NextBefore);
public sealed record HistoryResponse(IReadOnlyList<SealV1> Items, bool RecordHashOk, bool ChainOk, string Signature);
public sealed record LegacySeal(bool Legacy, SealV1 Record);
public sealed record AuditList(IReadOnlyList<AuditEntry> Items);

public static class AdminEndpoints
{
    public static void Map(IEndpointRouteBuilder app)
    {
        var admin = app.MapGroup("/api/v2/admin").AddEndpointFilter(async (invocation, next) =>
        {
            var limiters = invocation.HttpContext.RequestServices.GetRequiredService<Limiters>();
            Limiters.Require(limiters.Admin, RequestContext.Ip(invocation.HttpContext));
            return await next(invocation);
        }).WithTags("Admin");

        LoginEndpoints.Map(admin);

        var session = admin.MapGroup("").AddEndpointFilter(RequestContext.RequireSession);
        LoginEndpoints.MapSession(session);

        session.MapGet("/status", (LedgerService ledger, GuardianIdentity identity, ClientService clients, IClock clock) =>
        {
            // Same check as /health/ready: the panel never says "on" while emission is refused.
            var issuing = ledger.CheckAccess();
            return Results.Ok(new StatusResponse(Formats.Timestamp(clock.UtcNow), GuardianApp.Version,
                identity.ServiceId, identity.Did, ledger.Keyring?.Active.KeyId, ledger.Current, ledger.HeadHash,
                issuing, clients.ActiveCount()));
        }).Produces<StatusResponse>().WithSummary("Estado real do serviço");

        session.MapPost("/ledger/verify", async (HttpContext c, LedgerService ledger) =>
        {
            var result = await ledger.VerifyAsync(c.RequestAborted);
            Audit(c, "ledger.verify", null, result.Status);
            return Results.Ok(result);
        }).Produces<VerificationResult>().WithSummary("Verifica o livro inteiro");

        session.MapGet("/seals", (HttpContext c, IGuardianLedger ledger) =>
        {
            var limit = (int)Query(c, "limit", 20, 1, 100);
            var before = c.Request.Query.ContainsKey("before")
                ? Query(c, "before", 1, 1, long.MaxValue) : (long?)null;
            var items = ledger.Page(before, limit);
            var last = items.Count > 0 ? items[^1].Payload.LedgerSequence : 0;
            return Results.Ok(new SealPage(items, last > 1 ? last : null));
        }).Produces<SealPage>().WithSummary("Selos, do mais novo ao mais antigo");

        session.MapGet("/seals/{protocolId}", (string protocolId, HttpContext c, IGuardianLedger ledger, IHistoryStore history) =>
        {
            object found = (object?)ledger.FindByProtocol(protocolId)
                ?? (history.Read().Items.FirstOrDefault(s => s.ProtocolId == protocolId) is { } old
                    ? new LegacySeal(true, old)
                    : throw GuardianException.NotFound());
            Audit(c, "seal.view", protocolId);
            return Results.Ok(found);
        }).Produces<SignedSeal>().WithSummary("Selo v2 ou v1 por protocolo");

        session.MapGet("/history", (HttpContext c, IHistoryStore history) =>
        {
            var records = history.Read();
            Audit(c, "history.view", null);
            return Results.Ok(new HistoryResponse(records.Items, records.RecordHashOk, records.ChainOk, "not_verifiable"));
        }).Produces<HistoryResponse>().WithSummary("Registros v1");

        session.MapPost("/seals", async (HttpContext c, LedgerService ledger) =>
        {
            var seal = await ledger.IssueAsync(SealInput.FromOperator(Middleware.Json(c)), c.RequestAborted);
            Audit(c, "seal.issue", seal.Payload.ProtocolId);
            return Results.Created($"/api/v2/admin/seals/{seal.Payload.ProtocolId}", seal);
        }).Accepts<OperatorSealBody>("application/json").Produces<SignedSeal>(201).WithSummary("Emite como operador");

        session.MapGet("/clients", (ClientService clients) =>
            Results.Ok(new ClientList([.. clients.List().Select(ClientResponse.From)])))
            .Produces<ClientList>().WithSummary("Credenciais");

        session.MapPost("/clients", (HttpContext c, ClientService clients) =>
        {
            var body = Middleware.Json(c);
            if (!StrictJson.HasOnly(body, "name", "client_did") || !StrictJson.TryString(body, "name", out var name)
                || !StrictJson.TryString(body, "client_did", out var did))
                throw GuardianException.Invalid("Informe name e client_did.");
            var (r, credential) = clients.Create(name, did);
            Audit(c, "client.create", r.CredentialId);
            return Results.Json(new CreatedClientResponse(r.CredentialId, r.Name, r.ClientDid, r.Status, r.CreatedAtUtc,
                r.RevokedAtUtc, r.LastUsedAtUtc, credential), statusCode: 201);
        }).Accepts<ClientBody>("application/json").Produces<CreatedClientResponse>(201)
          .WithSummary("Cria credencial (mostrada uma vez)");

        session.MapPost("/clients/{credentialId}/revoke", (string credentialId, HttpContext c, ClientService clients,
            ILoggerFactory logs) =>
        {
            ClientRecord revoked;
            try { revoked = clients.Revoke(credentialId); }
            catch (GuardianException e) when (e.Code == "revocation_pending")
            {
                logs.CreateLogger("Revocation").LogError(e.InnerException,
                    "Credential {Id} is blocked in memory, but the revocation was not written", credentialId);
                Audit(c, "client.revoke", credentialId, "pending");
                throw;
            }
            Audit(c, "client.revoke", revoked.CredentialId);
            return Results.Ok(ClientResponse.From(revoked));
        }).Produces<ClientResponse>().WithSummary("Revoga credencial");

        session.MapGet("/audit", (HttpContext c, IAuditLog audit) =>
            Results.Ok(new AuditList(audit.Latest((int)Query(c, "limit", 50, 1, 200)))))
            .Produces<AuditList>().WithSummary("Registro de acessos");
    }

    private static void Audit(HttpContext context, string action, string? target, string result = "ok") =>
        RequestContext.Audit(context, RequestContext.Session(context).Username, action, target, result);

    private static long Query(HttpContext context, string name, long fallback, long min, long max)
    {
        var values = context.Request.Query[name];
        if (values.Count == 0) return fallback;
        return values.Count == 1 && long.TryParse(values[0], out var value) && value >= min && value <= max
            ? value
            : throw GuardianException.Invalid($"Parâmetro {name} fora do intervalo.");
    }
}
