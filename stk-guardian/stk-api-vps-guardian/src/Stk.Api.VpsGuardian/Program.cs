using Stk.Api.VpsGuardian;

if (args.Length > 0 && !args[0].StartsWith('-'))
    return await Commands.RunAsync(args);

try
{
    await using var app = GuardianApp.Create(args);
    await GuardianApp.StartVerificationAsync(app);
    await app.RunAsync();
    return 0;
}
catch (ConfigurationException e)
{
    Console.Error.WriteLine(e.Message);
    return 1;
}
