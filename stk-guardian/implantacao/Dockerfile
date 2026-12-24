# STK VPS Guardian. Contexto de construção: a raiz do projeto (a API usa a pasta do painel).
FROM mcr.microsoft.com/dotnet/sdk:10.0-noble AS build
WORKDIR /src
COPY stk-api-vps-guardian/ stk-api-vps-guardian/
COPY stk-vps-guardian-ui/ stk-vps-guardian-ui/
RUN dotnet publish stk-api-vps-guardian/src/Stk.Api.VpsGuardian -c Release -o /app --nologo

FROM mcr.microsoft.com/dotnet/aspnet:10.0-noble
WORKDIR /app
COPY --from=build /app .
# Pastas gravaveis: os volumes nomeados herdam o dono definido aqui.
RUN mkdir -p /dados /ponto && chown "$APP_UID:$APP_UID" /dados /ponto && chmod 700 /dados /ponto
# "Urls" vence o valor de appsettings.json. Sem GUARDIAN_DOMAIN o servico nao sobe.
ENV Urls=http://0.0.0.0:8080 \
    Guardian__Storage=mysql \
    Guardian__RequireDomain=true \
    Guardian__DataDir=/dados \
    Guardian__CheckpointDir=/ponto \
    DOTNET_EnableDiagnostics=0
USER $APP_UID
EXPOSE 8080
HEALTHCHECK --interval=30s --timeout=8s --start-period=60s --retries=3 \
    CMD ["dotnet", "/app/Stk.Api.VpsGuardian.dll", "saude"]
ENTRYPOINT ["dotnet", "/app/Stk.Api.VpsGuardian.dll"]
