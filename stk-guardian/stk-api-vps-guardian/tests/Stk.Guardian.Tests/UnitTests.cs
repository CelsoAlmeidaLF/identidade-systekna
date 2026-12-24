using System.Security.Cryptography;
using System.Text;
using Stk.Guardian.Application;
using Stk.Guardian.Domain;
using Stk.Guardian.Infrastructure;

namespace Stk.Guardian.Tests;

public class UnitTests
{
    // RFC 6238, appendix B.
    [Theory]
    [InlineData(59L, "94287082", "46119246", "90693936")]
    [InlineData(1111111109L, "07081804", "68084774", "25091201")]
    [InlineData(1111111111L, "14050471", "67062674", "99943326")]
    [InlineData(1234567890L, "89005924", "91819424", "93441116")]
    [InlineData(2000000000L, "69279037", "90698825", "38618901")]
    [InlineData(20000000000L, "65353130", "77737706", "47863826")]
    public void Totp_matches_the_rfc_vectors(long time, string sha1, string sha256, string sha512)
    {
        static byte[] Seed(int length) =>
            Encoding.ASCII.GetBytes(string.Concat(Enumerable.Repeat("1234567890", 7))[..length]);
        var step = time / 30;
        Assert.Equal(sha1, Totp.Code(Seed(20), step, 8));
        Assert.Equal(sha256, Totp.Code(Seed(32), step, 8, HashAlgorithmName.SHA256));
        Assert.Equal(sha512, Totp.Code(Seed(64), step, 8, HashAlgorithmName.SHA512));
    }

    [Fact]
    public void Totp_window_and_reuse()
    {
        var secret = RandomNumberGenerator.GetBytes(20);
        var now = DateTimeOffset.UtcNow;
        var step = Totp.Step(now);
        foreach (var delta in new[] { -1, 0, 1 })
            Assert.Equal(step + delta, Totp.Match(secret, Totp.Code(secret, step + delta), now, 0));
        Assert.Null(Totp.Match(secret, Totp.Code(secret, step), now, step));
        Assert.Null(Totp.Match(secret, "ááá", now, 0));
        Assert.Equal("MZXW6YTBOI", Totp.Base32("foobar"u8.ToArray()));
    }

    [Fact]
    public void Canonical_form_sorts_keys_and_refuses_other_types()
    {
        var bytes = CanonicalJson.Serialize(new Dictionary<string, object?> { ["b"] = 2L, ["a"] = "x\"\\+/", ["c"] = null });
        Assert.Equal("""{"a":"x\"\\+/","b":2,"c":null}""", Encoding.ASCII.GetString(bytes));
        foreach (var bad in new object[] { 1.5, 1, true, -1L, CanonicalJson.MaxInteger + 1, "á", "\n" })
            Assert.Throws<ArgumentException>(() => CanonicalJson.Serialize(new Dictionary<string, object?> { ["a"] = bad }));
    }

    [Fact]
    public void Strict_json_refuses_duplicates_and_non_objects()
    {
        Assert.False(StrictJson.TryParse("""{"a":1,"a":2}"""u8.ToArray(), out _));
        Assert.False(StrictJson.TryParse("[1]"u8.ToArray(), out _));
        Assert.False(StrictJson.TryParse("{"u8.ToArray(), out _));
        Assert.True(StrictJson.TryParse("""{"a":"\ud800"}"""u8.ToArray(), out var root));
        Assert.False(StrictJson.TryString(root, "a", out _));
    }

    [Fact]
    public void Did_key_round_trips_and_rejects_other_forms()
    {
        var key = RandomNumberGenerator.GetBytes(32);
        var did = DidKey.Encode(key);
        Assert.StartsWith("did:key:z6Mk", did);
        Assert.True(DidKey.TryGetPublicKey(did, out var back));
        Assert.Equal(key, back);
        foreach (var bad in new[] { null, "did:web:x", "did:key:z6Mk", did + "0", did + new string('1', 200), "did:key:z6MkI" })
            Assert.False(DidKey.TryGetPublicKey(bad, out _));
    }

    [Fact]
    public void Password_hash_and_secret_protection()
    {
        var hasher = new Pbkdf2PasswordHasher();
        var hash = hasher.Hash("uma senha de teste");
        Assert.StartsWith("pbkdf2-sha512$210000$", hash);
        Assert.True(hasher.Verify("uma senha de teste", hash));
        Assert.False(hasher.Verify("outra", hash));
        Assert.False(hasher.Verify("outra", null));

        var secrets = new MapSecrets { ["STK_GUARDIAN_DATA_KEY"] = Convert.ToBase64String(RandomNumberGenerator.GetBytes(32)) };
        var protector = new AesGcmSecretProtector(secrets);
        var sealedValue = protector.Protect([1, 2, 3], "conta-a");
        Assert.Equal([1, 2, 3], protector.Unprotect(sealedValue, "conta-a"));
        Assert.Null(protector.Unprotect(sealedValue, "conta-b"));
        Assert.Null(protector.Unprotect("???", "conta-a"));
        secrets["STK_GUARDIAN_DATA_KEY"] = "curta";
        Assert.Throws<InvalidOperationException>(() => protector.Protect([1], "x"));
    }

    [Fact]
    public void Ed25519_refuses_wrong_sizes_and_low_order_keys()
    {
        var verifier = new BouncyEd25519Verifier();
        Assert.False(verifier.Verify(new byte[31], [1], new byte[64]));
        var identity = new byte[32];
        identity[0] = 1;
        var forged = new byte[64];
        forged[0] = 1;
        Assert.False(verifier.Verify(identity, [1, 2, 3], forged));
    }

    [Fact]
    public void Limiter_slides_releases_and_stays_bounded()
    {
        var clock = new FakeClock();
        var limiter = new SlidingWindowLimiter(clock, 2, TimeSpan.FromMinutes(1));
        Assert.Null(limiter.TryAcquire("a"));
        clock.Advance(TimeSpan.FromSeconds(30));
        Assert.Null(limiter.TryAcquire("a"));
        Assert.Equal(30, limiter.TryAcquire("a"));
        limiter.Release("a");
        Assert.Null(limiter.Check("a"));
        limiter.Reset("a");
        for (var i = 0; i < 25_000; i++) Assert.Null(limiter.TryAcquire("k" + i));
    }
}
