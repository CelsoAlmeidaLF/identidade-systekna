using System.Security.Cryptography;
using System.Text;

namespace Stk.Guardian.Application;

/// <summary>BIP-39 phrases of 12 English words: 128 random bits plus 4 bits of checksum.</summary>
public static class RecoveryWords
{
    public const int Count = 12;
    private const int MaxPhraseLength = 256;
    private static readonly string[] Words = Load();
    private static readonly Dictionary<string, int> Index =
        Words.Select((word, i) => (word, i)).ToDictionary(p => p.word, p => p.i, StringComparer.Ordinal);

    public static string[] Generate() => FromEntropy(RandomNumberGenerator.GetBytes(16));

    public static string[] FromEntropy(ReadOnlySpan<byte> entropy)
    {
        if (entropy.Length != 16) throw new ArgumentException("128 bits expected.", nameof(entropy));
        Span<byte> bits = stackalloc byte[17];
        entropy.CopyTo(bits);
        bits[16] = (byte)(SHA256.HashData(entropy)[0] & 0xF0);
        var words = new string[Count];
        for (var i = 0; i < Count; i++)
        {
            var value = 0;
            for (var bit = i * 11; bit < (i + 1) * 11; bit++)
                value = (value << 1) | ((bits[bit / 8] >> (7 - bit % 8)) & 1);
            words[i] = Words[value];
        }
        return words;
    }

    /// <summary>
    /// The canonical phrase (lower case, one space between words), or null when the text is not a valid
    /// 12-word phrase. It only checks the public rules of BIP-39, so it reveals nothing about any account.
    /// </summary>
    public static string? Normalize(string? text)
    {
        if (text is null || text.Length > MaxPhraseLength) return null;
        var words = text.ToLowerInvariant().Split((char[]?)null, StringSplitOptions.RemoveEmptyEntries);
        if (words.Length != Count) return null;
        var bits = new byte[17];
        for (var i = 0; i < Count; i++)
        {
            if (!Index.TryGetValue(words[i], out var value)) return null;
            for (var bit = 0; bit < 11; bit++)
                if ((value >> (10 - bit) & 1) != 0) bits[(i * 11 + bit) / 8] |= (byte)(0x80 >> ((i * 11 + bit) % 8));
        }
        return (SHA256.HashData(bits.AsSpan(0, 16))[0] & 0xF0) == bits[16] ? string.Join(' ', words) : null;
    }

    private static string[] Load()
    {
        using var stream = typeof(RecoveryWords).Assembly.GetManifestResourceStream("Stk.Guardian.Bip39.english.txt")!;
        using var reader = new StreamReader(stream, Encoding.ASCII);
        var words = reader.ReadToEnd().Split('\n', StringSplitOptions.RemoveEmptyEntries | StringSplitOptions.TrimEntries);
        return words.Length == 2048 ? words : throw new InvalidOperationException("Lista BIP-39 incompleta.");
    }
}
