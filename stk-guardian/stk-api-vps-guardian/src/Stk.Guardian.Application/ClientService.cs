using System.Globalization;
using System.Security.Cryptography;
using System.Text;
using Stk.Guardian.Domain;

namespace Stk.Guardian.Application;

/// <summary>Per-client credentials. Only the SHA-256 of the 256-bit secret is stored.</summary>
public sealed class ClientService(IClientStore store, IClock clock)
{
    private static readonly TimeSpan LastUsedPrecision = TimeSpan.FromMinutes(1);
    private readonly object _sync = new();
    private List<ClientRecord>? _cache;
    /// <summary>Revoked here (and refused) but not yet confirmed as written.</summary>
    private readonly HashSet<string> _pending = new(StringComparer.Ordinal);

    private List<ClientRecord> Clients => _cache ??= [.. store.Read()];

    public const string RevocationPendingStatus = "revocation_pending";

    public IReadOnlyList<ClientRecord> List()
    {
        lock (_sync)
            return [.. Clients.Select(c => _pending.Contains(c.CredentialId)
                ? c with { Status = RevocationPendingStatus } : c)];
    }

    public bool HasPendingRevocations { get { lock (_sync) return _pending.Count > 0; } }

    /// <summary>Writes again the revocations still pending; returns them, or throws while it cannot.</summary>
    public IReadOnlyList<string> WritePendingRevocations()
    {
        lock (_sync)
        {
            if (_pending.Count == 0) return [];
            string[] written = [.. _pending];
            Save(Clients);
            return written;
        }
    }

    public int ActiveCount() { lock (_sync) return Clients.Count(c => c.Status == "active"); }

    public (ClientRecord Client, string Credential) Create(string? name, string? clientDid)
    {
        name = name?.Trim();
        if (name is not { Length: >= 1 and <= 100 } || name.Any(IsInvisible))
            throw GuardianException.Invalid("name deve ter de 1 a 100 caracteres visíveis.");
        if (!DidKey.TryGetPublicKey(clientDid, out _))
            throw GuardianException.Invalid("client_did deve ser um did:key Ed25519 (z6Mk...).");

        var id = Convert.ToHexStringLower(RandomNumberGenerator.GetBytes(8));
        var secret = Convert.ToHexStringLower(RandomNumberGenerator.GetBytes(32));
        var record = new ClientRecord(id, name, clientDid!, Hash(secret), "active",
            Formats.Timestamp(clock.UtcNow), null, null);
        lock (_sync)
        {
            if (Clients.Count >= 1000) throw GuardianException.Invalid("Limite de credenciais atingido.");
            Save([.. Clients, record]);
        }
        return (record, $"stkg_{id}_{secret}");
    }

    // Control, direction-override and line separator characters could disguise a name in the panel or the logs.
    private static bool IsInvisible(char c) => char.GetUnicodeCategory(c) is UnicodeCategory.Control
        or UnicodeCategory.Format or UnicodeCategory.LineSeparator or UnicodeCategory.ParagraphSeparator;

    public ClientRecord Revoke(string credentialId)
    {
        lock (_sync)
        {
            var index = Clients.FindIndex(c => c.CredentialId == credentialId);
            if (index < 0) throw GuardianException.NotFound();
            if (Clients[index].Status != "revoked")
            {
                var updated = Clients.ToList();
                updated[index] = updated[index] with
                {
                    Status = "revoked", RevokedAtUtc = Formats.Timestamp(clock.UtcNow),
                };
                // Block in memory first: a failed write must not leave the credential usable.
                _cache = updated;
                _pending.Add(credentialId);
            }
            // Memory alone is never reported as success: asking again writes again.
            if (_pending.Contains(credentialId))
            {
                try { Save(Clients); }
                catch (Exception e) when (e is IOException or UnauthorizedAccessException)
                {
                    throw GuardianException.RevocationPending(e);
                }
            }
            return Clients[index];
        }
    }

    /// <summary>Returns the active client of a "stkg_id_secret" bearer value, or null.</summary>
    public ClientRecord? Authenticate(string? bearer)
    {
        var parts = bearer?.Length <= 128 ? bearer.Split('_') : null;
        if (parts is not ["stkg", var id, var secret]) return null;
        var presented = Encoding.ASCII.GetBytes(Hash(secret));
        lock (_sync)
        {
            var index = Clients.FindIndex(c => c.CredentialId == id);
            var expected = Encoding.ASCII.GetBytes(index < 0 ? Formats.ZeroHash : Clients[index].SecretSha256);
            if (!CryptographicOperations.FixedTimeEquals(presented, expected) || index < 0
                || Clients[index].Status != "active")
                return null;

            var now = clock.UtcNow;
            var client = Clients[index];
            if (!Formats.TryTimestamp(client.LastUsedAtUtc, out var last) || now - last >= LastUsedPrecision)
            {
                client = client with { LastUsedAtUtc = Formats.Timestamp(now) };
                var updated = Clients.ToList();
                updated[index] = client;
                Save(updated);
            }
            return client;
        }
    }

    private void Save(List<ClientRecord> updated)
    {
        store.Write(updated);
        _cache = updated;
        // The whole list was written, revocations included.
        _pending.Clear();
    }

    private static string Hash(string secret) => Formats.Sha256Hex(Encoding.UTF8.GetBytes(secret));
}
