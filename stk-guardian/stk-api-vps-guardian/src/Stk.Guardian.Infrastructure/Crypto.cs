using System.Security.Cryptography;
using System.Text;
using Org.BouncyCastle.Math.EC.Rfc8032;
using Stk.Guardian.Application;
using Stk.Guardian.Domain;

namespace Stk.Guardian.Infrastructure;

public sealed class SystemClock : IClock
{
    public DateTimeOffset UtcNow => DateTimeOffset.UtcNow;
}

/// <summary>
/// Environment variables. NAME_FILE points to a file with the value (Docker secrets), so that the secret
/// itself does not appear in the environment of the container.
/// </summary>
public sealed class EnvironmentSecrets : ISecretSource
{
    public const string FileSuffix = "_FILE";

    public string? Get(string name)
    {
        var value = Environment.GetEnvironmentVariable(name);
        var path = Environment.GetEnvironmentVariable(name + FileSuffix);
        if (string.IsNullOrEmpty(path)) return value;
        if (value is not null) throw new InvalidOperationException($"Defina {name} ou {name}{FileSuffix}, não os dois.");
        try
        {
            if (new FileInfo(path) is not { Exists: true, Length: <= 4096 })
                throw new InvalidOperationException($"{name}{FileSuffix}: arquivo ausente ou grande demais.");
            // Editors and shell redirections add a final line break that is not part of the secret.
            return File.ReadAllText(path).TrimEnd('\r', '\n');
        }
        catch (Exception e) when (e is IOException or UnauthorizedAccessException)
        {
            throw new InvalidOperationException($"{name}{FileSuffix}: não foi possível ler o arquivo.");
        }
    }
}

/// <summary>ECDSA P-256 key from an encrypted PKCS#8 PEM file.</summary>
public sealed class PemGuardianSigner : IGuardianSigner
{
    private readonly ECDsa _key;
    private readonly object _sync = new();

    private PemGuardianSigner(ECDsa key)
    {
        _key = key;
        KeyId = KeyMath.KeyId(key);
        PublicKeyPem = key.ExportSubjectPublicKeyInfoPem();
    }

    public string KeyId { get; }
    public string PublicKeyPem { get; }

    public byte[] Sign(byte[] data)
    {
        lock (_sync) return _key.SignData(data, HashAlgorithmName.SHA256, DSASignatureFormat.Rfc3279DerSequence);
    }

    public static PemGuardianSigner Load(string? path, string? password)
    {
        if (string.IsNullOrWhiteSpace(path) || password is not { Length: >= 12 })
            throw new InvalidOperationException("Informe o caminho do PEM cifrado e a senha (mínimo 12) no ambiente.");
        if (!File.Exists(path))
            throw new InvalidOperationException("Chave do Guardian ausente; não há geração automática.");
        var pem = File.ReadAllText(path);
        if (!pem.Contains("BEGIN ENCRYPTED PRIVATE KEY", StringComparison.Ordinal))
            throw new InvalidOperationException("O PEM do Guardian deve estar cifrado.");
        var key = ECDsa.Create();
        try
        {
            key.ImportFromEncryptedPem(pem, password);
            if (key.ExportParameters(false).Curve.Oid.Value != ECCurve.NamedCurves.nistP256.Oid.Value)
                throw new InvalidOperationException("A chave do Guardian deve ser P-256.");
            return new PemGuardianSigner(key);
        }
        catch (Exception e)
        {
            key.Dispose();
            if (e is InvalidOperationException) throw;
            throw new InvalidOperationException("Não foi possível abrir a chave do Guardian.");
        }
    }
}

/// <summary>Loads the key once; a failure keeps the service up with emission blocked.</summary>
public sealed class PemSignerProvider(string? path, ISecretSource secrets) : ISignerProvider
{
    private readonly Lazy<IGuardianSigner?> _signer = new(() =>
    {
        try { return PemGuardianSigner.Load(path, secrets.Get("STK_GUARDIAN_KEY_PASSWORD")); }
        catch (Exception e) when (e is InvalidOperationException or IOException or UnauthorizedAccessException)
        {
            return null;
        }
    });

