# stk-api-vps-guardian 2.3.0

API do STK VPS Guardian em .NET 10. Emite selos assinados (ECDSA P-256) para hashes, num registro encadeado em arquivo,
(ou em MySQL 8.4) e serve o painel (`stk-vps-guardian-ui`). Recebe apenas hashes, DID, nonce e assinatura.
Implantação com Docker: [`../implantacao/GUIA.md`](../implantacao/GUIA.md).

Contrato: [`../docs/CONTRATO_2.0.md`](../docs/CONTRATO_2.0.md). Rotas e exemplos: [`docs/API.md`](docs/API.md).
Postman: [`docs/postman_collection.json`](docs/postman_collection.json). Arquitetura: [`docs/ARCHITECTURE.md`](docs/ARCHITECTURE.md).

## Subir localmente

Rode dentro desta pasta. Use só chaves de teste fora do servidor definitivo.

```bash
cd src/Stk.Api.VpsGuardian

# Pasta do ponto de controle, fora da DataDir (no servidor: um volume de outra máquina).
export Guardian__CheckpointDir="$HOME/guardian-ponto"
mkdir -p "$Guardian__CheckpointDir" && chmod 700 "$Guardian__CheckpointDir"

# Pasta de dados de teste, para não misturar com App_Data.
export Guardian__DataDir="$HOME/guardian-teste"
mkdir -p "$Guardian__DataDir" && chmod 700 "$Guardian__DataDir"

# Segredos só no ambiente (digitados, sem ficar no histórico).
read -rsp "Senha da chave: " STK_GUARDIAN_KEY_PASSWORD; echo; export STK_GUARDIAN_KEY_PASSWORD
export STK_GUARDIAN_DATA_KEY="$(openssl rand -base64 32)"   # guarde num cofre: sem ela o MFA e as 12 palavras não abrem

# Chave P-256 em PKCS#8 cifrado.
export Guardian__KeyPath="$Guardian__DataDir/guardian-p256-private.pem"
openssl ecparam -name prime256v1 -genkey -noout \
  | openssl pkcs8 -topk8 -v2 aes-256-cbc -passout env:STK_GUARDIAN_KEY_PASSWORD -out "$Guardian__KeyPath"
chmod 600 "$Guardian__KeyPath"

# Para copiar os 5 registros v1 para historico/ (o original não é alterado):
export Guardian__V1LedgerPath="$PWD/App_Data/guardian-ledger.jsonl"

dotnet run -c Release -- iniciar-livro          # anote o key_id mostrado
dotnet run -c Release -- criar-operador celso   # pede só a senha; o MFA é cadastrado no primeiro acesso
dotnet dev-certs https --trust                  # uma vez; o cookie exige HTTPS no navegador
dotnet run -c Release --no-launch-profile -- --urls https://localhost:5443
```

Painel: `https://localhost:5443`. Swagger (só em desenvolvimento): acrescente `--environment Development` e abra `/swagger`.

Outros comandos (com o serviço parado, exceto os de operador):

```bash
dotnet run -c Release -- verificar-livro            # saída 0 íntegro, 2 não íntegro
dotnet run -c Release -- desativar-operador celso
dotnet run -c Release -- redefinir-acesso celso      # perdeu celular ou senha e não tem as 12 palavras
# troca de chave: gere a nova como acima e informe
Guardian__NewKeyPath=/caminho/nova.pem STK_GUARDIAN_NEW_KEY_PASSWORD=... dotnet run -c Release -- trocar-chave
# depois aponte Guardian__KeyPath e STK_GUARDIAN_KEY_PASSWORD para a nova
```

## Entrar no painel

1. Usuário e senha. 2. Código do autenticador (na primeira vez, a tela mostra o QR Code para cadastrar e depois as
12 palavras; baixe o PDF, imprima e apague o arquivo).

| Situação | O que usar |
|---|---|
| Esqueci a senha | "Esqueci a senha": 12 palavras e código do autenticador |
| Perdi o celular | senha e, na etapa do código, "Perdi o celular": 12 palavras |
| Sem as palavras e sem a senha ou o celular | `redefinir-acesso <usuário>` no servidor, e entrar logo em seguida |

Atualizando do 2.2.0 em MySQL: faça a cópia do banco, rode `migrar` e só então suba o serviço.

## Testar

```bash
dotnet test stk-api-vps-guardian.sln
dotnet test stk-api-vps-guardian.sln --collect:"XPlat Code Coverage"
# medição com 100 mil registros (local)
STK_GUARDIAN_PERF=1 dotnet test stk-api-vps-guardian.sln -c Release --filter PerformanceTests --logger "console;verbosity=detailed"
dotnet list stk-api-vps-guardian.sln package --vulnerable --include-transitive
```

Os testes geram chaves e dados descartáveis em pasta temporária. Os testes de CA10 leem (sem alterar) o livro v1 real.

## MySQL 8.4

`Guardian:Storage=mysql`, `Guardian:MySql:{Server,Port,Database,User,MigrationUser,SslMode,SslCa}` e as senhas em
`STK_GUARDIAN_DB_PASSWORD` / `STK_GUARDIAN_DB_MIGRATION_PASSWORD` (ou `_FILE`). Ordem: `01-banco-e-usuarios.sql`,
`migrar`, `02-permissoes.sql` (em `../implantacao/mysql/`), `iniciar-livro`. Driver: MySqlConnector 3.0.0 (MIT).
O servidor precisa de `innodb_flush_log_at_trx_commit = 1`; o serviço recusa subir sem isso.

