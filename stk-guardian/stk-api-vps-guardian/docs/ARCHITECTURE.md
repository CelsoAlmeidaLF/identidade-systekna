# Arquitetura - stk-api-vps-guardian 2.3

Hexagonal, um projeto por camada; as dependências apontam para dentro.

| Projeto | Conteúdo |
|---|---|
| `Stk.Guardian.Domain` | forma canônica, selo v2 e v1, chaveiro, ponto de controle, verificação da cadeia (pura), `did:key` |
| `Stk.Guardian.Application` | `LedgerService` (estado, bloqueio, emissão, verificação), verificação de selo, operadores, entrada pendente, palavras de recuperação (BIP-39), TOTP, sessões, credenciais, limites; portas |
| `Stk.Guardian.Infrastructure` | arquivos (livro, chaveiro, ponto, operadores, credenciais, acessos), PEM, Ed25519 (BouncyCastle), PBKDF2, AES-GCM |
| `Stk.Api.VpsGuardian` | rotas, filtros de autenticação, cabeçalhos, painel estático, comandos; sem regra de negócio |

## Armazenamento

`IGuardianStorage` (Infrastructure) entrega as portas de livro, chaveiro, operadores, credenciais e acessos, por
configuração: `FileStorage` (JSONL) ou `MySqlStorage`. Os dois livros compartilham o índice em memória (`LedgerIndex`);
a regra de verificação continua só no domínio. Ponto e histórico v1 são arquivos nos dois modos.

No MySQL: uma linha por registro com os bytes canônicos, `seq` como chave primária, índices únicos em nonce e protocolo.
A trava (`GET_LOCK`) pertence à sessão que faz as escritas: sessão perdida significa trava perdida e nada mais é gravado.
Erros do banco viram `IOException`, que a aplicação já trata como falha fechada. A inserção de um registro é uma
transação (um comando), confirmada antes do ponto externo.

Emissão, uma de cada vez: nonce, bloqueio, chave ativa, arquivo inalterado (tamanho, data e última linha), ponto externo
coerente, assinatura, gravação com `fsync`, ponto externo (arquivo temporário, `fsync`, troca de nome).
Verificação: cópia do conteúdo tirada sob a trava da emissão, análise fora dela, assinaturas em paralelo.

A checagem antes de emitir é barata e não lê o meio do arquivo. Uma alteração antiga que preserve tamanho e data
só aparece na verificação (periódica, sob pedido ou ao iniciar); a emissão não a encobre, pois só acrescenta ao final.

## Falha fechada

Qualquer divergência, erro de gravação ou problema de chave bloqueia a emissão até reiniciar. Consultas continuam sobre
o que passou na verificação. O índice só recebe registros verificados.

No MySQL, perder o banco ou a trava só suspende. `LedgerService` é a única fonte de "pode emitir" (saúde, status e
emissão). `StorageRecovery` retoma a trava numa sessão nova, marcada por um segundo `GET_LOCK` de nome aleatório (os
números de conexão recomeçam após um reinício do MySQL), relê tudo e compara com a memória e com o ponto antes de
liberar. No modo arquivo não há retomada.
