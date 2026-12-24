# Changelog

## 2.3.0 - 2026-12-24

### Adicionado
- Entrada em duas etapas: usuário e senha, depois o código do autenticador.
- Cadastro do MFA na própria tela (QR Code e chave em texto), ativado só depois de um código válido.
- 12 palavras de recuperação (BIP-39) com folha em PDF gerada no navegador (palavras, SHA-256 e QR Code).
- "Esqueci a senha" (palavras e código) e "Perdi o celular" (senha e palavras); comando `redefinir-acesso`.

### Alterado
- Painel: menu lateral recolhível e gaveta no celular pelo botão de três linhas; subtítulo no cabeçalho; resumo com 3
  cartões por linha a partir de 1100px; cabeçalho do celular em uma linha; letra de código só em hash, chave e
  identificadores; cartões, formulários e tabelas no desenho da STK Wallet SSI.
- `criar-operador` pede só a senha. Operadores existentes continuam com o MFA que já têm.
- **Incompatível:** `POST /api/v2/admin/session` não aceita mais `totp_code`.
- Esquema MySQL 2: rodar `migrar` antes de subir. O 2.2.0 recusa o banco já migrado.
- Sessão também cai quando o MFA é cadastrado de novo.

## 2.2.0 - 2026-12-24

### Alterado
- Painel com o design system original da STK Wallet SSI (versão Electron): tokens, cabeçalho, menu lateral, barra inferior
  abaixo de 961px, cartões, tabelas, janelas, avisos e selos. Textos, ids e rotas não mudaram.
- O painel abre sempre no tema claro; o escuro é opção do botão de tema (`theme-dark.css`).
- Fontes Inter e Outfit locais no lugar de Space Grotesk e IBM Plex Mono (licenças OFL em `fonts/`).
  API, livro e autenticação não mudaram.

## 2.1.2 - 2026-12-23

### Corrigido
- Revogação cuja gravação falha: 503 `revocation_pending`, credencial bloqueada na hora, gravação repetida pelo
  serviço até confirmar e também ao repetir o pedido; a lista e o painel mostram "Revogação pendente de gravação".
  No modo arquivo respondia 500. Limite: reiniciar antes de gravar reativa a credencial.
- Guia, seção 10: o ensaio da cópia usa pasta de segredos, usuários e banco próprios, num subshell.
- Painel: o aviso da verificação (agora com a hora) e o quadro do ponto perdem o verde sem confirmação ou com a
  emissão parada.

## 2.1.1 - 2026-12-23

### Corrigido
- Painel mostrava "Ligada" e "Livro íntegro" com a emissão parada: saúde, status e emissão passam a usar a mesma
  decisão, com motivo; o painel reflete queda e volta em um batimento e não fica verde sem confirmação recente.
- Painel: resposta antiga não sobrescreve mais a nova (estado, selos, histórico, clientes, acessos, busca).
- Banco fora respondia 500: agora 503 `storage_unavailable`, sem detalhe interno; tentativas de login durante a queda
  não contam para o limite.
- Cópia: o `.sha256` guarda só o nome; a restauração funciona com o arquivo movido, avisa quando não há `.sha256` e
  aceita a cópia já decifrada. Os modelos SQL e o guia servem para um MySQL limpo.
- `GUARDIAN_PROXY` (proxy confiável) separado de `GUARDIAN_GATEWAY` (rede).
- `iniciar-livro` para quando o arquivo v1 configurado não existe.
- `_` no nome do banco deixou de ser curinga nas permissões.
- Teste de exportação não passa mais sem o verificador.

### Adicionado
- Retomada automática no MySQL depois de queda ou reinício do banco, só com o livro inteiro conferido
  (`Guardian:ResumeSeconds`).
- `testes-integrados/painel-estado.mjs`.

### Alterado
- O compose confere o livro a cada 10 minutos (`GUARDIAN_VERIFICAR_MINUTOS`). Custo medido com 100 mil registros em
  16 núcleos: 2,6 a 3 s, 15 a 17 s de processador, emissão esperando até 1,6 s.

## 2.1.0 - 2026-12-23

### Adicionado
- Armazenamento em MySQL 8.4 (`Guardian:Storage=mysql`), com usuários de serviço, migração e cópia separados e uma só
  instância escrevendo. O modo arquivo continua igual.
- Comandos `migrar`, `exportar-livro`, `importar-livro` e `saude`.
- `/.well-known/did.json` (`did:web`) e `Guardian:Domain`, obrigatório na imagem.
- Segredos por arquivo (`*_FILE`).
- Pasta `implantacao/`: Dockerfile, compose de homologação, exemplo de Nginx, cópia cifrada, restauração e guia.

### Alterado
- `fsync` de diretório chama `libc.so.6`, nome presente nas imagens de execução.

## 2.0.0 - 2026-12-23

Incompatível com a 1.x: as rotas `/api/v1/*` respondem 410 e a chave de API única deixou de existir.

### Adicionado
- Selo v2 em forma canônica com `key_id`, chaveiro com troca autorizada pela chave anterior e último registro assinado fora da pasta de dados.
- Verificação do livro ao iniciar, periódica e sob pedido; bloqueio de emissão; saúde separada em `live` e `ready`.
- Login com senha (PBKDF2-SHA512) e TOTP, sessão no servidor, CSRF, `Origin` e `Host`.
- Credencial por cliente com revogação e pedido assinado Ed25519; limites; registro de acessos.
- Painel servido pela API, OpenAPI em desenvolvimento, coleção Postman e testes.

### Alterado
- .NET 10; arquitetura em quatro projetos; sem CORS.

### Removido
- Carga de chave pelo repositório de certificados do Windows.
