> **Atenção:** este documento é da versão 1 e **não vale para a 2.0** (rotas, configuração, segredos e comandos mudaram). Veja o README.

# Publicacao Windows Server - stk-api-vps-guardian

## Modelo recomendado

```text
Internet/LAN
  -> IIS com HTTPS
  -> ASP.NET Core Hosting Bundle
  -> stk-api-vps-guardian em http://127.0.0.1:5080
  -> Data em C:\STK\VpsGuardian\Data
```

## Pre-requisitos

- Windows Server atualizado.
- .NET 8 Hosting Bundle instalado.
- IIS habilitado.
- Certificado TLS instalado no IIS.
- Usuario de servico dedicado, sem permissao administrativa interativa.

## Variaveis de ambiente

Configurar no escopo do usuario de servico ou no Application Pool:

```powershell
STK_GUARDIAN_API_KEY=troque-por-um-segredo-forte
ASPNETCORE_ENVIRONMENT=Production
ASPNETCORE_URLS=http://127.0.0.1:5080
```

No `appsettings.Production.json`, definir `Guardian:Did` com o DID publico do guardiao remoto.

## Publicacao

No ambiente de build:

```powershell
dotnet publish .\src\Stk.Api.VpsGuardian\Stk.Api.VpsGuardian.csproj -c Release -o C:\STK\VpsGuardian\App
```

## ACLs

Diretorios:

```text
C:\STK\VpsGuardian\App   leitura/execucao para o usuario do App Pool
C:\STK\VpsGuardian\Data  leitura/escrita apenas para o usuario do App Pool
```

## Firewall

- Expor externamente apenas HTTPS 443.
- Bloquear acesso direto a `127.0.0.1:5080` fora da maquina.
- Restringir origem por IP quando houver clientes corporativos fixos.

## Chave do guardiao

Ambiente inicial:

- `Guardian:KeyPath` pode apontar para arquivo PEM privado protegido por ACL.

Ambiente recomendado:

- usar `Guardian:CertificateThumbprint`;
- chave privada no Windows Certificate Store;
- ACL da chave privada apenas para o usuario do App Pool.

## Backup

Backup minimo:

- `C:\STK\VpsGuardian\Data\guardian-ledger.jsonl`
- certificado/chave do guardiao remoto;
- `appsettings.Production.json`;
- procedimento de restauracao documentado.

O backup deve ser criptografado e guardado fora da VPS.

## Validacao pos-deploy

```powershell
curl https://guardian.systekna.example/health
curl -H "X-STK-API-Key: <segredo>" https://guardian.systekna.example/api/v1/guardian/metadata
```

## Producao critica

Antes de uso critico:

- ativar mTLS;
- adicionar rate limiting;
- enviar logs para SIEM;
- assinar lote diario do ledger;
- monitorar integridade do arquivo append-only;
- separar ambiente de homologacao e producao.
