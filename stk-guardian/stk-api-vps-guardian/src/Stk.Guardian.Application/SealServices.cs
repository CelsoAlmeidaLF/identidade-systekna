using System.Text.Json;
using Stk.Guardian.Domain;

namespace Stk.Guardian.Application;

public sealed record SealChecks(string Format, string RecordHash, string Signature, string InLedger);

public sealed record SealVerification(string Result, SealChecks Checks, string Message);

/// <summary>Public verification of a presented seal (v2 or v1).</summary>
public sealed class SealVerifier(IGuardianLedger ledger, IHistoryStore history, LedgerService state)
{
    private const string Pass = "pass", Fail = "fail", Skip = "not_checked";

    public SealVerification Verify(JsonElement body)
    {
        if (SignedSeal.Parse(body) is { } seal) return VerifyV2(seal);
        if (SealV1.Parse(body) is { } old) return VerifyV1(old);
        return new("invalid", new(Fail, Skip, Skip, Skip), "Formato de selo não reconhecido.");
    }

    private SealVerification VerifyV2(SignedSeal seal)
    {
        var canonical = seal.Payload.Canonical();
        var hashOk = Formats.Sha256Hex(canonical) == seal.RecordHash;
        var signatureOk = false;
        if (state.Keyring is { } ring)
        {
            var index = ring.IndexForSequence(seal.Payload.LedgerSequence);
            if (index >= 0 && ring.Keys[index].KeyId == seal.Payload.KeyId)
            {
                using var key = KeyMath.Load(ring.Keys[index].PublicKeyPem);
                signatureOk = KeyMath.Verify(key, canonical, seal.SignatureB64);
            }
        }
        var inLedger = hashOk && ledger.FindByRecordHash(seal.RecordHash) is not null;
        var valid = hashOk && signatureOk && inLedger;
        return new(valid ? "valid" : "invalid",
            new(Pass, hashOk ? Pass : Fail, signatureOk ? Pass : Fail, inLedger ? Pass : Fail),
            valid ? "Selo válido e presente no livro." : "O selo não confere.");
    }

    private SealVerification VerifyV1(SealV1 seal)
    {
        var hashOk = seal.ComputeHash() == seal.RecordHash;
        var records = history.Read();
        var inLedger = records.RecordHashOk && records.ChainOk && records.Items.Contains(seal);
        var consistent = hashOk && inLedger;
        return new(consistent ? "not_verifiable" : "invalid",
            new(Pass, hashOk ? Pass : Fail, Skip, inLedger ? Pass : Fail),
            consistent
                ? "Selo v1 presente no histórico. A assinatura não pode ser verificada."
                : "O selo v1 não confere com o histórico.");
    }
}

/// <summary>Builds the content to be sealed from hostile input.</summary>
public static class SealInput
{
    public static SealContent FromOperator(JsonElement body)
    {
        if (!StrictJson.HasOnly(body, "envelope_sha256", "vc_sha256", "certificate_sha256", "nonce"))
            throw GuardianException.Invalid("Campos não reconhecidos.");
        var (envelope, vc, certificate, nonce) = Hashes(body);
        return new SealContent(envelope, vc, certificate, nonce, SealOrigins.Operator, null, null);
    }

    public static (string Envelope, string? Vc, string? Certificate, string Nonce) Hashes(JsonElement e)
    {
        if (!StrictJson.TryString(e, "envelope_sha256", out var envelope) || !Formats.IsHash(envelope))
            throw GuardianException.Invalid("envelope_sha256 deve ser um SHA-256 em hexadecimal minúsculo.");
        if (!StrictJson.TryString(e, "vc_sha256", out var vc, true) || (vc is not null && !Formats.IsHash(vc)))
            throw GuardianException.Invalid("vc_sha256 inválido.");
        if (!StrictJson.TryString(e, "certificate_sha256", out var cert, true) || (cert is not null && !Formats.IsHash(cert)))
            throw GuardianException.Invalid("certificate_sha256 inválido.");
        if (!StrictJson.TryString(e, "nonce", out var nonce) || !Formats.IsNonce(nonce))
            throw GuardianException.Invalid("nonce deve ter 16 a 128 caracteres [A-Za-z0-9_-].");
        return (envelope!, vc, cert, nonce!);
    }
}

public sealed class SealRequestValidator(IEd25519Verifier ed25519, IClock clock, GuardianIdentity identity)
{
    public const string RequestSchema = "stk.vps-guardian.seal-request.v2";
    private static readonly TimeSpan Skew = TimeSpan.FromMinutes(5);

    public SealContent Validate(JsonElement body, ClientRecord client)
    {
        if (!StrictJson.HasOnly(body, "payload", "client_signature_b64")
            || !body.TryGetProperty("payload", out var p)
            || !StrictJson.HasOnly(p, "schema", "guardian_did", "client_did", "envelope_sha256", "vc_sha256",
                "certificate_sha256", "nonce", "requested_at_utc")
            || !StrictJson.TryString(body, "client_signature_b64", out var signatureB64)
            || !SignedSeal.IsBase64(signatureB64!))
            throw GuardianException.Invalid("Pedido fora do formato.");

        if (!StrictJson.TryString(p, "schema", out var schema) || schema != RequestSchema)
            throw GuardianException.Invalid("Schema de pedido inválido.");
        if (!StrictJson.TryString(p, "guardian_did", out var guardianDid) || guardianDid != identity.Did)
            throw GuardianException.Invalid("guardian_did não corresponde a este serviço.");
        if (!StrictJson.TryString(p, "client_did", out var clientDid))
            throw GuardianException.Invalid("client_did ausente.");
        if (clientDid != client.ClientDid)
            throw GuardianException.Forbidden("client_mismatch", "client_did não pertence a esta credencial.");
        var (envelope, vc, certificate, nonce) = SealInput.Hashes(p);
        if (!StrictJson.TryString(p, "requested_at_utc", out var requested) || !Formats.TryTimestamp(requested, out var at))
            throw GuardianException.Invalid("requested_at_utc inválido.");

        var canonical = CanonicalJson.Serialize(new Dictionary<string, object?>
        {
            ["schema"] = schema, ["guardian_did"] = guardianDid, ["client_did"] = clientDid,
            ["envelope_sha256"] = envelope, ["vc_sha256"] = vc, ["certificate_sha256"] = certificate,
            ["nonce"] = nonce, ["requested_at_utc"] = requested,
        });
        if (!DidKey.TryGetPublicKey(clientDid, out var publicKey)
            || !ed25519.Verify(publicKey, canonical, Convert.FromBase64String(signatureB64!)))
            throw GuardianException.Forbidden("invalid_signature", "Assinatura do pedido inválida.");
        if ((clock.UtcNow - at).Duration() > Skew)
            throw GuardianException.Forbidden("request_expired", "Horário do pedido fora da tolerância de 5 minutos.");

        return new SealContent(envelope, vc, certificate, nonce, SealOrigins.Client, clientDid, client.CredentialId);
    }
}
