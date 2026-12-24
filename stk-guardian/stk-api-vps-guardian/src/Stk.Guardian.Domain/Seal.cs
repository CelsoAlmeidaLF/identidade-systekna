using System.Text;
using System.Text.Json;

namespace Stk.Guardian.Domain;

public static class SealOrigins
{
    public const string Client = "client";
    public const string Operator = "operator";
}

public sealed record SealPayload(
    string Schema, string LedgerId, string ProtocolId, string GuardianServiceId, string GuardianDid,
    string Algorithm, string KeyId, string EnvelopeSha256, string? VcSha256, string? CertificateSha256,
    string? ClientDid, string? CredentialId, string Origin, string IssuedAtUtc, string Nonce,
    long LedgerSequence, string PreviousLedgerHash)
{
    public const string SchemaV2 = "stk.vps-guardian.seal.v2";
    public const string AlgorithmName = "ECDSA-P256-SHA256";

    private static readonly string[] Names =
    [
        "schema", "ledger_id", "protocol_id", "guardian_service_id", "guardian_did", "algorithm", "key_id",
        "envelope_sha256", "vc_sha256", "certificate_sha256", "client_did", "credential_id", "origin",
        "issued_at_utc", "nonce", "ledger_sequence", "previous_ledger_hash",
    ];

    public byte[] Canonical() => CanonicalJson.Serialize(new Dictionary<string, object?>
    {
        ["schema"] = Schema, ["ledger_id"] = LedgerId, ["protocol_id"] = ProtocolId,
        ["guardian_service_id"] = GuardianServiceId, ["guardian_did"] = GuardianDid,
        ["algorithm"] = Algorithm, ["key_id"] = KeyId, ["envelope_sha256"] = EnvelopeSha256,
        ["vc_sha256"] = VcSha256, ["certificate_sha256"] = CertificateSha256, ["client_did"] = ClientDid,
        ["credential_id"] = CredentialId, ["origin"] = Origin, ["issued_at_utc"] = IssuedAtUtc,
        ["nonce"] = Nonce, ["ledger_sequence"] = LedgerSequence, ["previous_ledger_hash"] = PreviousLedgerHash,
    });

    public static SealPayload? Parse(JsonElement e)
    {
        if (!StrictJson.HasOnly(e, Names)) return null;
        if (!StrictJson.TryString(e, "schema", out var schema) || schema != SchemaV2) return null;
        if (!StrictJson.TryString(e, "ledger_id", out var ledger) || !Guid.TryParseExact(ledger, "D", out _)) return null;
        if (!StrictJson.TryString(e, "protocol_id", out var protocol) || !Formats.IsProtocolId(protocol)) return null;
        if (!StrictJson.TryString(e, "guardian_service_id", out var service) || !Formats.IsPrintable(service, 128)) return null;
        if (!StrictJson.TryString(e, "guardian_did", out var guardianDid) || !Formats.IsPrintable(guardianDid, 256)) return null;
        if (!StrictJson.TryString(e, "algorithm", out var algorithm) || algorithm != AlgorithmName) return null;
        if (!StrictJson.TryString(e, "key_id", out var keyId) || !Formats.IsPrintable(keyId, 80)) return null;
        if (!StrictJson.TryString(e, "envelope_sha256", out var envelope) || !Formats.IsHash(envelope)) return null;
        if (!StrictJson.TryString(e, "vc_sha256", out var vc, true) || (vc is not null && !Formats.IsHash(vc))) return null;
        if (!StrictJson.TryString(e, "certificate_sha256", out var cert, true) || (cert is not null && !Formats.IsHash(cert))) return null;
        if (!StrictJson.TryString(e, "client_did", out var clientDid, true) || (clientDid is not null && !Formats.IsPrintable(clientDid, 256))) return null;
        if (!StrictJson.TryString(e, "credential_id", out var credential, true) || (credential is not null && !Formats.IsPrintable(credential, 64))) return null;
        if (!StrictJson.TryString(e, "origin", out var origin)) return null;
        var byClient = origin == SealOrigins.Client && clientDid is not null && credential is not null;
        var byOperator = origin == SealOrigins.Operator && clientDid is null && credential is null;
        if (!byClient && !byOperator) return null;
        if (!StrictJson.TryString(e, "issued_at_utc", out var issued) || !Formats.TryTimestamp(issued, out _)) return null;
        if (!StrictJson.TryString(e, "nonce", out var nonce) || !Formats.IsNonce(nonce)) return null;
        if (!e.TryGetProperty("ledger_sequence", out var s) || s.ValueKind != JsonValueKind.Number
            || !s.TryGetInt64(out var sequence) || sequence < 1 || sequence > CanonicalJson.MaxInteger) return null;
        if (!StrictJson.TryString(e, "previous_ledger_hash", out var previous) || !Formats.IsHash(previous)) return null;

        return new SealPayload(schema!, ledger!, protocol!, service!, guardianDid!, algorithm!, keyId!, envelope!,
            vc, cert, clientDid, credential, origin!, issued!, nonce!, sequence, previous!);
    }
}

public sealed record SignedSeal(SealPayload Payload, string RecordHash, string SignatureB64)
{
    public static SignedSeal? Parse(JsonElement e)
    {
        if (!StrictJson.HasOnly(e, "payload", "record_hash", "signature_b64")) return null;
        if (!e.TryGetProperty("payload", out var p) || SealPayload.Parse(p) is not { } payload) return null;
        if (!StrictJson.TryString(e, "record_hash", out var hash) || !Formats.IsHash(hash)) return null;
        if (!StrictJson.TryString(e, "signature_b64", out var signature) || !IsBase64(signature!)) return null;
        return new SignedSeal(payload, hash!, signature!);
    }

    public static bool IsBase64(string value) =>
        value.Length is > 0 and <= 200 && value.All(c => char.IsAsciiLetterOrDigit(c) || c is '+' or '/' or '=')
        && Convert.TryFromBase64String(value, new byte[200], out _);

    /// <summary>One ledger line (without the trailing newline). The payload is stored in canonical form.</summary>
    public byte[] ToLine() => Encoding.ASCII.GetBytes(
        $"{{\"payload\":{Encoding.ASCII.GetString(Payload.Canonical())},\"record_hash\":\"{RecordHash}\",\"signature_b64\":\"{SignatureB64}\"}}");
}
