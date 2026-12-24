#!/usr/bin/env bash
# Restaura uma cópia num banco VAZIO (nunca por cima de um existente). Rodar onde está a chave privada GPG,
# ou receber o arquivo já decifrado por um canal seguro. Depois: aplicar 02-permissoes.sql e "verificar-livro".
#
#   MYSQL_PWD_FILE=senha-admin ./restaurar-banco.sh copia.sql.gz.gpg banco_vazio [usuario_admin]
#
# Aceita .sql.gz.gpg (decifra aqui) ou .sql.gz já decifrado. A senha também pode vir em MYSQL_PWD.
# Funciona num MySQL limpo: cria o banco se não existir. Passo a passo completo no GUIA.md, seção 10.
#
# MYSQL_CONTAINER ou MYSQL / MYSQL_OPCOES como no copiar-banco.sh.
set -euo pipefail
arquivo=${1:?informe o arquivo da cópia}
banco=${2:?informe o banco vazio de destino}
usuario=${3:-root}
if [[ -z ${MYSQL_PWD:-} ]]; then
    MYSQL_PWD=$(cat "${MYSQL_PWD_FILE:?defina MYSQL_PWD_FILE ou MYSQL_PWD}")
fi
export MYSQL_PWD

if [[ -n ${MYSQL_CONTAINER:-} ]]; then
    cliente=(docker exec -i -e MYSQL_PWD "$MYSQL_CONTAINER" mysql)
else
    cliente=("${MYSQL:-mysql}")
    # shellcheck disable=SC2206
    cliente+=(${MYSQL_OPCOES:-})
fi
cliente+=(-u "$usuario" --default-character-set=utf8mb4)

[[ $banco =~ ^[A-Za-z0-9_]+$ ]] || { echo "Nome de banco inválido." >&2; exit 64; }
[[ -f $arquivo ]] || { echo "Arquivo não encontrado: $arquivo" >&2; exit 66; }
case $arquivo in
    *.sql.gz.gpg) abrir=(gpg --decrypt) ;;
    *.sql.gz) abrir=(cat) ;;
    *) echo "Use um arquivo .sql.gz.gpg ou .sql.gz." >&2; exit 64 ;;
esac
# Compara só o hash: serve também para .sha256 antigos, que guardavam o caminho completo.
if [[ -f $arquivo.sha256 ]]; then
    read -r esperado _ < "$arquivo.sha256"
    read -r obtido _ < <(sha256sum < "$arquivo")
    [[ $esperado == "$obtido" ]] || { echo "O SHA-256 de $arquivo não confere. Nada foi alterado." >&2; exit 1; }
else
    echo "AVISO: não há $arquivo.sha256; a integridade do arquivo NÃO foi conferida." >&2
fi
tabelas=$("${cliente[@]}" -N -e "SELECT COUNT(*) FROM information_schema.tables WHERE table_schema = '$banco'")
[[ $tabelas == 0 ]] || { echo "O banco $banco não está vazio ($tabelas tabelas). Nada foi alterado." >&2; exit 1; }
"${cliente[@]}" -e "CREATE DATABASE IF NOT EXISTS \`$banco\` CHARACTER SET utf8mb4 COLLATE utf8mb4_bin"
"${abrir[@]}" "$arquivo" | gunzip | "${cliente[@]}" "$banco"
echo "Restaurado em $banco. Aplique as permissões (criar-banco.sh permissoes) e rode verificar-livro com o ponto guardado fora."
