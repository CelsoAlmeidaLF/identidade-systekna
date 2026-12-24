namespace Stk.Guardian.Application;

/// <summary>Expected failure with a stable code and a message that is safe to show to the caller.</summary>
public sealed class GuardianException(
    int status, string code, string message, int? retryAfterSeconds = null, Exception? cause = null)
    : Exception(message, cause)
{
    public int Status { get; } = status;
    public string Code { get; } = code;
    public int? RetryAfterSeconds { get; } = retryAfterSeconds;

    public static GuardianException Invalid(string message) => new(400, "invalid_request", message);
    public static GuardianException Unauthorized() => new(401, "unauthorized", "Não autorizado.");
    public static GuardianException Forbidden(string code, string message) => new(403, code, message);
    public static GuardianException NotFound() => new(404, "not_found", "Não encontrado.");
    public static GuardianException NonceReused() => new(409, "nonce_reused", "Nonce já usado.");
    public static GuardianException IssuingBlocked() => new(503, "issuing_blocked", "A emissão está bloqueada.");
    public static GuardianException RevocationPending(Exception cause) => new(503, "revocation_pending",
        "A credencial já está bloqueada, mas a revogação ainda não foi gravada; o serviço vai repetir a gravação. "
        + "Confira na lista antes de dar por concluído: se o serviço reiniciar antes, ela volta a valer.", 5, cause);
    public static GuardianException TooMany(int retryAfter) =>
        new(429, "rate_limited", "Muitos pedidos. Tente mais tarde.", retryAfter);
}

/// <summary>Storage failures are I/O failures for the rest of the application: fail closed.</summary>
public sealed class StorageException(string message, Exception? inner = null) : IOException(message, inner);
