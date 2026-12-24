# VPS Guardian 2.3.0 (`10. STK-VPS-GUARDIAN`)

Emite selos assinados para hashes de documentos e guarda cada selo em um livro encadeado. Recebe só hashes, DID, nonce e assinatura; nunca o documento.

| Pasta | Conteúdo |
|---|---|
| `stk-api-vps-guardian/` | API em .NET 10, que também serve o painel. Instalação e operação no README dela |
| `stk-vps-guardian-ui/` | Painel dos operadores |
| `stk-guardian-verificador/` | Ferramenta em Python que confere selos e livro sem depender da API |
| `implantacao/` | Docker, compose de homologação, Nginx, cópia cifrada e o guia passo a passo |
| `testes-integrados/` | Testes no Chrome em HTTPS (três partes juntas; entrada, MFA, palavras e PDF), e MySQL descartável |
| `docs/CONTRATO_2.0.md` | Formatos e rotas |

## Estado

Testado só neste computador, com chaves descartáveis, em modo arquivo e em MySQL 8.4.13. **Não foi publicado.** A pasta `implantacao/` ainda não foi executada: não há Docker neste computador, e Nginx, cópia e restauração não foram ensaiados. Falta também a VPS e a cópia do último registro em outra máquina.

O livro 2.0 começa do zero. Os 5 registros da versão 1 continuam como histórico; a assinatura deles não pode ser conferida, porque a chave pública não foi localizada.

As rotas `/api/v1/*` respondem 410, e o antigo `server.py` foi retirado de uso.

## Teste da entrada no painel

`testes-integrados/login-tela.mjs` percorre cadastro do MFA, 12 palavras, PDF e recuperação a 1440 e 360 px e
decodifica os QR Codes. Exige o mesmo do teste integrado, mais `pdftotext`, `pdftoppm` e
`STK_QR_PYTHON` (python com `zxing-cpp` e `pillow`): `node --experimental-websocket <projeto>/testes-integrados/login-tela.mjs <projeto>`.

## Limites

- O livro mostra adulteração; não a impede. Quem tiver a chave de assinatura e acesso de escrita ao livro e à cópia externa pode reescrever tudo.
- O horário do selo é o do servidor, sem autoridade de tempo externa.

## Teste integrado

Exige Node 22, Chrome, OpenSSL e a API compilada (`dotnet build -c Release`). Em uma pasta temporária vazia:

```bash
P="/caminho/10. STK-VPS-GUARDIAN"
mkdir -p data ponto shots && chmod 700 data ponto
python3 -m venv venv && venv/bin/pip install -r "$P/stk-guardian-verificador/requirements.txt"
openssl req -x509 -newkey rsa:2048 -nodes -days 2 -subj /CN=localhost \
  -addext subjectAltName=DNS:localhost -keyout tls.k -out tls.crt
cp "$P/testes-integrados/e2e.mjs" . && node e2e.mjs "$P"
```

No Node 20, use `node --experimental-websocket`. Para rodar em MySQL, suba o servidor de teste com
`testes-integrados/mysql-local.sh` e defina `STK_E2E_MYSQL_PORT`, `STK_E2E_MYSQL_PASSWORD` e `MYSQL` (cliente).
