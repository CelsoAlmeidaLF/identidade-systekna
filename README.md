# 🆔 Identidade Soberana Systekna

> **Versão Oficial:** v1.2.3 · MVP em desenvolvimento  
> **Arquitetura:** Client-side Zero-Knowledge · Criptografia Assimétrica (Ed25519 / X25519) · Identidades Descentralizadas (`did:key`) e Credenciais Verificáveis (`cv:key`)  
> **Publicação:** [GitHub Pages](https://celsoalmeidalf.github.io/identidade-systekna/)  

---

## 🏛️ O Ecossistema

O projeto é composto por três aplicações web estáticas (PWA), independentes e sem dependência de servidor para persistência ou validação de assinaturas:

| App | Artefato Publicado | Código-Fonte | Público-Alvo | Função Principal |
| :--- | :--- | :--- | :--- | :--- |
| **Carteira de Identidades** | [`carteira-systekna.html`](carteira-systekna.html) | [`stk-carteira/`](stk-carteira) | Titular / Cidadão | Guarda identidades soberanas (`did:key`), crachás (`cv:key`), cofre cifrado local e backup em 12 palavras (BIP-39 / STK1). |
| **Governança Systekna** | [`governanca-systekna.html`](governanca-systekna.html) | [`stk-governanca/`](stk-governanca) | Equipe Systekna | Homologa novas identidades e aprova serviços organizacionais autorizados a emitir crachás. |
| **Serviços Systekna** | [`servicos-systekna.html`](servicos-systekna.html) | [`stk-servicos/`](stk-servicos) | Organizações / Empresas | Gerencia apps corporativos, emite crachás com permissões granulares e valida acessos na portaria em tempo real via QR Code. |

---

## 📂 Estrutura de Pastas

```
IDENTIDADE/
├── carteira-systekna.html      # Monólito compilado da Carteira (HTML + CSS + JS inline)
├── governanca-systekna.html    # Monólito compilado da Governança
├── servicos-systekna.html      # Monólito compilado de Serviços e Portaria
├── sw.js                       # Service Worker com cacheversioning automático
├── index.html                  # Landing page de seleção de aplicativos
├── stk-carteira/               # Código-fonte modular da Carteira (src/ e tests/)
├── stk-governanca/             # Código-fonte modular da Governança (src/ e tests/)
├── stk-servicos/               # Código-fonte modular de Serviços (src/ e tests/)
├── compartilhado/              # Núcleo comum (crypto, QR, base58, build scripts e node_modules)
├── .documents/                 # Especificação técnica detalhada (00 a 14, MOC, specs)
├── firebase/                   # Regras de segurança Firestore (firestore.rules)
├── icons/ & fonts/             # Assets estáticos de PWA e tipografia
└── package.json                # Scripts de orquestração raiz
```

---

## 🛠️ Comandos de Build & Testes

Na raiz do projeto `IDENTIDADE/`:

```bash
# Conferir se os monólitos publicados (.html) estão sincronizados com o código-fonte
npm run build:check

# Recompilar os monólitos HTML após editar stk-<app>/src/ ou compartilhado/src/
npm run build

# Executar a suíte completa de testes automatizados E2E (Playwright)
npm test
```

---

## 📑 Documentação Técnica

A especificação completa está disponível na pasta [`.documents/`](.documents/README.md) e na central unificada do workspace [`../.documents/IDENTIDADE/`](../.documents/IDENTIDADE):

- [00. Apresentação do Produto](.documents/00-apresentacao.md)
- [01. Arquitetura, Derivação de Chaves e Criptografia](.documents/01-arquitetura.md)
- [02. Requisitos Funcionais](.documents/02-requisitos-funcionais.md)
- [03. Requisitos Não Funcionais](.documents/03-requisitos-nao-funcionais.md)
- [04. Regras de Negócio](.documents/04-regras-de-negocio.md)
- [05. Regras Técnicas e CSP](.documents/05-regras-tecnicas.md)
- [06. Critérios de Aceite](.documents/06-criterios-de-aceite.md)
- [07. Estratégia de Testes Automatizados](.documents/07-testes.md)
- [10. Manual de Uso e Homologação](.documents/10-manual-de-uso.md)
