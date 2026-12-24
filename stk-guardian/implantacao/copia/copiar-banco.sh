#!/usr/bin/env bash
# Cópia cifrada do banco do Guardian. A chave privada GPG fica só no computador do Celso: no servidor, só a pública.
#
#   GUARDIAN_BANCO=stk_guardian_hom GUARDIAN_COPIA_DESTINATARIO=<id da chave pública> \
#   MYSQL_PWD_FILE=/srv/stk-guardian/segredos-copia/senha-copia ./copiar-banco.sh /srv/stk-guardian/copias
#
# MYSQL_CONTAINER: contêiner do MySQL (usa o mysqldump dele). Sem ele, usa o mysqldump local,
# com as opções de conexão em MYSQL_OPCOES (ex.: "-h 127.0.0.1 -P 3306").
set -euo pipefail
umask 077
destino=${1:?informe a pasta de destino}
banco=${GUARDIAN_BANCO:?defina GUARDIAN_BANCO}
para=${GUARDIAN_COPIA_DESTINATARIO:?defina GUARDIAN_COPIA_DESTINATARIO (chave pública GPG)}
usuario=${GUARDIAN_COPIA_USUARIO:-guardian_copia}
MYSQL_PWD=$(cat "${MYSQL_PWD_FILE:?defina MYSQL_PWD_FILE}")
export MYSQL_PWD

if [[ -n ${MYSQL_CONTAINER:-} ]]; then
    dump=(docker exec -e MYSQL_PWD "$MYSQL_CONTAINER" mysqldump)
else
    dump=("${MYSQLDUMP:-mysqldump}")
    # shellcheck disable=SC2206
    dump+=(${MYSQL_OPCOES:-})
fi

mkdir -p "$destino"
arquivo="$destino/guardian-$banco-$(date -u +%Y%m%dT%H%M%SZ).sql.gz.gpg"
trap 'rm -f "$arquivo.parcial"' EXIT
# --hex-blob preserva byte a byte o conteúdo assinado; --single-transaction dá uma foto coerente sem parar o serviço.
"${dump[@]}" -u "$usuario" --single-transaction --no-tablespaces --set-gtid-purged=OFF --hex-blob \
    --default-character-set=utf8mb4 "$banco" \
    | gzip -9 \
    | gpg --batch --yes --trust-model always --encrypt --recipient "$para" --output "$arquivo.parcial"
mv "$arquivo.parcial" "$arquivo"
# Só o nome no .sha256: a cópia continua conferível depois de movida para outra pasta ou máquina.
(cd "$destino" && sha256sum "$(basename "$arquivo")") > "$arquivo.sha256"
find "$destino" -maxdepth 1 -name "guardian-$banco-*" -mtime +"${GUARDIAN_COPIA_DIAS:-30}" -delete
echo "$arquivo"
