using System.Security.Cryptography;

namespace Stk.Guardian.Domain;

public sealed record KeyEntry(
    string KeyId, string PublicKeyPem, long ValidFromSequence, string? AuthorizedBy, string? AuthorizationB64);

public sealed record Keyring(string LedgerId, string CreatedAtUtc, IReadOnlyList<KeyEntry> Keys)
{
    public const string AuthorizationSchema = "stk.vps-guardian.key-authorization.v1";

    public KeyEntry Active => Keys[^1];

    /// <summary>Index of the key that must sign the given record sequence.</summary>
    public int IndexForSequence(long sequence)
    {
        for (var i = Keys.Count - 1; i >= 0; i--)
            if (Keys[i].ValidFromSequence <= sequence) return i;
        return -1;
    }

    public int IndexOf(string keyId)
    {
        for (var i = 0; i < Keys.Count; i++)
            if (Keys[i].KeyId == keyId) return i;
        return -1;
    }

    public static byte[] AuthorizationMessage(string ledgerId, string newKeyId, string previousKeyId, long validFrom) =>
        CanonicalJson.Serialize(new Dictionary<string, object?>
        {
            ["schema"] = AuthorizationSchema, ["ledger_id"] = ledgerId, ["new_key_id"] = newKeyId,
            ["previous_key_id"] = previousKeyId, ["valid_from_sequence"] = validFrom,
        });

    /// <summary>Checks ids, ordering and that each key was authorized by the previous one.</summary>
    public bool IsValid(string? pinnedRootKeyId = null)
    {
        if (Keys is not { Count: > 0 } || !Guid.TryParseExact(LedgerId, "D", out _)) return false;
        if (!string.IsNullOrEmpty(pinnedRootKeyId) && Keys[0]?.KeyId != pinnedRootKeyId) return false;
        var seen = new HashSet<string>();
        for (var i = 0; i < Keys.Count; i++)
        {
            var key = Keys[i];
            if (key?.KeyId is null || key.PublicKeyPem is null || !seen.Add(key.KeyId)) return false;
            if (!KeyMath.TryKeyId(key.PublicKeyPem, out var id) || id != key.KeyId) return false;
            if (i == 0)
            {
                if (key.AuthorizedBy is not null || key.AuthorizationB64 is not null || key.ValidFromSequence != 1) return false;
                continue;
            }
            var previous = Keys[i - 1];
            if (key.AuthorizedBy != previous.KeyId || key.AuthorizationB64 is null
                || key.ValidFromSequence < previous.ValidFromSequence
                || key.ValidFromSequence > CanonicalJson.MaxInteger) return false;
            using var signer = KeyMath.Load(previous.PublicKeyPem);
            if (!KeyMath.Verify(signer, AuthorizationMessage(LedgerId, key.KeyId, previous.KeyId, key.ValidFromSequence),
                    key.AuthorizationB64)) return false;
        }
        return true;
    }
}

public static class KeyMath
{
    public static string KeyId(ECDsa key) => "p256-" + Formats.Sha256Hex(key.ExportSubjectPublicKeyInfo());

    public static ECDsa Load(string publicKeyPem)
    {
        var key = ECDsa.Create();
        key.ImportFromPem(publicKeyPem);
        return key;
    }

    public static bool TryKeyId(string publicKeyPem, out string keyId)
    {
        keyId = "";
        // A private key must never be accepted where a public key is expected.
        if (publicKeyPem.Contains("PRIVATE", StringComparison.Ordinal)) return false;
        try
        {
            using var key = Load(publicKeyPem);
            if (key.ExportParameters(false).Curve.Oid.Value != ECCurve.NamedCurves.nistP256.Oid.Value) return false;
            keyId = KeyId(key);
            return true;
        }
        catch (Exception e) when (e is CryptographicException or ArgumentException) { return false; }
    }

    public static bool Verify(ECDsa key, byte[] data, string signatureB64)
    {
        try
        {
            return key.VerifyData(data, Convert.FromBase64String(signatureB64), HashAlgorithmName.SHA256,
                DSASignatureFormat.Rfc3279DerSequence);
        }
        catch (Exception e) when (e is FormatException or CryptographicException) { return false; }
    }
}
