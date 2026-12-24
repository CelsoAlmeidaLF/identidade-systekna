# Contrato do Guardian 2.0

Fonte única para API, painel e verificador. Mudança aqui exige avisar as três partes.
JSON sempre em `snake_case`. Datas em UTC: `2026-12-23T18:00:00.000Z` (três casas, `Z`).
Hash: SHA-256 em hexadecimal minúsculo. Base64 padrão, com `=`.

## 1. Forma canônica (RFC 8785, subconjunto)
Objeto plano com texto ASCII imprimível (0x20 a 0x7E), inteiros de 0 a 2^53-1 e `null`. Chaves em ordem crescente, sem espaços.
Só `"` e `\` são escapados (`\"`, `\\`); `+`, `/`, `<` e `&` vão como estão.
Campos opcionais ausentes entram como `null`. Qualquer outro tipo é recusado.

`key_id` = `p256-` + SHA-256 em hexadecimal do SubjectPublicKeyInfo em DER.
Toda assinatura do Guardian (selo, último registro e autorização de chave) é ECDSA P-256 com SHA-256, DER, em Base64,
**sobre os bytes da forma canônica**, e não sobre o texto hexadecimal do hash.

## 2. Selo v2
Campos assinados (`payload`), todos presentes:

| Campo | Valor |
|---|---|
| `schema` | `stk.vps-guardian.seal.v2` |
| `ledger_id` | UUID do livro |
| `protocol_id` | `VG-AAAAMMDD-` + 32 hexadecimais maiúsculos; não se repete no livro |
| `guardian_service_id`, `guardian_did` | configuração |
| `algorithm` | `ECDSA-P256-SHA256` |
| `key_id` | chave que assinou |
| `envelope_sha256` | obrigatório |
| `vc_sha256`, `certificate_sha256` | hash ou `null` |
| `client_did` | `did:key` provado quando `origin` = `client`; `null` quando `operator` |
| `credential_id` | credencial quando `origin` = `client`; `null` quando `operator` |
| `origin` | `client` ou `operator` |
| `issued_at_utc` | horário do Guardian |
| `nonce` | 16 a 128 caracteres `[A-Za-z0-9_-]`; não se repete no livro |
| `ledger_sequence` | começa em 1 |
| `previous_ledger_hash` | `record_hash` anterior; no primeiro, 64 zeros |

`record_hash` = SHA-256 da forma canônica do payload.
A resposta é: `{"payload":{...},"record_hash":"...","signature_b64":"..."}`. Campo desconhecido ou repetido invalida o selo.
O selo identifica o operador só por `origin`; quem foi fica no registro de acessos.

## 3. Livro (pasta `Guardian:DataDir`, ou MySQL com `Guardian:Storage` = `mysql`)
No MySQL 8.4 o conteúdo é o mesmo: por registro, os bytes canônicos do `payload`, o `record_hash` e a `signature_b64`;
chaveiro, operadores, credenciais e acessos ficam em tabelas. `historico/` e o ponto continuam em arquivo.
`exportar-livro` grava `ledger-v2.jsonl` e `keyring.json` byte a byte, no formato abaixo. Só uma instância escreve
(trava no banco). Antes de emitir, confere o número de registros e o último; alteração no meio que preserve os dois
aparece na verificação (início, periódica ou sob pedido). Não existe linha incompleta (`incomplete_line`).

No modo arquivo:
- `ledger-v2.jsonl`: um selo (objeto acima) por linha, com `\n`; o serviço grava o `payload` já na forma canônica.
- `keyring.json`: `{"ledger_id","created_at_utc","keys":[{"key_id","public_key_pem","valid_from_sequence","authorized_by","authorization_b64"}]}`.
  A primeira chave vale a partir de 1 e tem `authorized_by` e `authorization_b64` nulos. Cada chave seguinte é autorizada pela anterior, que assina a forma canônica de
  `{"schema":"stk.vps-guardian.key-authorization.v1","ledger_id","new_key_id","previous_key_id","valid_from_sequence"}`.
  `valid_from_sequence` nunca diminui. Duas trocas sem registro entre elas são aceitas: vale a mais nova.
  Cada registro deve ser assinado pela chave válida na sua sequência.
