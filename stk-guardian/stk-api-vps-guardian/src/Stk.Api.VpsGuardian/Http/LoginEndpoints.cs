using System.Text.Json;
using Stk.Guardian.Application;
using Stk.Guardian.Domain;

namespace Stk.Api.VpsGuardian.Http;

/// <summary>
/// Sign in in two steps, MFA registration and recovery. A session is opened only after a valid TOTP code.
/// Every attempt is reserved in the login limiter (by address and by name) before anything is checked.
/// </summary>
public static class LoginEndpoints
{
    public static void Map(RouteGroupBuilder admin)
    {
        admin.MapPost("/session", SignIn).Accepts<LoginBody>("application/json").Produces<PendingResponse>()
            .WithSummary("Passo 1: usuário e senha (não abre sessão)");
        admin.MapPost("/session/mfa", Mfa).Accepts<CodeBody>("application/json").Produces<SessionResponse>()
            .WithSummary("Passo 2: código do autenticador");
        admin.MapPost("/session/enroll", Enroll).Accepts<CodeBody>("application/json").Produces<SessionWordsResponse>()
            .WithSummary("Passo 2 sem MFA: confirma o cadastro do autenticador");
        admin.MapPost("/session/lost-phone", LostPhone).Accepts<WordsBody>("application/json").Produces<PendingResponse>()
            .WithSummary("Perdi o celular: 12 palavras e depois MFA novo");
        admin.MapPost("/session/recover", Recover).Accepts<RecoverBody>("application/json")
            .Produces<SessionWordsResponse>().WithSummary("Esqueci a senha: 12 palavras, código e senha nova");
        admin.MapDelete("/session/pending", Cancel).Produces(204).WithSummary("Desiste do passo 2");
    }

    public static void MapSession(RouteGroupBuilder session)
    {
        session.MapGet("/session", (HttpContext c, OperatorService operators) =>
            Results.Ok(Describe(operators, RequestContext.Session(c))))
            .Produces<SessionResponse>().WithSummary("Sessão atual");
        session.MapDelete("/session", (HttpContext c, SessionService sessions) =>
        {
            sessions.Close(c.Request.Cookies[RequestContext.Cookie]!);
            c.Response.Cookies.Delete(RequestContext.Cookie, CookieOptions());
            RequestContext.Audit(c, RequestContext.Session(c).Username, "session.logout", null, "ok");
            return Results.NoContent();
        }).Produces(204).WithSummary("Sair");
        session.MapPost("/recovery-words", NewWords).Accepts<CodeBody>("application/json").Produces<NewWordsResponse>()
            .WithSummary("Gera 12 palavras (exige um código novo)");
        session.MapPost("/recovery-words/confirm", ConfirmWords).Produces(204)
            .WithSummary("Confirma que as palavras foram guardadas");
    }

    private static IResult SignIn(HttpContext context, OperatorService operators, PendingLogins pending,
        Limiters limiters)
    {
        RequestContext.RequireSameOrigin(context);
        var body = Body(context, "username", "password");
        var (username, password) = (body[0], body[1]);
        var attempt = Attempt.Reserve(context, limiters, username);
        OperatorRecord? record;
        var known = false;
        using (attempt)
        {
            record = operators.VerifyPassword(username, password);
            // The typed name is only logged when it is a real operator: it might be a mistyped password.
            if (record is null)
                known = OperatorService.IsUsername(username) && operators.FindActive(username) is not null;
            attempt.Judged(failed: record is null);
        }
        if (record is null)
        {
            RequestContext.Audit(context, "anonymous", "session.password", known ? username : null, "denied");
            throw new GuardianException(401, "invalid_login", "Usuário ou senha não conferem.");
        }
        pending.Close(context.Request.Cookies[RequestContext.PendingCookie]);
        var secret = OperatorService.HasMfa(record) ? null : OperatorService.NewTotpSecret();
        return Results.Ok(OpenPending(context, pending, record, secret));
    }

