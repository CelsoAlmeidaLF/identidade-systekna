using System.Security.Cryptography;
using System.Text;
using Stk.Guardian.Domain;

namespace Stk.Guardian.Application;

public sealed record AdminSession(
    string Username, string CsrfToken, string PasswordHash, string TotpSecretProtected, DateTimeOffset CreatedAt)
{
    public DateTimeOffset LastSeenAt { get; set; } = CreatedAt;
    /// <summary>Verifier of words shown to the operator and not yet confirmed as saved.</summary>
    public string? PendingWords { get; set; }
}

/// <summary>Server-side sessions: only the hash of the token is kept.</summary>
public sealed class SessionService(OperatorService operators, IClock clock)
{
    public static readonly TimeSpan Idle = TimeSpan.FromMinutes(30);
    public static readonly TimeSpan Absolute = TimeSpan.FromHours(8);
    private const int PerUser = 5;
    private readonly Dictionary<string, AdminSession> _sessions = new(StringComparer.Ordinal);
    private readonly object _sync = new();

    public (string Token, AdminSession Session) Open(OperatorRecord record)
    {
        var token = Random();
        var session = new AdminSession(
            record.Username, Random(), record.PasswordHash, record.TotpSecretProtected, clock.UtcNow);
        lock (_sync)
        {
            foreach (var key in _sessions.Where(p => Expired(p.Value)).Select(p => p.Key).ToList())
                _sessions.Remove(key);
            var surplus = _sessions.Where(p => p.Value.Username == record.Username)
                .OrderByDescending(p => p.Value.CreatedAt).Skip(PerUser - 1).Select(p => p.Key).ToList();
            foreach (var key in surplus) _sessions.Remove(key);
            _sessions[Key(token)] = session;
        }
        return (token, session);
    }

    /// <summary><paramref name="touch"/> false keeps background polling from extending the idle time.</summary>
    public AdminSession? Get(string? token, bool touch)
    {
        if (token is not { Length: > 0 and <= 128 }) return null;
        var key = Key(token);
        lock (_sync)
        {
            if (!_sessions.TryGetValue(key, out var session)) return null;
            var current = operators.FindActive(session.Username);
            // A new password or a new MFA registration ends the sessions opened before it.
            if (Expired(session) || current?.PasswordHash != session.PasswordHash
                || current.TotpSecretProtected != session.TotpSecretProtected)
            {
                _sessions.Remove(key);
                return null;
            }
            if (touch) session.LastSeenAt = clock.UtcNow;
            return session;
        }
    }

    public void Close(string token) { lock (_sync) _sessions.Remove(Key(token)); }

    public static DateTimeOffset ExpiresAt(AdminSession session)
    {
        var idle = session.LastSeenAt + Idle;
        var absolute = session.CreatedAt + Absolute;
        return idle < absolute ? idle : absolute;
    }

    private bool Expired(AdminSession session) => clock.UtcNow >= ExpiresAt(session);

    private static string Random() => Convert.ToHexStringLower(RandomNumberGenerator.GetBytes(32));
    private static string Key(string token) => Formats.Sha256Hex(Encoding.UTF8.GetBytes(token));
}
