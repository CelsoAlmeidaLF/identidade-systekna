using System.Buffers.Text;
using System.Security.Cryptography;
using System.Text.Json;
using System.Text.Json.Serialization;
using Stk.Guardian.Domain;

namespace Stk.Api.VpsGuardian.Http;

public sealed record PublicJwk(string Kty, string Crv, string X, string Y);
public sealed record VerificationMethod(string Id, string Type, string Controller, PublicJwk PublicKeyJwk);
public sealed record DidDocument(
    [property: JsonPropertyName("@context")] string[] Context, string Id,
    [property: JsonPropertyName("verificationMethod")] VerificationMethod[] VerificationMethod,
    [property: JsonPropertyName("assertionMethod")] string[] AssertionMethod)
{
    // DID documents use camelCase names, unlike the rest of the API.
    public static readonly JsonSerializerOptions Json = new() { PropertyNamingPolicy = JsonNamingPolicy.CamelCase };

    /// <summary>
    /// Null unless the configured DID is the did:web of this address and there is a keyring. Retired keys stay
    /// listed, because the seals they signed remain valid.
    /// </summary>
    public static DidDocument? Build(string did, string authority, Keyring? keyring)
    {
        if (keyring is null || authority.Length == 0 || did != "did:web:" + authority.Replace(":", "%3A"))
            return null;
        var methods = keyring.Keys.Select(entry =>
        {
            using var key = KeyMath.Load(entry.PublicKeyPem);
            var point = key.ExportParameters(includePrivateParameters: false).Q;
            return new VerificationMethod($"{did}#{entry.KeyId}", "JsonWebKey2020", did, new PublicJwk(
                "EC", "P-256", Base64Url.EncodeToString(point.X), Base64Url.EncodeToString(point.Y)));
        }).ToArray();
        return new DidDocument(
            ["https://www.w3.org/ns/did/v1", "https://w3id.org/security/suites/jws-2020/v1"], did, methods,
            [.. methods.Select(m => m.Id)]);
    }
}
