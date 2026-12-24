using System.Numerics;

namespace Stk.Guardian.Domain;

/// <summary>did:key of an Ed25519 public key: base58btc(0xED 0x01 || 32 bytes), prefixed by "z".</summary>
public static class DidKey
{
    private const string Alphabet = "123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz";
    private const string Prefix = "did:key:z";

    public static bool TryGetPublicKey(string? did, out byte[] publicKey)
    {
        publicKey = [];
        if (did is null || did.Length > 128 || !did.StartsWith("did:key:z6Mk", StringComparison.Ordinal)) return false;
        var number = BigInteger.Zero;
        foreach (var c in did.AsSpan(Prefix.Length))
        {
            var digit = Alphabet.IndexOf(c);
            if (digit < 0) return false;
            number = number * 58 + digit;
        }
        var bytes = number.ToByteArray(isUnsigned: true, isBigEndian: true);
        if (bytes.Length != 34 || bytes[0] != 0xED || bytes[1] != 0x01) return false;
        publicKey = bytes[2..];
        return true;
    }

    public static string Encode(byte[] publicKey)
    {
        var number = new BigInteger([0xED, 0x01, .. publicKey], isUnsigned: true, isBigEndian: true);
        var text = "";
        while (number > 0)
        {
            text = Alphabet[(int)(number % 58)] + text;
            number /= 58;
        }
        return Prefix + text;
    }
}
