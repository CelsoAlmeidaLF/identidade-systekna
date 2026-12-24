using System.Buffers.Binary;
using System.Globalization;
using System.Security.Cryptography;
using System.Text;

namespace Stk.Guardian.Application;

/// <summary>RFC 6238 (RFC 4226 truncation). Authenticator apps use SHA-1, 6 digits, 30 s.</summary>
public static class Totp
{
    public const int PeriodSeconds = 30;

    public static long Step(DateTimeOffset at) => at.ToUnixTimeSeconds() / PeriodSeconds;

    public static string Code(byte[] secret, long step, int digits = 6, HashAlgorithmName? algorithm = null)
    {
        Span<byte> counter = stackalloc byte[8];
        BinaryPrimitives.WriteInt64BigEndian(counter, step);
        using var hmac = IncrementalHash.CreateHMAC(algorithm ?? HashAlgorithmName.SHA1, secret);
        hmac.AppendData(counter);
        var mac = hmac.GetHashAndReset();
        var offset = mac[^1] & 0x0F;
        var value = BinaryPrimitives.ReadInt32BigEndian(mac.AsSpan(offset, 4)) & 0x7FFFFFFF;
        return (value % (int)Math.Pow(10, digits)).ToString(CultureInfo.InvariantCulture).PadLeft(digits, '0');
    }

    /// <summary>Accepts the previous, current or next step, but never one already used.</summary>
    public static long? Match(byte[] secret, string code, DateTimeOffset now, long lastUsedStep)
    {
        long? matched = null;
        var presented = Encoding.UTF8.GetBytes(code);
        for (var delta = -1; delta <= 1; delta++)
        {
            var step = Step(now) + delta;
            if (CryptographicOperations.FixedTimeEquals(Encoding.ASCII.GetBytes(Code(secret, step)), presented)
                && step > lastUsedStep)
                matched ??= step;
        }
        return matched;
    }

    public static string Base32(byte[] data)
    {
        const string alphabet = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567";
        var text = new StringBuilder();
        int buffer = 0, bits = 0;
        foreach (var value in data)
        {
            buffer = ((buffer << 8) | value) & 0xFFFF;
            for (bits += 8; bits >= 5; bits -= 5) text.Append(alphabet[(buffer >> (bits - 5)) & 31]);
        }
        if (bits > 0) text.Append(alphabet[(buffer << (5 - bits)) & 31]);
        return text.ToString();
    }
}
