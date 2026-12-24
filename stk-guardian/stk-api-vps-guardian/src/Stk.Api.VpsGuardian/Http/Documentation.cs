using Microsoft.OpenApi;
using Swashbuckle.AspNetCore.SwaggerGen;

namespace Stk.Api.VpsGuardian.Http;

/// <summary>OpenAPI description; served only in Development.</summary>
public static class Documentation
{
    public static void Configure(SwaggerGenOptions options)
    {
        options.SwaggerDoc("v1", new OpenApiInfo
        {
            Title = "STK VPS Guardian",
            Version = GuardianApp.Version,
            Description = "Cliente: Authorization Bearer. Painel: cookie __Host-stkg, X-CSRF-Token e Origin.",
        });
        options.CustomSchemaIds(type => type.Name);
        options.AddSecurityDefinition("bearer", new OpenApiSecurityScheme
        {
            Type = SecuritySchemeType.Http, Scheme = "bearer", Description = "Credencial stkg_<id>_<segredo>",
        });
    }
}
