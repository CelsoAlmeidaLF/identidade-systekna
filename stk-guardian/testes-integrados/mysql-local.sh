#!/usr/bin/env bash
# Disposable MySQL for tests: own data folder, socket and port on the loopback. Never touches the system service.
#   mysql-local.sh start <pasta> <porta> | stop <pasta> | kill <pasta>
# MYSQL_BASE: folder of an unpacked MySQL 8.4 (usr/sbin/mysqld). Without it, the installed mysqld is used.
set -euo pipefail
action=${1:?start, stop ou kill}
dir=$(realpath -m "${2:?pasta}")
pidfile="$dir/mysqld.pid"

if [[ $action == stop || $action == kill ]]; then
    [[ -f $pidfile ]] || exit 0
    pid=$(cat "$pidfile")
    if [[ $action == kill ]]; then kill -9 "$pid"; rm -f "$pidfile"; else kill "$pid"; fi
    for _ in $(seq 100); do kill -0 "$pid" 2>/dev/null || exit 0; sleep 0.2; done
    exit 1
fi

port=${3:?porta}
base=${MYSQL_BASE:-}
mysqld=${base:+$base/usr/sbin/}mysqld
client=${base:+$base/usr/bin/}mysql
extra=()
[[ -n $base ]] && extra=(--basedir="$base/usr" --lc-messages-dir="$base/usr/share/mysql-8.4" --plugin-dir="$base/usr/lib/mysql/plugin")
options=(--no-defaults "${extra[@]}" --datadir="$dir/data" --log-error="$dir/mysqld.log")
mkdir -p "$dir"
chmod 700 "$dir"
if [[ ! -d $dir/data ]]; then
    "$mysqld" "${options[@]}" --initialize-insecure
    first=1
fi
: "${STK_GUARDIAN_TEST_MYSQL_PASSWORD:?senha do administrador de teste}"
nohup "$mysqld" "${options[@]}" --socket="$dir/m.sock" --port="$port" --bind-address=127.0.0.1 \
    --mysqlx=OFF --pid-file="$pidfile" --max-connections=600 >/dev/null 2>&1 &
for _ in $(seq 150); do
    "$client" --no-defaults -S "$dir/m.sock" -uroot -e 'SELECT 1' >/dev/null 2>&1 && break
    sleep 0.2
done
if [[ ${first:-0} == 1 ]]; then
    # Administrator used only by the tests, reachable on the loopback.
    "$client" --no-defaults -S "$dir/m.sock" -uroot <<SQL
CREATE USER 'test_admin'@'127.0.0.1' IDENTIFIED BY '$STK_GUARDIAN_TEST_MYSQL_PASSWORD';
GRANT ALL PRIVILEGES ON *.* TO 'test_admin'@'127.0.0.1' WITH GRANT OPTION;
SQL
fi
"$client" --no-defaults -S "$dir/m.sock" -uroot -N -e 'SELECT VERSION()'