```bash
dotnet run -c Release -- exportar-livro /tmp/copia-do-livro   # para o verificador independente
dotnet run -c Release -- importar-livro /caminho/DataDir      # MySQL vazio, serviço parado, ponto configurado
```

`importar-livro` leva livro, chaveiro e histórico v1; operadores e credenciais são criados de novo.

### Testes contra MySQL real

```bash
export STK_GUARDIAN_TEST_MYSQL_PASSWORD="$(openssl rand -hex 16)"   # administrador descartável
export MYSQL_BASE=/pasta/do/mysql-8.4-descompactado                 # sem isso usa o mysqld instalado
../testes-integrados/mysql-local.sh start /tmp/guardian-mysql 33784
export STK_GUARDIAN_TEST_MYSQL_PORT=33784
dotnet test stk-api-vps-guardian.sln -c Release                     # a suíte inteira no MySQL
STK_GUARDIAN_TEST_MYSQL_DIR=/tmp/guardian-mysql dotnet test stk-api-vps-guardian.sln -c Release --filter MySqlCrashTests
../testes-integrados/mysql-local.sh stop /tmp/guardian-mysql
```

`STK_GUARDIAN_VERIFIER_PYTHON` (Python com o verificador instalado) é obrigatório no modo MySQL: sem ele o teste de
exportação falha, em vez de passar sem conferir.

Painel real contra uma API falsa (estado e respostas fora de ordem), com Node 20 e Chrome:
`node --experimental-websocket ../testes-integrados/painel-estado.mjs ..`

## Configuração (seção `Guardian`; em variável, `Guardian__Nome`)

| Nome | Padrão | Uso |
|---|---|---|
| `Storage` | `file` | `file` ou `mysql` |
| `Domain` / `RequireDomain` | vazio / `false` | host público; define DID e origem. A imagem exige |
| `DataDir` | `App_Data` | livro, chaveiro, operadores, credenciais, acessos |
| `CheckpointDir` | vazio (não emite) | último registro assinado, fora da `DataDir` |
| `KeyPath` / `NewKeyPath` | | PEM cifrado atual / novo (só na troca) |
| `RootKeyId` | vazio | se preenchido, a primeira chave do chaveiro tem de ser esta (recomendado) |
| `PublicOrigin` | vazio | origem pública exata, ex.: `https://guardian.exemplo.com.br` |
| `TrustedProxies` | `[]` | IPs de proxy cujo `X-Forwarded-For/Proto` vale |
| `VerifyIntervalMinutes` | 60 (10 no compose) | verificação periódica |
| `ResumeSeconds` | 5 | no MySQL, intervalo para notar a queda e retomar |
| `Limits:*` | ver contrato | limites por minuto |
| `AllowedHosts` (raiz) | `localhost;127.0.0.1` | nomes reais do serviço; curinga é recusado |

## Operação

- Proxy TLS na frente: preencha `AllowedHosts`, `PublicOrigin` e `TrustedProxies`.
- `CheckpointDir` no mesmo disco não protege contra quem controla o servidor. Busque o ponto de fora (verificador, `buscar-ponto`).
- MySQL reiniciado ou fora: a emissão é suspensa e volta sozinha depois da conferência do livro. Divergência não volta sozinha.
- Custo da conferência medido (16 núcleos, 100 mil registros): 2,6 a 3 s, 15 a 17 s de processador, emissão esperando até 1,6 s.
- Emissão parada: veja `reason_code` no painel ou em `verificar-livro`, preserve os arquivos, restaure o livro correto e reinicie.
- Copie (cifrado) `DataDir` ou o banco, e a chave; teste a restauração.

## Limites conhecidos

- Quem tem a chave e escreve nos dois lugares pode reescrever o livro; só cópias do ponto fora do alcance dele revelam isso.
- O horário é o do servidor (horário do Guardian), sem autoridade externa.
- Revogação com gravação que falha: a credencial é recusada na hora e o serviço repete a gravação (a cada
  `ResumeSeconds`, depois de uma retomada e ao desligar). **Limite:** se o processo morrer ou reiniciar com o
  armazenamento ainda recusando a gravação, não há onde lembrar e a credencial volta a valer. Depois de um 503 na
  revogação, confira na lista que ela aparece como "Revogada".
- Sessões e contagem de limites ficam em memória: reiniciar encerra sessões e zera contagens. Uma só instância por `DataDir` (ou por banco).
- No MySQL, a checagem antes de emitir não vê um registro do meio editado por um administrador do banco; a verificação vê.
- O bloqueio de login por usuário permite que terceiros travem um operador por 15 min (entrada e recuperação).
- Conta sem MFA (nova ou recém-redefinida) é protegida só pela senha até o primeiro acesso: entre logo.
- Código TOTP não protege contra página falsa que repasse senha e código na hora (sem FIDO2 ainda).
- Os 5 registros v1 não têm assinatura verificável (chave pública não localizada).
