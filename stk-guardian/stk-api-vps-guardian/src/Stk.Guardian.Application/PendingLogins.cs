using System.Security.Cryptography;
using System.Text;
using Stk.Guardian.Domain;

namespace Stk.Guardian.Application;

/// <summary>A sign in with the password accepted and the second factor still missing. It gives no access.</summary>
public sealed class PendingLogin(OperatorRecord account, byte[]? enrollSecret, DateTimeOffset expiresAt)
{
    /// <summary>The account as it was when the password was accepted.</summary>
    public OperatorRecord Account { get; } = account;
    /// <summary>Set only while MFA is being registered; kept in memory until a code confirms it.</summary>
    public byte[]? EnrollSecret { get; } = enrollSecret;
    public DateTimeOffset ExpiresAt { get; } = expiresAt;
    public int Failures { get; set; }
}

/// <summary>Server-side pending sign ins: only the hash of the token is kept, in its own dictionary.</summary>
public sealed class PendingLogins(OperatorService operators, IClock clock)
{
    public static readonly TimeSpan Lifetime = TimeSpan.FromMinutes(5);
    public const int MaxFailures = 3;
    private const int PerUser = 3;
    private readonly Dictionary<string, PendingLogin> _pending = new(StringComparer.Ordinal);
    private readonly object _sync = new();

    public (string Token, PendingLogin Pending) Open(OperatorRecord account, byte[]? enrollSecret)
    {
        var token = Convert.ToHexStringLower(RandomNumberGenerator.GetBytes(32));
        var pending = new PendingLogin(account, enrollSecret, clock.UtcNow + Lifetime);
        lock (_sync)
        {
            foreach (var key in _pending.Where(p => clock.UtcNow >= p.Value.ExpiresAt).Select(p => p.Key).ToList())
                _pending.Remove(key);
            foreach (var key in _pending.Where(p => p.Value.Account.Username == account.Username)
                         .OrderByDescending(p => p.Value.ExpiresAt).Skip(PerUser - 1).Select(p => p.Key).ToList())
                _pending.Remove(key);
            _pending[Key(token)] = pending;
        }
        return (token, pending);
    }

    /// <summary>Null when unknown, expired or when the account changed since the password was accepted.</summary>
    public PendingLogin? Get(string? token)
    {
        if (token is not { Length: > 0 and <= 128 }) return null;
        var key = Key(token);
        lock (_sync)
        {
            if (!_pending.TryGetValue(key, out var pending)) return null;
            var current = operators.FindActive(pending.Account.Username);
            if (clock.UtcNow < pending.ExpiresAt && current is not null
                && current.PasswordHash == pending.Account.PasswordHash
                && current.TotpSecretProtected == pending.Account.TotpSecretProtected
                && current.RecoveryProtected == pending.Account.RecoveryProtected)
                return pending;
            _pending.Remove(key);
            return null;
        }
    }

    /// <summary>Counts a wrong attempt. True when the pending sign in was discarded.</summary>
    public bool Fail(string token)
    {
        var key = Key(token);
        lock (_sync)
        {
            if (!_pending.TryGetValue(key, out var pending)) return true;
            if (++pending.Failures < MaxFailures) return false;
            _pending.Remove(key);
            return true;
        }
    }

    public void Close(string? token)
    {
        if (token is not { Length: > 0 and <= 128 }) return;
        lock (_sync) _pending.Remove(Key(token));
    }

    private static string Key(string token) => Formats.Sha256Hex(Encoding.UTF8.GetBytes(token));
}
