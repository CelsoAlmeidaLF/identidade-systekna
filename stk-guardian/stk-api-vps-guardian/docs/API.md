# API do Guardian 2.0

A definição completa de campos, erros, limites e `reason_code` está no [contrato](../../docs/CONTRATO_2.0.md).
Base local: `https://localhost:5443`. OpenAPI e Swagger UI em `/swagger`, só com `ASPNETCORE_ENVIRONMENT=Development`.
Erro: `{"error":{"code":"...","message":"..."}}`. Valores `...` abaixo são exemplos a preencher.

## Públicas

| Método e URL | Pedido | Resposta | Erros |
|---|---|---|---|
| `GET /health/live` | | `{"status":"alive","version":"2.3.0"}` | 429 |
| `GET /health/ready`, `GET /health` | | `{"status":"ready","ledger_status":"intact","version":"2.3.0"}` | 503 (mesmo formato, `not_ready`), 429 |
| `GET /api/v2/guardian/metadata` | | `{"service":"stk-api-vps-guardian","version":"2.3.0","service_id":"...","guardian_did":"...","algorithm":"ECDSA-P256-SHA256","ledger_id":"...","active_key_id":"p256-...","created_at_utc":"...","keys":[...]}` | 429 |
| `GET /.well-known/did.json` | | documento `did:web` (`application/did+json`) com as chaves do chaveiro | 404, 429 |
| `POST /api/v2/guardian/seals/verify` | selo v2 `{"payload":{...},"record_hash":"...","signature_b64":"..."}` ou registro v1 solto | `{"result":"valid","checks":{"format":"pass","record_hash":"pass","signature":"pass","in_ledger":"pass"},"message":"..."}` | 400, 413, 415, 429 |
| `GET /api/v2/guardian/ledger/checkpoint` | | `{"payload":{"schema":"stk.vps-guardian.checkpoint.v1","ledger_id":"...","sequence":12,"record_hash":"...","key_id":"p256-...","created_at_utc":"..."},"signature_b64":"..."}` | 404, 429 |

## Cliente (`Authorization: Bearer stkg_<id>_<segredo>`)

`POST /api/v2/guardian/seals` → 201

```json
{"payload":{"schema":"stk.vps-guardian.seal-request.v2","guardian_did":"did:web:guardian.systekna.local",
  "client_did":"did:key:z6Mk...","envelope_sha256":"<64 hex>","vc_sha256":null,"certificate_sha256":null,
  "nonce":"<16 a 128 [A-Za-z0-9_-]>","requested_at_utc":"2026-12-23T18:00:00.000Z"},
 "client_signature_b64":"<Ed25519 sobre a forma canônica do payload>"}
```

Resposta: o selo (`payload`, `record_hash`, `signature_b64`).
Erros: 400 formato, 401 credencial, 403 `client_mismatch` / `invalid_signature` / `request_expired`, 409 `nonce_reused`, 413, 415, 429, 503 `issuing_blocked` ou `storage_unavailable` (banco fora).

`GET /api/v2/guardian/seals/{protocol_id}` → 200 selo. Erros: 401, 404 (inexistente ou de outra credencial), 429.

## Painel

Entrada em duas etapas: a senha cria o cookie pendente `__Host-stkg-pre` (5 min, 3 erros, uso único), que não dá
acesso a nada; o código TOTP abre a sessão no cookie `__Host-stkg`. `POST` e `DELETE` exigem `Origin`; com sessão,
também `X-CSRF-Token`. Erros comuns: 401 sem sessão, 403 `invalid_origin` / `invalid_csrf`, 429.

| Método e URL | Pedido | Resposta | Erros próprios |
|---|---|---|---|
| `POST /api/v2/admin/session` | `{"username":"...","password":"..."}` | `{"next":"mfa"\|"enroll","expires_at_utc":"...","secret":null,"otpauth_uri":null}` | 400, 401 `invalid_login`, 429 |
| `POST /api/v2/admin/session/mfa` | `{"totp_code":"123456"}` | `{"username","csrf_token","expires_at_utc","recovery_words"}` | 401 `invalid_code` / `login_expired`, 409 `wrong_step` |
| `POST /api/v2/admin/session/enroll` | `{"totp_code":"123456"}` | sessão + `"words":[12]` | idem |
| `POST /api/v2/admin/session/lost-phone` | `{"words":"w1 w2 ... w12"}` | `{"next":"enroll",...}` | 400 `invalid_words_format`, 401 `invalid_words` / `login_expired` |
| `POST /api/v2/admin/session/recover` | `{"username","words","totp_code","new_password"}` | sessão + `"words":[12]` | 400, 401 `invalid_recovery`, 429 |
| `DELETE /api/v2/admin/session/pending` | | 204 | |
| `GET /api/v2/admin/session` | | `{"username","csrf_token","expires_at_utc","recovery_words"}` | |
| `DELETE /api/v2/admin/session` | | 204 | |
| `POST /api/v2/admin/recovery-words` | `{"totp_code":"123456"}` | `{"words":[12]}` | 403 `invalid_code`, 429 |
| `POST /api/v2/admin/recovery-words/confirm` | `{}` | 204 | 409 `no_pending_words` |
| `GET /api/v2/admin/status` | | `{"server_time_utc","version","service_id","guardian_did","active_key_id","ledger":{...},"head_hash","issuing_enabled","clients_active"}` | |
| `POST /api/v2/admin/ledger/verify` | sem corpo | `{"status","records","first_divergent_sequence","reason_code","message","checkpoint_status","checkpoint_sequence","last_verified_at_utc","duration_ms"}` | |
| `GET /api/v2/admin/seals?before=10&limit=20` | | `{"items":[selos],"next_before":null}` | 400 |
| `GET /api/v2/admin/seals/{protocol_id}` | | selo v2 ou `{"legacy":true,"record":{...}}` | 404 |
| `GET /api/v2/admin/history` | | `{"items":[...],"record_hash_ok":true,"chain_ok":true,"signature":"not_verifiable"}` | |
| `POST /api/v2/admin/seals` | `{"envelope_sha256":"...","vc_sha256":null,"certificate_sha256":null,"nonce":"..."}` | 201 selo | 400, 409, 415, 503 |
| `GET /api/v2/admin/clients` | | `{"items":[{"credential_id","name","client_did","status","created_at_utc","revoked_at_utc","last_used_at_utc"}]}` | |
| `POST /api/v2/admin/clients` | `{"name":"...","client_did":"did:key:z6Mk..."}` | 201 item + `credential` | 400, 415 |
| `POST /api/v2/admin/clients/{credential_id}/revoke` | sem corpo | item | 404, 503 `revocation_pending` (bloqueada, ainda não gravada: confira na lista) |
| `GET /api/v2/admin/audit?limit=50` | | `{"items":[{"at_utc","actor","action","target","result","remote_ip"}]}` | 400 |

`/api/v1/*` responde 410.
