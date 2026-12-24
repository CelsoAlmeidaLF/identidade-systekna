using System.Globalization;
using System.Security.Cryptography;
using System.Text;
using System.Text.RegularExpressions;

namespace Stk.Guardian.Domain;

/// <summary>RFC 8785 subset: flat object, printable ASCII strings, integers 0..2^53-1 and null.</summary>
public static class CanonicalJson
{
    public const long MaxInteger = (1L << 53) - 1;

    public static byte[] Serialize(IEnumerable<KeyValuePair<string, object?>> fields)
    {
        var sorted = new SortedDictionary<string, object?>(StringComparer.Ordinal);
        foreach (var field in fields) sorted.Add(field.Key, field.Value);

        var json = new StringBuilder("{");
        foreach (var (name, value) in sorted)
        {
            if (json.Length > 1) json.Append(',');
            AppendString(json, name);
            json.Append(':');
            switch (value)
            {
                case null: json.Append("null"); break;
                case string text: AppendString(json, text); break;
                case long number when number is >= 0 and <= MaxInteger:
                    json.Append(number.ToString(CultureInfo.InvariantCulture)); break;
                default: throw new ArgumentException("Value type not allowed in canonical form.");
            }
        }
        return Encoding.ASCII.GetBytes(json.Append('}').ToString());
    }

    private static void AppendString(StringBuilder json, string text)
    {
        json.Append('"');
        foreach (var c in text)
        {
            if (c is < ' ' or > '~') throw new ArgumentException("Only printable ASCII is allowed.");
            if (c is '"' or '\\') json.Append('\\');
            json.Append(c);
        }
        json.Append('"');
    }
}

public static partial class Formats
{
    public static readonly string ZeroHash = new('0', 64);
    public const string TimestampFormat = "yyyy-MM-dd'T'HH:mm:ss.fff'Z'";

    public static string Timestamp(DateTimeOffset value) =>
        value.UtcDateTime.ToString(TimestampFormat, CultureInfo.InvariantCulture);

    public static bool TryTimestamp(string? value, out DateTimeOffset parsed) =>
        DateTimeOffset.TryParseExact(value, TimestampFormat, CultureInfo.InvariantCulture,
            DateTimeStyles.AssumeUniversal | DateTimeStyles.AdjustToUniversal, out parsed);

    public static string Sha256Hex(byte[] data) => Convert.ToHexStringLower(SHA256.HashData(data));

    public static bool IsHash(string? value) => value is not null && HashPattern().IsMatch(value);
    public static bool IsNonce(string? value) => value is not null && NoncePattern().IsMatch(value);
    public static bool IsProtocolId(string? value) => value is not null && ProtocolPattern().IsMatch(value);
    public static bool IsPrintable(string? value, int max) =>
        value is { Length: > 0 } && value.Length <= max && value.All(c => c is >= ' ' and <= '~');

    [GeneratedRegex(@"\A[0-9a-f]{64}\z")] private static partial Regex HashPattern();
    [GeneratedRegex(@"\A[A-Za-z0-9_-]{16,128}\z")] private static partial Regex NoncePattern();
    [GeneratedRegex(@"\AVG-[0-9]{8}-[0-9A-F]{32}\z")] private static partial Regex ProtocolPattern();
}
