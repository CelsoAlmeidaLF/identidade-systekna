using System.Text.Json;
using System.Text.Json.Serialization;

namespace Stk.Guardian.Domain;

/// <summary>Version 1 seal (read only). Property order defines the bytes that were hashed.</summary>
public sealed record SealV1(
    [property: JsonPropertyName("schema")] string Schema,
    [property: JsonPropertyName("protocol_id")] string ProtocolId,
    [property: JsonPropertyName("guardian_service_id")] string GuardianServiceId,
    [property: JsonPropertyName("guardian_did")] string GuardianDid,
    [property: JsonPropertyName("algorithm")] string Algorithm,
    [property: JsonPropertyName("envelope_sha256")] string EnvelopeSha256,
    [property: JsonPropertyName("client_did")] string? ClientDid,
    [property: JsonPropertyName("vc_sha256")] string? VcSha256,
    [property: JsonPropertyName("certificate_sha256")] string? CertificateSha256,
    [property: JsonPropertyName("issued_at_utc")] string IssuedAtUtc,
    [property: JsonPropertyName("nonce")] string Nonce,
    [property: JsonPropertyName("ledger_sequence")] long LedgerSequence,
    [property: JsonPropertyName("previous_ledger_hash")] string PreviousLedgerHash,
    [property: JsonPropertyName("record_hash")] string RecordHash,
    [property: JsonPropertyName("signature_b64")] string SignatureB64)
{
    public const string SchemaV1 = "stk.vps-guardian.seal.v1";

    public string ComputeHash() => Formats.Sha256Hex(JsonSerializer.SerializeToUtf8Bytes(new
    {
        schema = Schema, protocol_id = ProtocolId, guardian_service_id = GuardianServiceId,
        guardian_did = GuardianDid, algorithm = Algorithm, envelope_sha256 = EnvelopeSha256,
        client_did = ClientDid, vc_sha256 = VcSha256, certificate_sha256 = CertificateSha256,
        issued_at_utc = IssuedAtUtc, nonce = Nonce, ledger_sequence = LedgerSequence,
        previous_ledger_hash = PreviousLedgerHash,
    }));

    public static SealV1? Parse(JsonElement e)
    {
        if (!StrictJson.HasOnly(e, "schema", "protocol_id", "guardian_service_id", "guardian_did", "algorithm",
                "envelope_sha256", "client_did", "vc_sha256", "certificate_sha256", "issued_at_utc", "nonce",
                "ledger_sequence", "previous_ledger_hash", "record_hash", "signature_b64")) return null;
        if (!e.TryGetProperty("ledger_sequence", out var s) || s.ValueKind != JsonValueKind.Number
            || !s.TryGetInt64(out var sequence)) return null;

        var ok = true;
        string? Text(string name, bool optional = false)
        {
            if (!StrictJson.TryString(e, name, out var value, optional) || value?.Length > 512) ok = false;
            return value;
        }
        var seal = new SealV1(Text("schema")!, Text("protocol_id")!, Text("guardian_service_id")!, Text("guardian_did")!,
            Text("algorithm")!, Text("envelope_sha256")!, Text("client_did", true), Text("vc_sha256", true),
            Text("certificate_sha256", true), Text("issued_at_utc")!, Text("nonce")!, sequence,
            Text("previous_ledger_hash")!, Text("record_hash")!, Text("signature_b64")!);
        return ok && seal.Schema == SchemaV1 ? seal : null;
    }
}

public sealed record HistoryV1(IReadOnlyList<SealV1> Items, bool RecordHashOk, bool ChainOk)
{
    public static readonly HistoryV1 Empty = new([], true, true);

    /// <summary>Each line is the v1 ledger record {sequence, recorded_at_utc, record_hash, previous_hash, seal}.</summary>
    public static HistoryV1 FromLines(IEnumerable<ReadOnlyMemory<byte>> lines)
    {
        var items = new List<SealV1>();
        bool hashOk = true, chainOk = true;
        var previous = Formats.ZeroHash;
        foreach (var line in lines)
        {
            if (!StrictJson.TryParse(line, out var root) || !root.TryGetProperty("seal", out var e)
                || SealV1.Parse(e) is not { } seal)
            {
                hashOk = chainOk = false;
                continue;
            }
            hashOk &= seal.ComputeHash() == seal.RecordHash;
            chainOk &= seal.PreviousLedgerHash == previous && seal.LedgerSequence == items.Count + 1
                && Matches(root, seal);
            previous = seal.RecordHash;
            items.Add(seal);
        }
        return new HistoryV1(items, hashOk, chainOk);
    }

    // The envelope of the line repeats sequence and hashes; they must agree with the seal.
    private static bool Matches(JsonElement root, SealV1 seal) =>
        root.TryGetProperty("sequence", out var s) && s.ValueKind == JsonValueKind.Number
        && s.TryGetInt64(out var sequence) && sequence == seal.LedgerSequence
        && StrictJson.TryString(root, "record_hash", out var hash) && hash == seal.RecordHash
        && StrictJson.TryString(root, "previous_hash", out var previous) && previous == seal.PreviousLedgerHash;
}
