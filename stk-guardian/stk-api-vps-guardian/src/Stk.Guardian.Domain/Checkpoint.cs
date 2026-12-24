using System.Text.Json;

namespace Stk.Guardian.Domain;

public sealed record CheckpointPayload(
    string Schema, string LedgerId, long Sequence, string RecordHash, string KeyId, string CreatedAtUtc)
{
    public const string SchemaV1 = "stk.vps-guardian.checkpoint.v1";

    public byte[] Canonical() => CanonicalJson.Serialize(new Dictionary<string, object?>
    {
        ["schema"] = Schema, ["ledger_id"] = LedgerId, ["sequence"] = Sequence,
        ["record_hash"] = RecordHash, ["key_id"] = KeyId, ["created_at_utc"] = CreatedAtUtc,
    });
}

public sealed record Checkpoint(CheckpointPayload Payload, string SignatureB64)
{
    public static Checkpoint? Parse(JsonElement e)
    {
        if (!StrictJson.HasOnly(e, "payload", "signature_b64")) return null;
        if (!e.TryGetProperty("payload", out var p) || !StrictJson.HasOnly(p,
                "schema", "ledger_id", "sequence", "record_hash", "key_id", "created_at_utc")) return null;
        if (!StrictJson.TryString(e, "signature_b64", out var signature) || !SignedSeal.IsBase64(signature!)) return null;
        if (!StrictJson.TryString(p, "schema", out var schema) || schema != CheckpointPayload.SchemaV1) return null;
        if (!StrictJson.TryString(p, "ledger_id", out var ledger) || !Formats.IsPrintable(ledger, 64)) return null;
        if (!p.TryGetProperty("sequence", out var s) || s.ValueKind != JsonValueKind.Number
            || !s.TryGetInt64(out var sequence) || sequence < 0 || sequence > CanonicalJson.MaxInteger) return null;
        if (!StrictJson.TryString(p, "record_hash", out var hash) || !Formats.IsHash(hash)) return null;
        if (!StrictJson.TryString(p, "key_id", out var keyId) || !Formats.IsPrintable(keyId, 80)) return null;
        if (!StrictJson.TryString(p, "created_at_utc", out var created) || !Formats.TryTimestamp(created, out _)) return null;
        return new Checkpoint(new CheckpointPayload(schema!, ledger!, sequence, hash!, keyId!, created!), signature!);
    }

    /// <summary>Signed by the key of that sequence or by a later (authorized) one, over this ledger.</summary>
    public bool IsAuthentic(Keyring keyring)
    {
        if (Payload.LedgerId != keyring.LedgerId) return false;
        var index = keyring.IndexOf(Payload.KeyId);
        if (index < 0 || (Payload.Sequence > 0 && index < keyring.IndexForSequence(Payload.Sequence))) return false;
        using var key = KeyMath.Load(keyring.Keys[index].PublicKeyPem);
        return KeyMath.Verify(key, Payload.Canonical(), SignatureB64);
    }
}

public enum CheckpointState { Present, Missing, NotConfigured, Invalid }

public sealed record CheckpointRead(CheckpointState State, Checkpoint? Value = null);