- `historico/guardian-ledger-v1.jsonl`: os registros v1, cópia byte a byte, somente leitura (seção 4).
- `ledger-v2.quarentena-<data>.bin`: linha final incompleta retirada ao iniciar.
- Também na pasta: `operators.json`, `clients.json`, `audit.jsonl`, `.lock` (não fazem parte do livro).
- **Último registro assinado** (ponto): `{"payload":{"schema":"stk.vps-guardian.checkpoint.v1","ledger_id","sequence","record_hash","key_id","created_at_utc"},"signature_b64"}`.
  Livro vazio: `sequence` 0 e hash com 64 zeros. Gravado em `Guardian:CheckpointDir/checkpoint.json`, fora da `DataDir` e, de preferência, fora do servidor.
  A chave que assina o ponto é a da sua sequência **ou uma posterior** autorizada (ponto antigo após troca é aceito);
  ponto assinado por chave já substituída para aquela sequência é recusado.

Ordem da emissão: livro primeiro, ponto depois. Falha ao gravar o ponto: o selo já gravado é devolvido e a emissão seguinte é recusada.
Antes de gravar, o serviço confere o ponto externo; ele nunca é regravado para trás nem sobre um divergente. A pasta nunca é criada pelo serviço.
Linha final sem `\n` ao iniciar: se o ponto válido cobre só registros completos, vai para quarentena e o livro continua; se o ponto já a cobria, é divergência e nada é alterado.

## 4. Regra v1 (só leitura)
Cada linha do arquivo v1 é um envelope: `{"sequence","recorded_at_utc","record_hash","previous_hash","seal":{...}}`, terminada por `\n` (`\r\n` se gravada em Windows).
`sequence`, `record_hash` e `previous_hash` repetem os do selo; `recorded_at_utc` repete `issued_at_utc`.

O **registro v1** (o `seal`) tem, nesta ordem: `schema, protocol_id, guardian_service_id, guardian_did, algorithm, envelope_sha256, client_did, vc_sha256, certificate_sha256, issued_at_utc, nonce, ledger_sequence, previous_ledger_hash, record_hash, signature_b64`.
O que foi assinado e resumido são os 13 primeiros campos, nesta ordem, em JSON compacto UTF-8 do `System.Text.Json` com o codificador padrão:
- `"` vira `\u0022`; `\` vira `\\`; `< > & ' + ` e o acento grave viram `\u003C`, `\u003E`, `\u0026`, `\u0027`, `\u002B`, `\u0060`;
- todo caractere fora do ASCII vira `\uXXXX` (hexadecimal maiúsculo); controles usam `\b \t \n \f \r` ou `\uXXXX`; `/` não é escapado;
- ausentes aparecem como `null`; `ledger_sequence` é número; datas no formato `O` do .NET (`2026-09-14T16:14:41.1694039+00:00`).

`record_hash` = SHA-256 desses bytes; `signature_b64` = ECDSA P-256/SHA-256 em DER sobre os mesmos bytes.
A chave pública dos 5 registros não foi localizada: resultado da assinatura é `not_verifiable`, nunca `valid`.

## 5. Verificação do livro
Ao iniciar, a cada `Guardian:VerifyIntervalMinutes` (padrão 60; 10 no compose) e sob pedido. Confere formato, sequência, encadeamento, hash, assinatura, `ledger_id`, nonce e protocolo repetidos, chaves, ponto externo e se nada do que o processo já viu sumiu.
Falha: emissão para (503), consulta continua sobre o que passou na verificação, saúde falha. A emissão só volta após reiniciar com o livro correto; até lá o resultado mostra a primeira falha.

Exceção, só no MySQL: banco fora ou trava de escrita perdida **suspende** a emissão (`unavailable`, `storage_unavailable`)
sem reinício manual. A cada `Guardian:ResumeSeconds` (5; a espera dobra até 30 s nas falhas, que é o atraso máximo da volta) o serviço tenta retomar a
trava exclusiva, recarrega e verifica o livro inteiro contra o último registro visto em memória e o ponto externo. Só
volta se tudo conferir; o único registro a mais aceito é o que ele mesmo tentou gravar sem receber a resposta. Qualquer
outra diferença vira falha que exige reinício. `/health/ready`, `/api/v2/admin/status` e a emissão usam a mesma decisão.