    private static IResult Mfa(HttpContext context, OperatorService operators, SessionService sessions,
        PendingLogins pending, Limiters limiters)
    {
        RequestContext.RequireSameOrigin(context);
        var code = Body(context, "totp_code")[0];
        var (token, state) = Pending(context, pending, enrolling: false);
        var username = state.Account.Username;
        OperatorRecord? record;
        using (var attempt = Attempt.Reserve(context, limiters, username))
        {
            record = operators.ConsumeCode(state.Account, code);
            if (record is null) attempt.Judged(failed: true);
            else attempt.SignedIn();
        }
        if (record is null) throw Wrong(context, pending, token, username, "session.login", "invalid_code",
            "Código não confere. Use o código que está no aplicativo agora.");
        var session = Open(context, sessions, pending, record);
        RequestContext.Audit(context, username, "session.login", null, "ok");
        return Results.Ok(Describe(operators, session));
    }

    private static IResult Enroll(HttpContext context, OperatorService operators, SessionService sessions,
        PendingLogins pending, Limiters limiters)
    {
        RequestContext.RequireSameOrigin(context);
        var code = Body(context, "totp_code")[0];
        var (token, state) = Pending(context, pending, enrolling: true);
        var username = state.Account.Username;
        OperatorRecord? record;
        using (var attempt = Attempt.Reserve(context, limiters, username))
        {
            record = operators.RegisterMfa(state.Account, state.EnrollSecret!, code);
            if (record is null) attempt.Judged(failed: true);
            else attempt.SignedIn();
        }
        if (record is null) throw Wrong(context, pending, token, username, "session.enroll", "invalid_code",
            "Código não confere. Confira se cadastrou a chave mostrada agora.");
        var session = Open(context, sessions, pending, record);
        RequestContext.Audit(context, username, "mfa.register", null, "ok");
        return Results.Ok(WithWords(operators, record, session));
    }

    private static IResult LostPhone(HttpContext context, OperatorService operators, PendingLogins pending,
        Limiters limiters)
    {
        RequestContext.RequireSameOrigin(context);
        var phrase = Phrase(Body(context, "words")[0]);
        var (token, state) = Pending(context, pending, enrolling: false);
        var username = state.Account.Username;
        bool ok;
        using (var attempt = Attempt.Reserve(context, limiters, username))
        {
            ok = operators.WordsMatch(state.Account, phrase);
            attempt.Judged(failed: !ok);
        }
        if (!ok) throw Wrong(context, pending, token, username, "session.lost_phone", "invalid_words",
            "As 12 palavras não conferem.");
        // Nothing changes yet: the old MFA and words stay until the new authenticator is confirmed.
        pending.Close(token);
        RequestContext.Audit(context, username, "session.lost_phone", null, "ok");
        return Results.Ok(OpenPending(context, pending, state.Account, OperatorService.NewTotpSecret()));
    }

    private static IResult Recover(HttpContext context, OperatorService operators, SessionService sessions,
        PendingLogins pending, Limiters limiters)
    {
        RequestContext.RequireSameOrigin(context);
        var body = Body(context, "username", "words", "totp_code", "new_password");
        var (username, code, password) = (body[0], body[2], body[3]);
        // Both checks look only at what was typed, so they answer the same for any account.
        if (!OperatorService.IsNewPassword(password))
            throw GuardianException.Invalid($"A senha nova deve ter de {OperatorService.MinPasswordLength} "
                + $"a {OperatorService.MaxPasswordLength} caracteres.");
        var phrase = Phrase(body[1]);
        OperatorRecord? record;
        var known = false;
        using (var attempt = Attempt.Reserve(context, limiters, username))
        {
            record = operators.ResetPassword(username, phrase, code, password);
            if (record is null)
            {
                known = OperatorService.IsUsername(username) && operators.FindActive(username) is not null;
                attempt.Judged(failed: true);
            }
            else attempt.SignedIn();
        }
        if (record is null)
        {
            RequestContext.Audit(context, "anonymous", "password.recover", known ? username : null, "denied");
            throw new GuardianException(401, "invalid_recovery",
                "Os dados não conferem. Confira usuário, as 12 palavras e o código do aplicativo.");
        }
        var session = Open(context, sessions, pending, record);
        RequestContext.Audit(context, record.Username, "password.recover", null, "ok");
        return Results.Ok(WithWords(operators, record, session));
    }

