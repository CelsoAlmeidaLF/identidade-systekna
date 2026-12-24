using System.Security.Cryptography;
using System.Text;
using System.Text.RegularExpressions;

namespace Stk.Guardian.Application;

/// <summary>
/// Operator accounts. An empty TOTP secret means "MFA not registered yet"; a secret that exists but does not
/// decrypt is never treated that way. The recovery words are never stored, only an encrypted verifier.
/// </summary>
public sealed partial class OperatorService(
    IOperatorStore store, IPasswordHasher hasher, ISecretProtector protector, IClock clock)
{
    public const int MinPasswordLength = 12;
    public const int MaxPasswordLength = 256;
    private static readonly byte[] DummySecret = RandomNumberGenerator.GetBytes(20);
    private static readonly byte[] DummyVerifier = RandomNumberGenerator.GetBytes(32);

    public static bool IsUsername(string? value) => value is not null && UsernamePattern().IsMatch(value);

    public static bool IsNewPassword(string? value) =>
        value is { Length: >= MinPasswordLength and <= MaxPasswordLength };

    public static bool HasMfa(OperatorRecord record) => record.TotpSecretProtected.Length > 0;

    /// <summary>Creates the account with a password only; MFA is registered at the first sign in.</summary>
    public void Create(string username, string password)
    {
        if (!IsUsername(username))
            throw GuardianException.Invalid("Usuário: 3 a 64 caracteres [a-z0-9._-].");
        RequireNewPassword(password);
        var record = new OperatorRecord(username, hasher.Hash(password), "", 0, true);
        store.Update(operators =>
        {
            var index = operators.FindIndex(o => o.Username == username);
            if (index >= 0 && operators[index].Active) throw GuardianException.Invalid("Operador já existe.");
            if (index >= 0) operators[index] = record;
            else operators.Add(record);
            return true;
        });
    }

    /// <summary>
    /// Server command for who lost the phone and the words (or the password and the words): new password,
    /// no MFA and no words. The password hash changes, so open sessions stop being valid.
    /// </summary>
    public void ResetAccess(string username, string password)
    {
        RequireNewPassword(password);
        var hash = hasher.Hash(password);
        store.Update(operators =>
        {
            var index = operators.FindIndex(o => o.Username == username && o.Active);
            if (index < 0) throw GuardianException.NotFound();
            operators[index] = new OperatorRecord(username, hash, "", 0, true);
            return true;
        });
    }

    public void Disable(string username) => store.Update(operators =>
    {
        var index = operators.FindIndex(o => o.Username == username);
        if (index < 0) throw GuardianException.NotFound();
        operators[index] = operators[index] with { Active = false };
        return true;
    });

    public OperatorRecord? FindActive(string username) =>
        store.Read().FirstOrDefault(o => o.Username == username && o.Active);

    /// <summary>First factor. Unknown names spend the same time as wrong passwords.</summary>
    public OperatorRecord? VerifyPassword(string? username, string? password)
    {
        var record = IsUsername(username) ? FindActive(username!) : null;
        var passwordOk = hasher.Verify(
            password is { Length: <= MaxPasswordLength } ? password : "", record?.PasswordHash);
        return passwordOk ? record : null;
    }

    /// <summary>Second factor of an account with MFA: checks the code and consumes its time step.</summary>
    public OperatorRecord? ConsumeCode(OperatorRecord expected, string? code)
    {
        var step = MatchStored(expected, code);
        return step is null ? null : Change(expected, current =>
            // Re-checked under the lock so that two concurrent requests cannot reuse one code.
            current.LastTotpStep >= step ? null : current with { LastTotpStep = step.Value });
    }

    public static byte[] NewTotpSecret() => RandomNumberGenerator.GetBytes(20);

    /// <summary>
    /// Registers MFA only after a valid code of the new secret. The caller must have proved the password and,
    /// if there was MFA before, the recovery words. Old words stop being valid.
    /// </summary>
    public OperatorRecord? RegisterMfa(OperatorRecord expected, byte[] secret, string? code)
    {
        var step = Totp.Match(secret, SixDigits(code), clock.UtcNow, 0);
        return step is null ? null : Change(expected, current => current with
        {
            TotpSecretProtected = protector.Protect(secret, TotpContext(current.Username, current.PasswordHash)),
            LastTotpStep = step.Value,
            RecoveryProtected = "",
        });
    }

    /// <summary>Compares in constant time; an account without words never matches.</summary>
    public bool WordsMatch(OperatorRecord? record, string phrase)
    {
        var stored = record is { RecoveryProtected.Length: > 0 }
            ? protector.Unprotect(record.RecoveryProtected, WordsContext(record.Username, record.PasswordHash))
            : null;
        var equal = CryptographicOperations.FixedTimeEquals(Digest(phrase), stored ?? DummyVerifier);
        return stored is not null && equal;
    }

    /// <summary>What will be stored once the operator confirms that the words were saved.</summary>
    public string ProtectWords(OperatorRecord record, string phrase) =>
        protector.Protect(Digest(phrase), WordsContext(record.Username, record.PasswordHash));

    public OperatorRecord? SaveWords(OperatorRecord expected, string verifier) =>
        Change(expected, current => current with { RecoveryProtected = verifier });

    /// <summary>"Forgot the password": words and MFA code together. The words are consumed.</summary>
    public OperatorRecord? ResetPassword(string? username, string phrase, string? code, string newPassword)
    {
        RequireNewPassword(newPassword);
        var record = IsUsername(username) ? FindActive(username!) : null;
        var wordsOk = WordsMatch(record, phrase);
        var step = MatchStored(record, code);
        if (record is null || !wordsOk || step is null) return null;

        var secret = protector.Unprotect(record.TotpSecretProtected,
            TotpContext(record.Username, record.PasswordHash))!;
        var hash = hasher.Hash(newPassword);
        return Change(record, current =>
            // Unchanged words: two concurrent recoveries cannot both use them.
            current.RecoveryProtected != record.RecoveryProtected || current.LastTotpStep >= step
                ? null
                : new OperatorRecord(current.Username, hash,
                    protector.Protect(secret, TotpContext(current.Username, hash)), step.Value, true));
    }

    private long? MatchStored(OperatorRecord? record, string? code)
    {
        var secret = record is null || !HasMfa(record) ? null : protector.Unprotect(
            record.TotpSecretProtected, TotpContext(record.Username, record.PasswordHash));
        var step = Totp.Match(secret ?? DummySecret, SixDigits(code), clock.UtcNow, record?.LastTotpStep ?? 0);
        return secret is null ? null : step;
    }

    /// <summary>Applies the change only if password and MFA are still the ones that were checked.</summary>
    private OperatorRecord? Change(OperatorRecord expected, Func<OperatorRecord, OperatorRecord?> change) =>
        store.Update(operators =>
        {
            var index = operators.FindIndex(o => o.Username == expected.Username && o.Active);
            if (index < 0 || operators[index].PasswordHash != expected.PasswordHash
                || operators[index].TotpSecretProtected != expected.TotpSecretProtected)
                return null;
            var updated = change(operators[index]);
            if (updated is not null) operators[index] = updated;
            return updated;
        });

    private static void RequireNewPassword(string password)
    {
        if (!IsNewPassword(password))
            throw GuardianException.Invalid($"A senha deve ter de {MinPasswordLength} a {MaxPasswordLength} caracteres.");
    }

    private static string SixDigits(string? code) => code is { Length: 6 } ? code : "------";

    private static byte[] Digest(string phrase) => SHA256.HashData(Encoding.UTF8.GetBytes(phrase));

    // Binds each encrypted value to the account and password hash: swapping either one breaks decryption.
    private static string TotpContext(string username, string passwordHash) => $"totp\n{username}\n{passwordHash}";
    private static string WordsContext(string username, string passwordHash) => $"words\n{username}\n{passwordHash}";

    [GeneratedRegex(@"\A[a-z0-9._-]{3,64}\z")] private static partial Regex UsernamePattern();
}