Resultado:
```json
{"status":"intact","records":12,"first_divergent_sequence":null,"reason_code":null,"message":"...","checkpoint_status":"match","checkpoint_sequence":12,"last_verified_at_utc":"...","duration_ms":8}
```
`status`: `intact`, `diverged`, `not_initialized`, `unavailable`.
`checkpoint_status`: `match`, `behind`, `mismatch`, `missing`, `write_failed`, `not_configured`. Só `match` e `behind` permitem emitir.
`status` = `intact` com `reason_code` preenchido significa: livro correto, emissão parada.

| `reason_code` | `status` |
|---|---|
| `null` | `intact` |
| `not_initialized` | `not_initialized` |
| `keyring_missing`, `keyring_invalid`, `ledger_missing` | `diverged` |
| `format`, `sequence`, `ledger_id`, `record_hash`, `key_id`, `signature`, `previous_hash`, `nonce_repeated`, `protocol_repeated` | `diverged` |
| `known_record_lost`, `file_changed`, `changed_during_outage`, `incomplete_line` | `diverged` |
| `checkpoint_invalid`, `truncated_below_checkpoint`, `checkpoint_mismatch` | `diverged` |
| `checkpoint_missing`, `checkpoint_not_configured`, `checkpoint_write_failed` | `intact` |
| `signing_key_unavailable`, `signing_key_not_active` | `intact` |
| `read_error`, `ledger_write_failed`, `not_verified`, `storage_unavailable` | `unavailable` |

## 6. Rotas
Erro: `{"error":{"code":"...","message":"..."}}`, sem detalhe interno. Resposta 429 traz `Retry-After`.
Corpo máximo 8 KB (413). Corpos só em `application/json` (415).

`error.code`: `invalid_request` (400), `unauthorized` e `invalid_login` (401), `invalid_origin`, `invalid_csrf`, `client_mismatch`, `invalid_signature`, `request_expired` (403), `not_found` e `checkpoint_unavailable` (404), `nonce_reused` (409), `gone` (410), `payload_too_large` (413), `unsupported_media_type` (415), `rate_limited` (429), `internal_error` (500), `revocation_pending`, `issuing_blocked` e `storage_unavailable` (503; o segundo com `Retry-After`: banco fora, pedido não confirmado, em qualquer rota que precise dele).
`Host` fora de `AllowedHosts`: 400 sem corpo.

### Públicas
| Rota | Resposta |
|---|---|
| `GET /health/live` | 200 `{"status":"alive","version"}` |
| `GET /health/ready` e `GET /health` | 200 ou 503 `{"status":"ready|not_ready","ledger_status","version"}` |
| `GET /api/v2/guardian/metadata` | `service, version, service_id, guardian_did, algorithm, ledger_id, active_key_id, created_at_utc, keys[]` (mesmos campos do `keyring.json`; só chaves públicas; sem livro, `ledger_id`, `active_key_id` e `created_at_utc` nulos) |
| `POST /api/v2/guardian/seals/verify` | corpo: um selo v2 ou o registro v1 solto (sem envelope). `{"result":"valid|invalid|not_verifiable","checks":{"format","record_hash","signature","in_ledger"},"message"}`; cada item é `pass`, `fail` ou `not_checked` |
| `GET /api/v2/guardian/ledger/checkpoint` | último registro assinado; 404 se ausente ou inválido |
| `GET /.well-known/did.json` | documento `did:web` (`application/did+json`) com todas as chaves do chaveiro em `verificationMethod` e `assertionMethod` (`JsonWebKey2020`, id `<did>#<key_id>`); 404 se o DID configurado não for o do endereço ou não houver livro |

`valid` exige hash, assinatura e presença no livro. Registro v1 que confere com o histórico: `not_verifiable`.

### Cliente (`Authorization: Bearer <credencial>`)
| Rota | Função |
|---|---|
| `POST /api/v2/guardian/seals` | emite; 201 |
| `GET /api/v2/guardian/seals/{protocol_id}` | só os emitidos pela **mesma credencial**; os demais respondem 404 |

