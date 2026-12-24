# 15. Arquitetura Unificada — MVP 1 (`07. STK-GOV-IDENTIDADE`)

> **Data:** 2026-12-24  
> **Escopo:** Definição oficial de fronteiras do MVP 1 e integração do `stk-guardian` (Notarização Remota Zero-Knowledge).

---

## 1. Fronteiras e Responsabilidades do MVP 1

| Módulo | Público / Dono | Responsabilidade Exclusiva |
|---|---|---|
| **`stk-governanca/`** | **Exclusivo Systekna** | Autoridade raiz (`did:key` oficial da Systekna): homologa identidades, aprova/revoga apps da Systekna e audita o ledger do `stk-guardian`. |
| **`stk-servicos/`** | **Serviços e Apps Systekna** | Cadastra os aplicativos desenvolvidos pela Systekna (ZION Agenda, FINANC, Fitness, Escolinha), emite crachás (`cv:key`) com permissões granulares e valida acessos. |
| **`stk-carteira/`** | **Clientes e Usuários Finais** | Carteira do titular: guarda `did:key`, crachás de acesso aos apps da Systekna, cofre cifrado local e backup em 12 palavras (BIP-39). |
| **`stk-guardian/`** | **Infraestrutura Systekna (Opcional)** | API .NET Notarial (`stk-api-vps-guardian`) + Dashboard (`stk-vps-guardian-ui`) + Verificador. Emite selos ECDSA P-256 em ledger *append-only* recebendo apenas hashes (`envelopeSha256`, `clientDid`, `nonce`). |

---

## 2. Hierarquia de Confiança em 2 Camadas (Aprovada)

```mermaid
flowchart TD
    subgraph L1["Camada Superior — Raiz & Cartório (Exclusivo Systekna)"]
        G["stk-governanca<br/>Chave Raiz (Hardware Binding: YubiKey, Passkey ou ESP32)"]
        N["stk-guardian<br/>Notário 24/7 (VPS KeyStore/DPAPI + Ledger Append-Only)"]
        G -->|"Autoriza & Audita"| N
    end

    subgraph L2["Camada Operacional — Dia a Dia (Zero Atrito)"]
        S["stk-servicos<br/>Apps Systekna (ZION, FINANC, Fitness...)"]
        C["stk-carteira<br/>Clientes & Usuários (BIP-39 + PIN/Biometria)"]
        S <-->|"Crachás cv:key, QR Code, .envc, smsg1."| C
    end

    G -->|"Credencia & Revoga Apps"| S
    S -.->|"Carimba hashes críticos"| N
    C -.->|"Carimba/verifica selos .envc"| N
```

---

## 3. Contrato do Adapter Notarial (`GuardianNotaryAdapter`)

Localização: `compartilhado/src/architecture/GuardianNotaryAdapter.js`.

- **Modo Offline (Padrão):** se `baseUrl` não estiver configurado, todas as operações da carteira e dos serviços continuam 100% offline sem erro.
- **Modo Guardian Ativo:**
  - `SelarHash({ envelopeSha256, clientDid, vcSha256, certificateSha256, nonce })` → `POST /api/v1/guardian/seals`
  - `ConsultarSelo(protocolId)` → `GET /api/v1/guardian/seals/{protocolId}`
  - `ConsultarUltimoLedger()` → `GET /api/v1/guardian/ledger/latest`
  - `ObterMetadados()` → `GET /api/v1/guardian/metadata`

---

## 4. Roadmap de Entregas

### P0 — Segurança e Estabilidade
- [x] Integrar `stk-guardian/` dentro de `07. STK-GOV-IDENTIDADE/`.
- [x] Proteger `.gitignore` contra vazamento de chaves `.pem`, `bin/`, `obj/` e ledgers locais.
- [x] Criar `GuardianNotaryAdapter.js` (Zero-Knowledge, opcional).
- [ ] Restringir `firebase/firestore.rules` com autenticação antes de uso em produção.
- [ ] Fixar o `did:key` oficial da Governança Systekna (pinning) em `compartilhado/`.

### P1 — Funcionalidades MVP 1
- [ ] Painel de consulta do ledger Guardian dentro de `stk-governanca`.
- [ ] Catálogo oficial de apps Systekna em `stk-servicos`.
- [ ] Fluxo de selagem notarial opcional em `stk-servicos` e verificação de selo em `stk-carteira`.

### P2 — Empacotamento Desktop
- [ ] Empacotar `carteira-systekna.html` com o shell Electron (`11. STK-WALLET-SSI/electron`) para Zorin OS (`.deb` / `AppImage`).
