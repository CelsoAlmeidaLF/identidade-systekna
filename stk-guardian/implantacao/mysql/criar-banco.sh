#!/usr/bin/env bash
# Preenche os modelos .sql com nomes e senhas e os envia ao MySQL, sem gravar senha em disco nem em argumento.
#
#   ./criar-banco.sh usuarios     antes do "migrar"
#   ./criar-banco.sh permissoes   depois do "migrar"
#
# Ambiente: MYSQL_CONTAINER (ou MYSQL/MYSQL_OPCOES), MYSQL_PWD (senha do administrador), GUARDIAN_SEGREDOS
# (arquivos senha-banco e senha-migracao), GUARDIAN_SENHA_COPIA_FILE, GUARDIAN_BANCO.
set -euo pipefail
etapa=${1:?usuarios ou permissoes}
aqui=$(dirname "$(readlink -f "$0")")
banco=${GUARDIAN_BANCO:-stk_guardian_hom}
app=${GUARDIAN_USUARIO:-guardian_app}
mig=${GUARDIAN_USUARIO_MIGRACAO:-guardian_mig}
copia=${GUARDIAN_COPIA_USUARIO:-guardian_copia}
# Os contêineres chegam ao MySQL por um IP da rede do Docker.
origem=${GUARDIAN_ORIGEM:-%}
origem_copia=${GUARDIAN_ORIGEM_COPIA:-localhost}
for nome in "$banco" "$app" "$mig" "$copia"; do
    [[ $nome =~ ^[A-Za-z0-9_]{1,32}$ ]] || { echo "Nome inválido: $nome" >&2; exit 64; }
done

case $etapa in
    usuarios) modelo=01-banco-e-usuarios.sql ;;
    permissoes) modelo=02-permissoes.sql ;;
    *) echo "Use: usuarios | permissoes" >&2; exit 64 ;;
esac

sql=$(<"$aqui/$modelo")
banco_grant=$(printf '%s' "$banco" | sed 's/_/\\_/g')
sql=${sql//__BANCO_GRANT__/"$banco_grant"}
sql=${sql//__BANCO__/$banco}
sql=${sql//__ORIGEM_COPIA__/$origem_copia}
sql=${sql//__ORIGEM__/$origem}
sql=${sql//__APP__/$app}
sql=${sql//__MIG__/$mig}
sql=${sql//__COPIA__/$copia}
if [[ $etapa == usuarios ]]; then
    ler() {
        local valor
        valor=$(cat "$1")
        [[ $valor =~ ^[A-Za-z0-9+/=_-]{20,128}$ ]] || { echo "Senha em $1: use 20+ caracteres sem aspas." >&2; exit 1; }
        printf %s "$valor"
    }
    senha_app=$(ler "${GUARDIAN_SEGREDOS:?}/senha-banco")
    senha_mig=$(ler "$GUARDIAN_SEGREDOS/senha-migracao")
    senha_copia=$(ler "${GUARDIAN_SENHA_COPIA_FILE:?}")
    sql=${sql//__SENHA_APP__/$senha_app}
    sql=${sql//__SENHA_MIG__/$senha_mig}
    sql=${sql//__SENHA_COPIA__/$senha_copia}
fi

if [[ -n ${MYSQL_CONTAINER:-} ]]; then
    cliente=(docker exec -i -e MYSQL_PWD "$MYSQL_CONTAINER" mysql)
else
    cliente=("${MYSQL:-mysql}")
    # shellcheck disable=SC2206
    cliente+=(${MYSQL_OPCOES:-})
fi
cliente+=(-u "${MYSQL_ADMIN:-root}")

# Um banco que já existe só é aceito vazio ou do próprio Guardian: nunca conceder permissões em banco alheio.
if [[ $etapa == usuarios ]]; then
    alheias=$("${cliente[@]}" -N -e "SELECT COUNT(*) FROM information_schema.tables WHERE table_schema = '$banco' AND table_name NOT LIKE 'guardian\\_%'")
    [[ $alheias == 0 ]] || { echo "O banco $banco tem $alheias tabelas que não são do Guardian. Nada foi alterado." >&2; exit 1; }
fi
printf '%s\n' "$sql" | "${cliente[@]}"
echo "Etapa $etapa aplicada em $banco."