Pedido, assinado com Ed25519 pela chave do `client_did` (`did:key:z6Mk...`), sobre a forma canônica do `payload`:
`{"payload":{"schema":"stk.vps-guardian.seal-request.v2","guardian_did","client_did","envelope_sha256","vc_sha256","certificate_sha256","nonce","requested_at_utc"},"client_signature_b64"}`
Horário aceito: até 5 minutos de diferença. A credencial fica ligada a um único `client_did`. Nonce repetido: 409.
Credencial: `stkg_<id>_<segredo de 256 bits>`; guarda-se só o SHA-256 do segredo e ela aparece uma vez.
As rotas `/api/v1/*` respondem 410.

### Painel (cookie de sessão)
A entrada tem **duas etapas** (2.3.0): usuário e senha, depois o código do autenticador. A primeira não abre sessão:
cria um estado pendente no servidor, no cookie `__Host-stkg-pre` (mesmas marcas, `Max-Age` 300), que só vale para as
rotas de `/admin/session/*`, expira em 5 min, morre após 3 tentativas erradas e é usado uma única vez.

Cookie `__Host-stkg`: `HttpOnly`, `Secure`, `SameSite=Strict`, `Path=/`.
Sessão: 30 min parada, 8 h no total. O limite de 8 h vale sempre. `GET /admin/status` e `GET /admin/session` **não** contam como atividade.
`expires_at_utc` é o mais próximo dos dois limites no momento da resposta.
Toda rota que altera algo exige `X-CSRF-Token` e `Origin` igual ao do serviço (`Guardian:PublicOrigin`, ou esquema e `Host` do pedido). As rotas de entrada e recuperação exigem `Origin`.

| Rota | Corpo ou resposta |
|---|---|
| `POST /api/v2/admin/session` | `{"username","password"}` → `{"next":"mfa","expires_at_utc"}` ou, para conta sem MFA, `{"next":"enroll","expires_at_utc","secret","otpauth_uri"}`; falha sempre 401 `invalid_login` com a mesma mensagem |
| `POST /api/v2/admin/session/mfa` | `{"totp_code"}` → sessão `{"username","csrf_token","expires_at_utc","recovery_words"}` |
| `POST /api/v2/admin/session/enroll` | `{"totp_code"}` do segredo novo → sessão + `"words"` (12, únicas). Só depois do código o MFA é gravado |
| `POST /api/v2/admin/session/lost-phone` | "Perdi o celular": `{"words"}` (frase com espaços), com o pendente `mfa` → `{"next":"enroll",...}`. Nada muda até o `enroll` |
| `POST /api/v2/admin/session/recover` | "Esqueci a senha": `{"username","words","totp_code","new_password"}` → sessão + `"words"` novas. Falha sempre 401 `invalid_recovery` |
| `DELETE /api/v2/admin/session/pending` | 204 (desiste da etapa 2) |
| `GET /api/v2/admin/session` | `{"username","csrf_token","expires_at_utc","recovery_words"}`, ou 401 |
| `DELETE /api/v2/admin/session` | 204 |
| `POST /api/v2/admin/recovery-words` | (sessão e CSRF) `{"totp_code"}` novo → `{"words":[12]}`; código errado: 403 `invalid_code` |
| `POST /api/v2/admin/recovery-words/confirm` | (sessão e CSRF) `{}` → 204; sem palavras aguardando: 409 `no_pending_words` |
| `GET /api/v2/admin/status` | `{"server_time_utc","version","service_id","guardian_did","active_key_id","ledger":{resultado da seção 5},"head_hash","issuing_enabled","clients_active"}` |
| `POST /api/v2/admin/ledger/verify` | resultado da seção 5 |
| `GET /api/v2/admin/seals?before=<seq>&limit=<1-100>` | `{"items":[selos],"next_before":n ou null}`, do mais novo ao mais antigo; `limit` padrão 20 |
| `GET /api/v2/admin/seals/{protocol_id}` | selo v2, ou `{"legacy":true,"record":{registro v1 solto}}` |
| `GET /api/v2/admin/history` | `{"items":[registros v1 soltos, seção 4],"record_hash_ok":true,"chain_ok":true,"signature":"not_verifiable"}` |
| `POST /api/v2/admin/seals` | `{"envelope_sha256","vc_sha256","certificate_sha256","nonce"}` → 201 selo, `origin` = `operator`. **Nonce repetido: 409**, mesmo com a emissão bloqueada; reenviar o mesmo nonce nunca emite em dobro |
| `GET /api/v2/admin/clients` | `{"items":[{"credential_id","name","client_did","status":"active|revoked|revocation_pending","created_at_utc","revoked_at_utc","last_used_at_utc"}]}` (`last_used_at_utc` com precisão de 1 min) |
| `POST /api/v2/admin/clients` | `{"name","client_did"}` → 201 item + `"credential"` (única vez) |
| `POST /api/v2/admin/clients/{credential_id}/revoke` | item; vale já na chamada seguinte. Se a gravação falhar: 503 `revocation_pending` (a credencial fica bloqueada em memória, a listagem mostra `revocation_pending`, o serviço repete a gravação e repetir o pedido grava de novo; reinício antes de gravar reativa a credencial) |
| `GET /api/v2/admin/audit?limit=<1-200>` | `{"items":[{"at_utc","actor","action","target","result","remote_ip"}]}`, do mais novo ao mais antigo; `limit` padrão 50 |

