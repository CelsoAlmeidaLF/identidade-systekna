# Painel do VPS Guardian 2.3.0

Painel dos operadores, em HTML, CSS e JavaScript, sem compilação e sem dependências. É servido pela própria API, na mesma origem, com `Content-Security-Policy: default-src 'self'`. Contrato: `../docs/CONTRATO_2.0.md`.

## Telas

Entrar em duas etapas (usuário e senha; depois o código, ou o cadastro do autenticador), Perdi o celular, Esqueci a senha, as 12 palavras (com PDF), Visão geral, Registros (com o histórico da versão 1), Registrar hash, Clientes e Acessos.

## Arquivos que a API precisa servir

Somente estes; `README.md` e `.arquivo/` não devem ser servidos.

| Arquivo | Tipo |
|---|---|
| `index.html` (também em `/`) | `text/html; charset=utf-8` |
| `tokens.css`, `styles.css`, `theme-dark.css` | `text/css` |
| `theme.js`, `api.js`, `kit.js`, `login.js`, `app.js`, `menu.js`, `vendor/qrcode.js` | `text/javascript` |
| `favicon.svg` | `image/svg+xml` |
| `fonts/*.woff2` | `font/woff2` |

As licenças ficam em `fonts/` (OFL) e `vendor/` (`qrcode-generator` 1.4.4, MIT, sem alteração).

## Visual

Design system da STK Wallet SSI (desenho original da versão Electron): `tokens.css` traz o bloco `:root` original sem alterações; `styles.css` aplica os componentes; `theme-dark.css` é o escuro opcional. Fontes Inter e Outfit em `fonts/` (OFL), sem CDN. Ícones Lucide no próprio `index.html`.

## Como se comporta

- Estado desconhecido aparece como `-`.
- Nada fica verde sem confirmação do serviço nos últimos 14 s. "Ligada" exige que saúde e status concordem.
- Cada lista só aceita a resposta do pedido mais novo.
- A cada 8 s consulta `/health/ready` sem cookie, para não prolongar a sessão. Sem resposta, mostra "Sem conexão" em até 13 s e marca os dados como antigos.
- A sessão é encerrada no painel após 30 minutos sem pedidos autenticados.
- Senhas, códigos, chave do MFA e palavras ficam só em memória. O PDF é montado no navegador (`kit.js`) e nada dele é enviado.
- O token CSRF fica só em memória; o `localStorage` guarda apenas o tema (abre sempre no claro, salvo se o escuro foi escolhido no botão).
- Dado do servidor entra na página só como texto.
- O arquivo escolhido em "Registrar hash" é lido no navegador (limite de 512 MB) e não é enviado.
- A credencial de cliente aparece uma vez e é apagada da página ao fechar.

## Desenvolvimento

Rode a API (`../stk-api-vps-guardian`) apontando para esta pasta. O antigo `server.py` foi aposentado porque emitia selo sem login; está em `.arquivo/server-1.x.py` apenas como registro.