    private static IResult Cancel(HttpContext context, PendingLogins pending)
    {
        RequestContext.RequireSameOrigin(context);
        pending.Close(context.Request.Cookies[RequestContext.PendingCookie]);
        context.Response.Cookies.Delete(RequestContext.PendingCookie, CookieOptions());
        return Results.NoContent();
    }

    private static IResult NewWords(HttpContext context, OperatorService operators, Limiters limiters)
    {
        var code = Body(context, "totp_code")[0];
        var session = RequestContext.Session(context);
        var account = Account(operators, session);
        OperatorRecord? record;
        using (var attempt = Attempt.Reserve(context, limiters, session.Username))
        {
            record = operators.ConsumeCode(account, code);
            if (record is null) attempt.Judged(failed: true);
            else attempt.SignedIn();
        }
        if (record is null)
        {
            RequestContext.Audit(context, session.Username, "words.generate", null, "denied");
            // 403 and not 401: the session is still valid.
            throw GuardianException.Forbidden("invalid_code",
                "Código não confere. Espere o aplicativo mostrar um código novo e tente de novo.");
        }
        var words = RecoveryWords.Generate();
        // The words in use stay valid until the new ones are confirmed.
        session.PendingWords = operators.ProtectWords(record, string.Join(' ', words));
        RequestContext.Audit(context, session.Username, "words.generate", null, "ok");
        return Results.Ok(new NewWordsResponse(words));
    }

    private static IResult ConfirmWords(HttpContext context, OperatorService operators)
    {
        var session = RequestContext.Session(context);
        if (session.PendingWords is not { } verifier
            || operators.SaveWords(Account(operators, session), verifier) is null)
            throw new GuardianException(409, "no_pending_words",
                "Não há palavras aguardando confirmação. Gere novas palavras.");
        session.PendingWords = null;
        RequestContext.Audit(context, session.Username, "words.confirm", null, "ok");
        return Results.NoContent();
    }

    private static OperatorRecord Account(OperatorService operators, AdminSession session) =>
        operators.FindActive(session.Username) is { } account && account.PasswordHash == session.PasswordHash
            && account.TotpSecretProtected == session.TotpSecretProtected
            ? account
            : throw GuardianException.Unauthorized();

    private static SessionWordsResponse WithWords(
        OperatorService operators, OperatorRecord record, AdminSession session)
    {
        var words = RecoveryWords.Generate();
        session.PendingWords = operators.ProtectWords(record, string.Join(' ', words));
        var s = Describe(operators, session);
        return new(s.Username, s.CsrfToken, s.ExpiresAtUtc, s.RecoveryWords, words);
    }

    private static PendingResponse OpenPending(
        HttpContext context, PendingLogins pending, OperatorRecord record, byte[]? secret)
    {
        var (token, state) = pending.Open(record, secret);
        var options = CookieOptions();
        options.MaxAge = PendingLogins.Lifetime;
        context.Response.Cookies.Append(RequestContext.PendingCookie, token, options);
        var expires = Formats.Timestamp(state.ExpiresAt);
        if (secret is null) return new PendingResponse("mfa", expires, null, null);
        var key = Totp.Base32(secret);
        return new PendingResponse("enroll", expires, key,
            $"otpauth://totp/STK%20Guardian:{record.Username}?secret={key}&issuer=STK%20Guardian");
    }