`name`: 1 a 100 caracteres (unidades UTF-16, como `maxlength`), sem espaços nas pontas, sem controle, formatação invisível (ex.: inversão de direção) ou quebra de linha.

Registro de acessos: `actor` é o usuário, `client:<credential_id>`, `cli` ou `anonymous`. `action`:
`session.password`, `session.login`, `session.enroll`, `session.lost_phone`, `session.logout`, `mfa.register`,
`password.recover`, `words.generate`, `words.confirm`, `operator.reset`, `client.auth`, `seal.issue`, `seal.view`, `history.view`, `ledger.verify`, `client.create`, `client.revoke`, `ledger.init`, `operator.create`, `operator.disable`, `key.rotate`.
`result`: `ok`, `denied` ou, em `ledger.verify`, o `status` obtido.

Limites por minuto, configuráveis em `Guardian:Limits`: 60 por credencial; 60 por IP nas rotas públicas; **600 por IP na saúde** (cota própria); 300 por IP nas rotas do painel; 20 credenciais inválidas por IP.
Login: 5 falhas em 15 min por usuário e por IP. IPv6 é contado por /64. Senha, código e palavras contam no mesmo
limite (também na recuperação); acertar só a senha não zera o contador do usuário, só o segundo fator.

Erros da entrada: 401 `invalid_login`, `invalid_code`, `invalid_words`, `invalid_recovery`, `login_expired`;
400 `invalid_words_format` (quantidade, lista ou checksum BIP-39; não consulta a conta); 409 `wrong_step`.

### 12 palavras de recuperação
BIP-39 em inglês, 128 bits mais checksum. O servidor não guarda as palavras: guarda o SHA-256 da frase (minúsculas,
um espaço, UTF-8) cifrado com AES-256-GCM e ligado ao usuário e ao hash da senha. Palavras novas só passam a valer
depois de `recovery-words/confirm`. Usar as palavras (senha nova ou MFA novo) invalida as antigas na hora e derruba
as sessões abertas. As palavras sozinhas não dão acesso: sempre há um segundo fator (senha ou código).

