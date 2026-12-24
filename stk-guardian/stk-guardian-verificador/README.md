# STK Guardian Verificador 1.0.0

Verificador independente do STK VPS Guardian 2.0. Foi escrito só a partir de `../docs/CONTRATO_2.0.md`,
sem código compartilhado com o serviço. Funciona sem internet e sem a API (só `buscar-ponto` usa rede).

## Instalar

Python 3.12, Linux. O ambiente virtual fica fora do projeto.

```bash
python3.12 -m venv ~/.local/share/stk-guardian-verificador/venv
~/.local/share/stk-guardian-verificador/venv/bin/pip install -r requirements.txt
```

## Usar

Rode de dentro desta pasta (`-B` evita gravar cache nela):

```bash
V="$HOME/.local/share/stk-guardian-verificador/venv/bin/python -B -m stk_guardian_verificador"

# um selo (v2; o v1 só é verificável com a chave pública)
$V selo selo.json --chaveiro keyring.json [--key-id p256-...] [--envelope arquivo.envc]
$V selo selo-v1.json [--chave-publica chave-v1.pem]

# o livro inteiro: pasta do serviço (ou cópia) ou o arquivo .jsonl
$V livro /copia/do/DataDir --chaveiro keyring.json --checkpoint /pontos [--chave-publica chave-v1.pem]

# guardar o último registro assinado, FORA do servidor
$V buscar-ponto --url https://servidor --destino /pontos [--chaveiro keyring.json]
```

Opções comuns: `--primeira-chave <key_id>` e `--json`. `--checkpoint` aceita um `checkpoint.json`
ou a pasta de pontos do `buscar-ponto` (neste caso, todos os pontos são conferidos).

| Saída | Significado |
|---|---|
| 0 | válido |
| 1 | inválido (divergência, adulteração, recusa) |
| 2 | não foi possível verificar (arquivo, chave, rede, uso errado) |

## O que prova e o que não prova

| Comando | Prova | Não prova |
|---|---|---|
| `selo` | o conteúdo não mudou desde a assinatura pela chave do chaveiro | que o selo está no livro; de quem é a chave; que o horário é verdadeiro |
| `livro` sem `--checkpoint` | formato, sequência, encadeamento, hashes, assinaturas, nonces e troca de chaves | que o final não foi cortado ou o livro reescrito por quem tem a chave |
| `livro` com `--checkpoint` | o anterior, e que o livro ainda contém o que foi ancorado fora | nada sobre registros posteriores ao último ponto |
| `buscar-ponto` | o ponto foi assinado pela cadeia de chaves e não recuou | que os registros do livro são íntegros (rode `livro`) |

- O chaveiro vem do mesmo servidor. Anote o `key_id` da primeira chave por outro meio (por exemplo,
  na tela do `iniciar-livro`) e use `--primeira-chave`. Sem isso a saída avisa. O `buscar-ponto` grava a
  primeira chave vista em `ancora.json` e recusa se ela mudar (confiança no primeiro uso).
- Livro v1: hash e encadeamento são conferidos; sem a chave pública a assinatura é
  `not_verifiable` e o resultado nunca é válido. Na pasta do serviço, o histórico v1 aparece à parte e não
  muda o resultado do livro v2 quando seus hashes conferem. O v1 não tem ponto de controle.
- Livro vazio sem ponto de controle dá saída 2.
- Prefira verificar uma cópia: uma linha sendo gravada pelo serviço aparece como incompleta (saída 1).
- A pasta de pontos só protege se o servidor não puder escrever nela. A ferramenta nunca apaga pontos.

## Agendar `buscar-ponto` (exemplo, não ativado)

Na máquina que guarda os pontos, `crontab -e`, de hora em hora:

```cron
# 7 * * * * cd "/caminho/stk-guardian-verificador" && "$HOME/.local/share/stk-guardian-verificador/venv/bin/python" -B -m stk_guardian_verificador buscar-ponto --url https://servidor --destino "$HOME/guardian-pontos" --primeira-chave p256-... >> "$HOME/guardian-pontos.log" 2>&1 || logger -p user.err "Guardian: ponto NAO guardado"
```

A linha está comentada de propósito. Saída 1 pede investigação imediata.

## Testes

```bash
python3.12 -m venv /tmp/venv-guardian && /tmp/venv-guardian/bin/pip install -r requirements-dev.txt
PYTHONDONTWRITEBYTECODE=1 /tmp/venv-guardian/bin/python -m pytest -q
```

As chaves dos testes são geradas em memória. `tests/test_real_v1.py` lê, sem alterar, o livro v1 real do
projeto da API e é pulado se ele não existir.
