using System.Net;
using System.Net.Sockets;
using System.Security.Cryptography;
using System.Text;
using Stk.Guardian.Application;
using Stk.Guardian.Domain;

namespace Stk.Api.VpsGuardian.Http;

public sealed class Limiters(IClock clock, Settings settings)
{
    private static readonly TimeSpan Minute = TimeSpan.FromMinutes(1);
    public SlidingWindowLimiter Public { get; } = new(clock, settings.Limits.PublicPerMinute, Minute);
    public SlidingWindowLimiter Health { get; } = new(clock, settings.Limits.HealthPerMinute, Minute);
    public SlidingWindowLimiter Client { get; } = new(clock, settings.Limits.ClientPerMinute, Minute);
    public SlidingWindowLimiter Admin { get; } = new(clock, settings.Limits.AdminPerMinute, Minute);
    public SlidingWindowLimiter AuthFailures { get; } = new(clock, settings.Limits.AuthFailuresPerMinute, Minute);
    public SlidingWindowLimiter Login { get; } = new(clock, settings.Limits.LoginFailures,
        TimeSpan.FromMinutes(settings.Limits.LoginWindowMinutes));

    public static void Require(SlidingWindowLimiter limiter, string key)
    {
        if (limiter.TryAcquire(key) is { } wait) throw GuardianException.TooMany(wait);
    }
}

public static class RequestContext
{
    public const string Cookie = "__Host-stkg";
    /// <summary>Password accepted, second factor missing. Never accepted as a session.</summary>
    public const string PendingCookie = "__Host-stkg-pre";
    private const string ClientKey = "guardian.client", SessionKey = "guardian.session";

    /// <summary>Rate-limit key: IPv6 is grouped by /64.</summary>
    public static string Ip(HttpContext context)
    {
        var address = context.Connection.RemoteIpAddress;
        if (address is null) return "unknown";
        if (address.IsIPv4MappedToIPv6) return address.MapToIPv4().ToString();
        if (address.AddressFamily != AddressFamily.InterNetworkV6) return address.ToString();
        var bytes = address.GetAddressBytes();
        Array.Clear(bytes, 8, 8);
        return new IPAddress(bytes) + "/64";
    }

    public static void Audit(HttpContext context, string actor, string action, string? target, string result)
    {
        var services = context.RequestServices;
        try
        {
            services.GetRequiredService<IAuditLog>().Append(new AuditEntry(
                Formats.Timestamp(services.GetRequiredService<IClock>().UtcNow), actor, action, target, result,
                context.Connection.RemoteIpAddress?.ToString()));
        }
        catch (Exception e) when (e is IOException or UnauthorizedAccessException)
        {
            services.GetRequiredService<ILoggerFactory>().CreateLogger("Audit").LogError(e, "Audit write failed");
        }
    }

    public static ClientRecord Client(HttpContext context) => (ClientRecord)context.Items[ClientKey]!;
    public static AdminSession Session(HttpContext context) => (AdminSession)context.Items[SessionKey]!;

    public static void RequireSameOrigin(HttpContext context)
    {
        var request = context.Request;
        var configured = context.RequestServices.GetRequiredService<Settings>().PublicOrigin.TrimEnd('/');
        var expected = configured.Length > 0 ? configured : $"{request.Scheme}://{request.Host.Value}";
        if (request.Headers.Origin is not [var origin] || !string.Equals(origin, expected, StringComparison.OrdinalIgnoreCase))
            throw GuardianException.Forbidden("invalid_origin", "Origem recusada.");
    }

    public static async ValueTask<object?> RequireClient(EndpointFilterInvocationContext invocation, EndpointFilterDelegate next)
    {
        var context = invocation.HttpContext;
        var limiters = context.RequestServices.GetRequiredService<Limiters>();
        var ip = Ip(context);
        if (limiters.AuthFailures.Check(ip) is { } wait) throw GuardianException.TooMany(wait);

        var header = context.Request.Headers.Authorization.ToString();
        var bearer = header.StartsWith("Bearer ", StringComparison.Ordinal) ? header[7..] : null;
        var client = context.RequestServices.GetRequiredService<ClientService>().Authenticate(bearer);
        if (client is null)
        {
            // Only counted failures are logged, so a flood cannot fill the disk.
            if (limiters.AuthFailures.TryAcquire(ip) is null)
                Audit(context, "anonymous", "client.auth", null, "denied");
            throw GuardianException.Unauthorized();
        }
        Limiters.Require(limiters.Client, client.CredentialId);
        context.Items[ClientKey] = client;
        return await next(invocation);
    }

    public static async ValueTask<object?> RequireSession(EndpointFilterInvocationContext invocation, EndpointFilterDelegate next)
    {
        var context = invocation.HttpContext;
        var request = context.Request;
        var reading = HttpMethods.IsGet(request.Method);
        // Status and session polling do not count as activity.
        var polling = reading && (request.Path == "/api/v2/admin/status" || request.Path == "/api/v2/admin/session");
        var sessions = context.RequestServices.GetRequiredService<SessionService>();
        var session = sessions.Get(request.Cookies[Cookie], touch: false) ?? throw GuardianException.Unauthorized();

        if (!reading)
        {
            RequireSameOrigin(context);
            var presented = Encoding.UTF8.GetBytes(request.Headers["X-CSRF-Token"].ToString());
            if (!CryptographicOperations.FixedTimeEquals(presented, Encoding.UTF8.GetBytes(session.CsrfToken)))
                throw GuardianException.Forbidden("invalid_csrf", "Token CSRF ausente ou inválido.");
        }
        // Only a request that passed every check extends the idle time.
        if (!polling) sessions.Get(request.Cookies[Cookie], touch: true);
        context.Items[SessionKey] = session;
        return await next(invocation);
    }
}