## 7. Comandos do serviço
`iniciar-livro`, `criar-operador <usuário>` (senha pedida sem eco ou pela entrada padrão, mínimo 12; o MFA é cadastrado no primeiro acesso ao painel), `redefinir-acesso <usuário>` (perdeu o celular ou a
senha e não tem as palavras: pede senha nova, apaga MFA e palavras e derruba as sessões), `desativar-operador <usuário>`, `trocar-chave`, `verificar-livro`.
Sem `iniciar-livro` antes, o serviço sobe, mas não emite. Se tudo for apagado, ele **não** cria outro livro sozinho.
`iniciar-livro`, `trocar-chave` e `verificar-livro` exigem o serviço parado. `iniciar-livro` exige `Guardian:CheckpointDir` e recusa se existir livro, chaveiro ou ponto.
`trocar-chave`: chave atual em `Guardian:KeyPath`, nova em `Guardian:NewKeyPath`; depois, apontar `KeyPath` para a nova.
Para o MySQL e a implantação: `migrar` (usuário de migração), `exportar-livro <pasta>` (pasta vazia), `importar-livro <pasta>`
(só MySQL vazio; recusa origem não íntegra, sem ponto compatível ou que exija mudar bytes; exige serviço parado) e
`saude [url]` (healthcheck). `importar-livro` registra a ação `ledger.import`.
Saída: 0 certo, 1 erro, 2 livro não íntegro (`verificar-livro`) ou exportação sem chaveiro, 64 uso errado.
Segredos só por variável de ambiente ou entrada padrão, nunca em argumento:
`STK_GUARDIAN_KEY_PASSWORD`, `STK_GUARDIAN_NEW_KEY_PASSWORD`, `STK_GUARDIAN_DATA_KEY` (32 bytes em Base64; obrigatória para o serviço subir),
`STK_GUARDIAN_DB_PASSWORD`, `STK_GUARDIAN_DB_MIGRATION_PASSWORD`. Cada uma aceita a forma `<NOME>_FILE` com o caminho de um arquivo.
`Guardian:Domain` (só o host) define `guardian_did` = `did:web:<host>` e a origem `https://<host>`; na imagem de contêiner é
obrigatório e não tem valor padrão.

## 8. Painel servido pela API
Copiados na compilação de `stk-vps-guardian-ui`: `.html`, `.css`, `.js`, `.svg`, `.woff`, `.woff2`, `.ttf` e as licenças `fonts/*.txt` e `vendor/*.txt`.
Nunca: pastas iniciadas por ponto (ex.: `.arquivo/`), `.py`, `.md`, `node_modules`, `test(s)/`.
CSP `default-src 'self'` (sem script ou estilo embutido e sem `data:`). Sem CORS.

## Mudanças do contrato na 2.3.0
**Incompatível para quem chama o painel por fora:** `POST /admin/session` não aceita mais `totp_code` e não abre
sessão. Rotas novas e `recovery_words` na sessão (seção 6); comando `redefinir-acesso`; `criar-operador` não mostra
TOTP. Esquema MySQL **2** (coluna `guardian_operator.recovery_protected`): rodar `migrar` antes de subir. Livro,
selos, rotas públicas e de cliente e o verificador não mudaram.

## Mudanças do contrato na 2.2.0
Rotas e formatos não mudaram; só o visual do painel.

## Mudanças do contrato na 2.1.2
Acrescentado: `status` `revocation_pending` na listagem de clientes e `error.code` `revocation_pending` (503) na
revogação cuja gravação falhou; resultado `pending` da ação `client.revoke` no registro de acessos.

## Mudanças do contrato na 2.1.1
Acrescentado: `error.code` `storage_unavailable` (503) no lugar de 500 com o banco fora; `reason_code`
`storage_unavailable` e `changed_during_outage`; retomada automática no MySQL (seção 5); `iniciar-livro` falha se
`Guardian:V1LedgerPath` foi informado e o arquivo não existe.

## Mudanças do contrato na 2.1.0
Rotas e formatos existentes não mudaram. Acrescentado: armazenamento MySQL (seção 3), `/.well-known/did.json` (6),
comandos `migrar`, `exportar-livro`, `importar-livro`, `saude`, ação `ledger.import`, segredos `_FILE`, senhas do banco e
`Guardian:Domain` (7). `GET /health/ready` no MySQL responde 503 também sem conexão ou sem a trava de escrita.

## Mudanças em relação à primeira versão deste contrato (23/12/2026)
- Cliente consulta só selos da própria credencial (não de todo o `client_did`).
- `metadata` ganhou `created_at_utc`; saúde ganhou limite próprio; status e sessão não renovam a sessão.
- Nonce repetido responde 409 antes do bloqueio de emissão.
- Detalhados: assinatura sobre os bytes canônicos, formato v1, chaveiro e troca, ponto, `reason_code`, `error.code`, `action`, nome do cliente, arquivos servidos.