    public IGuardianSigner? Current => _signer.Value;
}

public sealed class BouncyEd25519Verifier : IEd25519Verifier
{
    public bool Verify(byte[] publicKey, byte[] data, byte[] signature)
    {
        if (publicKey.Length != Ed25519.PublicKeySize || signature.Length != Ed25519.SignatureSize) return false;
        // Full validation rejects small-order public keys.
        return Ed25519.ValidatePublicKeyFull(publicKey, 0)
            && Ed25519.Verify(signature, 0, publicKey, 0, data, 0, data.Length);
    }
}

public sealed class Pbkdf2PasswordHasher : IPasswordHasher
{
    public const int Iterations = 210_000;
    private const string Scheme = "pbkdf2-sha512";
    private static readonly byte[] DummySalt = RandomNumberGenerator.GetBytes(16);
    // Bounds CPU use when many logins arrive at once.
    private readonly SemaphoreSlim _slots = new(Math.Max(2, Environment.ProcessorCount / 2));

    public string Hash(string password)
    {
        var salt = RandomNumberGenerator.GetBytes(16);
        return $"{Scheme}${Iterations}${Convert.ToBase64String(salt)}${Convert.ToBase64String(Derive(password, salt, Iterations))}";
    }

    public bool Verify(string password, string? hash)
    {
        var parts = hash?.Split('$');
        if (parts is not [Scheme, var count, var salt, var expected]
            || !int.TryParse(count, out var iterations) || iterations < Iterations)
        {
            _ = Derive(password, DummySalt, Iterations);
            return false;
        }
        return CryptographicOperations.FixedTimeEquals(
            Derive(password, Convert.FromBase64String(salt), iterations), Convert.FromBase64String(expected));
    }

    private byte[] Derive(string password, byte[] salt, int iterations)
    {
        _slots.Wait();
        try { return Rfc2898DeriveBytes.Pbkdf2(password, salt, iterations, HashAlgorithmName.SHA512, 64); }
        finally { _slots.Release(); }
    }
}

/// <summary>AES-256-GCM with the key from STK_GUARDIAN_DATA_KEY (Base64 of 32 bytes).</summary>
public sealed class AesGcmSecretProtector(ISecretSource secrets) : ISecretProtector
{
    public const string Variable = "STK_GUARDIAN_DATA_KEY";

    public static bool IsValidKey(string? value) =>
        value is not null && Convert.TryFromBase64String(value, new byte[64], out var length) && length == 32;

    public string Protect(byte[] secret, string context)
    {
        using var aes = new AesGcm(Key(), 16);
        var nonce = RandomNumberGenerator.GetBytes(12);
        var cipher = new byte[secret.Length];
        var tag = new byte[16];
        aes.Encrypt(nonce, secret, cipher, tag, Encoding.UTF8.GetBytes(context));
        return Convert.ToBase64String([.. nonce, .. tag, .. cipher]);
    }

    public byte[]? Unprotect(string protectedValue, string context)
    {
        try
        {
            var data = Convert.FromBase64String(protectedValue);
            if (data.Length < 28) return null;
            using var aes = new AesGcm(Key(), 16);
            var plain = new byte[data.Length - 28];
            aes.Decrypt(data.AsSpan(0, 12), data.AsSpan(28), data.AsSpan(12, 16), plain, Encoding.UTF8.GetBytes(context));
            return plain;
        }
        catch (Exception e) when (e is CryptographicException or FormatException) { return null; }
    }

    private byte[] Key()
    {
        var value = secrets.Get(Variable);
        if (!IsValidKey(value))
            throw new InvalidOperationException($"Defina {Variable} com 32 bytes em Base64.");
        return Convert.FromBase64String(value!);
    }
}
