# 17. Auditoria Completa — Bugs, Segurança, Privacidade e Negócio (`v1.8.1`)

> **Data:** 2026-12-24  
> **Escopo:** `07. STK-GOV-IDENTIDADE` (`stk-carteira`, `stk-governanca`, `stk-servicos`, `compartilhado`, `stk-guardian`, `stk-desktop`)  
> **Versão Publicada:** `v1.8.1` (GitHub Pages `main`)

---

## 1. Bugs Críticos Encontrados e Corrigidos

| ID | Gravidade | Localização | Diagnóstico (Root Cause) | Correção Aplicada |
|---|---|---|---|---|
| `BUG-01` | Crítica | `EnvelopeEnvcUseCase.js`, `FileSignatureUseCase.js`, `PrivacidadeSsiViewModel.js` | Chamavam `signJwt(header, payload, key)` em vez da assinatura real do núcleo `signJWT(typ, payload, ses)`. | Corrigido para `signJWT(typ, payload, ses)` em todos os módulos. |
| `BUG-02` | Crítica | `EnvelopeEnvcUseCase.js`, `FileSignatureUseCase.js` | Chamavam `verifyJwt(...)` em vez de `verifyJWT(tok, typ)` e não validavam `verificado.ok`. | Corrigido para `verifyJWT(...)` com validação explícita de `verificado.ok`. |
| `BUG-03` | Crítica | `EnvelopeEnvcUseCase.js` | Chamava `sealMsg(corpo, xPub)` inexistente em `nucleo.js`; a função real é `sealFor(toMb, text)`. | Corrigido para `sealFor(destinatarioXPub.trim(), corpo)`. |
| `BUG-04` | Crítica | `PairwiseDidCodec.js` | Dependia de `edFromSeed`/`didFromEd` inexistentes no escopo global; o núcleo expõe `deriveIdentity(seed, dom)`. | Integrado diretamente com `deriveIdentity(seed32, ...)` + `zeroizarBuffer(seed32)`. |

---

## 2. Segurança & Privacidade (Estado Atual `v1.8.1`)

### Implementado e Validado
- **Criptografia:** WebCrypto nativo (`Ed25519`, `X25519`, `ES256/P-256`, `AES-256-GCM`, `HKDF-SHA256`, `PBKDF2 600k`).
- **CSP Estrita:** `script-src 'sha256-...'` calculado automaticamente por `build.js` nos 3 monólitos.
- **Pinning de Governança:** `SYSTEKNA_GOV_DID_OFICIAL` pronto em `nucleo.js` e validado em `filas.js`.
- **Privacidade:** `SdJwtCodec` (divulgação seletiva SHA-256), `PairwiseDidCodec` (DIDs anti-correlação por `serviceId` + `epoch`), `KycZkProofCodec` (commitment SHA-256 sem PII), `CanonicalJsonCodec` (JCS + anti-prototype pollution) e `zeroizarBuffer` + expurgo automático no `autoLock`.
- **Notarização & Arquivos:** `GuardianNotaryAdapter` (metadados, selos, ledger, checkpoints, âncora pública), `EnvelopeEnvcUseCase` (com cifra X25519 opcional e PDF) e `FileSignatureUseCase` (assinar e verificar binários).

### Riscos Mapeados Dependentes de Infraestrutura Externa (Pré-Produção)
1. **`firebase/firestore.rules` (CVSS 8.2):** ainda em modo PoC sem Auth para `delete` nas filas e `update` em `diretorio/{d}`.
2. **Origem Compartilhada GitHub Pages:** migrar para subdomínios próprios (`*.systekna.com.br`) com TLS 1.3 antes de dados reais.
3. **Pinning Ativo:** preencher `SYSTEKNA_GOV_DID_OFICIAL` assim que a chave raiz definitiva da Systekna for gerada.
4. **Deploy VPS `stk-guardian`:** publicar via `stk-guardian/implantacao/` (Docker + MySQL + Nginx TLS 1.3 + backup cifrado).

---

## 3. Validação
- `npm run build && npm run build:check` → 4/4 arquivos em dia (`v1.8.1`, `sw.js` = `systekna-1.8.1`).
- Sintaxe JS validada nos 3 monólitos (`carteira-`, `governanca-`, `servicos-systekna.html`).
- `dotnet build` em `stk-guardian/stk-api-vps-guardian` → 0 erros, 0 avisos.
