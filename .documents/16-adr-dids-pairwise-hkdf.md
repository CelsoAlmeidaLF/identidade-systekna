# 16. ADR — DIDs Pairwise por Serviço via HKDF-SHA256

> **Status:** Aprovado e Implementado (`v1.5.1`)  
> **Data:** 2026-12-24  
> **Escopo:** `compartilhado/src/architecture/PairwiseDidCodec.js` (`stk-carteira` e `stk-servicos`)

---

## 1. Contexto e Problema

Quando um titular utiliza o mesmo `did:key` em múltiplos aplicativos da Systekna (ZION Agenda, FINANC, Fitness, Escolinha), qualquer correlação de logs ou vazamento em dois bancos permite cruzar o histórico do mesmo usuário.

---

## 2. Decisão Arquitetural (Derivação Determinística HKDF-SHA256)

A partir da mesma **seed BIP-39** (12 palavras) do titular, cada serviço recebe uma chave `Ed25519` e um `did:key:z6Mk...` exclusivos, derivados deterministicamente via **HKDF-SHA256**:

$$\text{seed}_{\text{app}} = \text{HKDF-SHA256}(\text{IKM}=\text{seed},\ \text{salt}=\text{"systekna-ssi-pairwise-salt-v1"},\ \text{info}=\text{"systekna:pairwise:v1:"} \parallel \text{serviceId} \parallel \text{":"} \parallel \text{epoch})$$

### Catálogo de `serviceId` Canônicos (Imutáveis)

| Aplicativo Systekna | `serviceId` Canônico | Exemplo de Saída |
|---|---|---|
| ZION Agenda | `zion-agenda` | `did:key:z6Mk_ZION...` |
| FINANC | `financ-app` | `did:key:z6Mk_FINANC...` |
| Fitness | `fitness-app` | `did:key:z6Mk_FITNESS...` |
| Escolinha | `escolinha-app` | `did:key:z6Mk_ESCOLINHA...` |

- Regra de validação: `/^[a-z0-9][a-z0-9-]{1,48}$/`.
- **Zero-Trace:** o buffer intermediário `seed32` é zerado (`zeroizarBuffer`) imediatamente após derivar o par de chaves `Ed25519`.

---

## 3. Propriedades de Segurança e Recuperação

1. **Anti-Correlação:** bancos ou logs de dois apps diferentes não conseguem vincular os DIDs ao mesmo titular.
2. **Recuperação Zero-State (BIP-39):** ao restaurar as 12 palavras em um novo aparelho, basta o `serviceId` canônico (lido no QR Code do app) para rederivar exatamente o mesmo `did:key`.
3. **Rotação Isolada (`epoch`):** incrementar `epoch` (`1` → `2`) rotaciona apenas a identidade daquele serviço específico sem invalidar os crachás dos demais aplicativos.
