using Stk.Guardian.Application;
using Stk.Guardian.Domain;

namespace Stk.Api.VpsGuardian.Http;

/// <summary>Security headers, 8 KB body cap and errors without internal detail.</summary>
public sealed class Middleware(RequestDelegate next, IHostEnvironment environment, ILogger<Middleware> logger)
{
    public const int MaxBodyBytes = 8 * 1024;
    private const string BodyKey = "guardian.body";
    private const string Policy =
        "default-src 'self'; base-uri 'none'; form-action 'self'; frame-ancestors 'none'; object-src 'none'";

    public async Task InvokeAsync(HttpContext context)
    {
        var request = context.Request;
        var headers = context.Response.Headers;
        var swagger = environment.IsDevelopment() && request.Path.StartsWithSegments("/swagger");
        headers.ContentSecurityPolicy = swagger ? "default-src 'self' 'unsafe-inline' data:" : Policy;
        headers.XContentTypeOptions = "nosniff";
        headers.XFrameOptions = "DENY";
        headers["Referrer-Policy"] = "no-referrer";
        headers["Cross-Origin-Opener-Policy"] = "same-origin";
        headers["Cross-Origin-Resource-Policy"] = "same-origin";
        headers["Permissions-Policy"] = "camera=(), microphone=(), geolocation=()";
        if (request.IsHttps) headers.StrictTransportSecurity = "max-age=31536000";
        if (request.Path.StartsWithSegments("/api") || request.Path.StartsWithSegments("/health"))
            headers.CacheControl = "no-store";

        try
        {
            if (request.ContentLength > MaxBodyBytes) throw TooLarge();
            if (HttpMethods.IsPost(request.Method) || HttpMethods.IsPut(request.Method) || HttpMethods.IsPatch(request.Method))
                context.Items[BodyKey] = await ReadBodyAsync(request);
            await next(context);
            if (!context.Response.HasStarted && context.Response.ContentLength is null
                && context.Response.ContentType is null && context.Response.StatusCode is 404 or 405)
                await WriteAsync(context, context.Response.StatusCode, "not_found", "Não encontrado.", null);
        }
        catch (GuardianException e)
        {
            await WriteAsync(context, e.Status, e.Code, e.Message, e.RetryAfterSeconds);
        }
        catch (BadHttpRequestException e)
        {
            await WriteAsync(context, e.StatusCode,
                e.StatusCode == 413 ? "payload_too_large" : "invalid_request", "Pedido recusado.", null);
        }
        catch (StorageException e)
        {
            logger.LogError(e, "Storage unavailable on {Method}", request.Method);
            await WriteAsync(context, 503, "storage_unavailable",
                "Banco de dados indisponível: o pedido não foi confirmado. Tente de novo em instantes.", 5);
        }
        catch (OperationCanceledException) when (context.RequestAborted.IsCancellationRequested) { }
        catch (Exception e)
        {
            logger.LogError(e, "Unhandled error on {Method}", request.Method);
            await WriteAsync(context, 500, "internal_error", "Erro interno.", null);
        }
    }

    private static GuardianException TooLarge() => new(413, "payload_too_large", "Corpo maior que 8 KB.");

    private static async Task<byte[]> ReadBodyAsync(HttpRequest request)
    {
        var buffer = new byte[MaxBodyBytes + 1];
        var total = 0;
        int read;
        while (total < buffer.Length
               && (read = await request.Body.ReadAsync(buffer.AsMemory(total), request.HttpContext.RequestAborted)) > 0)
            total += read;
        return total > MaxBodyBytes ? throw TooLarge() : buffer[..total];
    }

    /// <summary>The body as a strict JSON object.</summary>
    public static System.Text.Json.JsonElement Json(HttpContext context)
    {
        var type = context.Request.ContentType?.Split(';')[0].Trim();
        if (!string.Equals(type, "application/json", StringComparison.OrdinalIgnoreCase))
            throw new GuardianException(415, "unsupported_media_type", "Use Content-Type application/json.");
        return context.Items[BodyKey] is byte[] body && StrictJson.TryParse(body, out var root)
            ? root
            : throw GuardianException.Invalid("Corpo não é um objeto JSON válido.");
    }

    private static async Task WriteAsync(HttpContext context, int status, string code, string message, int? retryAfter)
    {
        if (context.Response.HasStarted) return;
        context.Response.StatusCode = status;
        if (retryAfter is { } seconds) context.Response.Headers.RetryAfter = seconds.ToString();
        await context.Response.WriteAsJsonAsync(new ErrorBody(new ErrorDetail(code, message)));
    }
}

public sealed record ErrorDetail(string Code, string Message);
public sealed record ErrorBody(ErrorDetail Error);