    private static (string Token, PendingLogin State) Pending(HttpContext context, PendingLogins pending, bool enrolling)
    {
        var token = context.Request.Cookies[RequestContext.PendingCookie];
        var state = pending.Get(token) ?? throw Expired();
        return (state.EnrollSecret is not null) == enrolling
            ? (token!, state)
            : throw new GuardianException(409, "wrong_step", "Este não é o passo atual. Comece de novo.");
    }

    private static GuardianException Expired() =>
        new(401, "login_expired", "O tempo deste acesso acabou. Digite usuário e senha de novo.");

    private static GuardianException Wrong(HttpContext context, PendingLogins pending, string token, string username,
        string action, string code, string message)
    {
        RequestContext.Audit(context, "anonymous", action, username, "denied");
        return pending.Fail(token)
            ? new GuardianException(401, "login_expired", "Muitas tentativas erradas. Digite usuário e senha de novo.")
            : new GuardianException(401, code, message);
    }

    private static AdminSession Open(HttpContext context, SessionService sessions, PendingLogins pending,
        OperatorRecord record)
    {
        pending.Close(context.Request.Cookies[RequestContext.PendingCookie]);
        context.Response.Cookies.Delete(RequestContext.PendingCookie, CookieOptions());
        if (context.Request.Cookies[RequestContext.Cookie] is { Length: > 0 } previous) sessions.Close(previous);
        var (token, session) = sessions.Open(record);
        context.Response.Cookies.Append(RequestContext.Cookie, token, CookieOptions());
        return session;
    }

    private static SessionResponse Describe(OperatorService operators, AdminSession session) =>
        new(session.Username, session.CsrfToken, Formats.Timestamp(SessionService.ExpiresAt(session)),
            operators.FindActive(session.Username)?.RecoveryProtected.Length > 0);

    private static CookieOptions CookieOptions() =>
        new() { HttpOnly = true, Secure = true, SameSite = SameSiteMode.Strict, Path = "/", IsEssential = true };

    /// <summary>Exactly these string properties, in this order.</summary>
    private static string[] Body(HttpContext context, params string[] names)
    {
        JsonElement body = Middleware.Json(context);
        var values = new string[names.Length];
        var valid = StrictJson.HasOnly(body, names);
        for (var i = 0; valid && i < names.Length; i++)
        {
            valid = StrictJson.TryString(body, names[i], out var value);
            values[i] = value ?? "";
        }
        return valid ? values : throw GuardianException.Invalid($"Informe {string.Join(", ", names)}.");
    }

    private static string Phrase(string text) => RecoveryWords.Normalize(text)
        ?? throw new GuardianException(400, "invalid_words_format",
            "Confira a digitação: são 12 palavras em inglês, na ordem, como estão no papel.");

    /// <summary>
    /// One attempt, counted by address and by name (known or not) before the slow check. A right password
    /// only gives the reservation back; the counter of the name is cleared only after the second factor.
    /// </summary>
    private sealed class Attempt(Limiters limiters, string userKey, string ipKey) : IDisposable
    {
        private bool _judged;

        public static Attempt Reserve(HttpContext context, Limiters limiters, string username)
        {
            var userKey = "user:" + (OperatorService.IsUsername(username) ? username : "?");
            var ipKey = "ip:" + RequestContext.Ip(context);
            if (limiters.Login.TryAcquire(ipKey) is { } ipWait) throw GuardianException.TooMany(ipWait);
            if (limiters.Login.TryAcquire(userKey) is { } userWait)
            {
                limiters.Login.Release(ipKey);
                throw GuardianException.TooMany(userWait);
            }
            return new Attempt(limiters, userKey, ipKey);
        }

        public void Judged(bool failed)
        {
            _judged = true;
            if (failed) return;
            limiters.Login.Release(userKey);
            limiters.Login.Release(ipKey);
        }

        public void SignedIn()
        {
            _judged = true;
            limiters.Login.Reset(userKey);
            limiters.Login.Release(ipKey);
        }

        // Nothing was judged (for example a storage outage): it must not lock the operator out.
        public void Dispose()
        {
            if (!_judged) Judged(failed: false);
        }
    }
}
