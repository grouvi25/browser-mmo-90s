#!/usr/bin/env bash
# Бывший основной становится репликой соседа (12.12). Запускает watch.sh, когда свидетель
# отдал аренду соседу, а тот отвечает игрокам и его база основная. Можно и руками.
# Старые PostgreSQL и Redis не удаляются: тома уходят рядом в _data.pre-rejoin-<время>
# (хранится одна такая копия), их можно поднять для разбора.
set -euo pipefail
P=/opt/mmo90s
S="$(dirname "$(realpath "$0")")"
ST=/var/lib/koop-watch
source "$S/health.sh"
C=(docker compose -p mmo90s -f docker-compose.prod.yml -f docker-compose.vps.yml)
R=("${C[@]}" -f infra/standby/docker-compose.standby.yml)
cd "$P"
stamp() { echo "== $(date +%H:%M:%S) $*"; }
lease() {
  timeout -k 2 12 ssh -n -i /root/.ssh/koop_lease -o BatchMode=yes \
    -o ConnectTimeout=6 -o StrictHostKeyChecking=yes "root@$KOOP_WITNESS" "$1"
}

stamp "Проверка: аренда у $KOOP_PEER, игра там работает, здесь аренды нет"
case "$(lease status)" in "$KOOP_PEER open") ;; *) echo "аренда не у $KOOP_PEER" >&2; exit 1 ;; esac
ready_at "$KOOP_PEER_IP"
if bash "$S/lease-primary.sh" --check 2>/dev/null; then echo "здесь ещё действует аренда" >&2; exit 1; fi
[ "$(db_role)" != replica ] || { echo "уже реплика"; exit 0; }
pass="$(cat /root/.koop-repl-pass)"
[ -n "$pass" ]

stamp "Остановка игры и старой базы"
"${C[@]}" stop backend worker frontend pgbouncer redis postgres
ts="$(date +%Y%m%d-%H%M%S)"
for vol in mmo90s_mmo90s_postgres_data mmo90s_mmo90s_redis_data; do
  dir="$(docker volume inspect -f '{{.Mountpoint}}' "$vol")"
  # Повторный запуск после сбоя: том уже пустой, а прошлая копия — единственная настоящая.
  if [ -z "$(ls -A "$dir")" ]; then echo "$vol: том уже пустой, копия не нужна"; continue; fi
  owner="$(stat -c '%u:%g' "$dir")"
  mode="$(stat -c '%a' "$dir")"
  base="$(dirname "$dir")"
  find "$base" -maxdepth 1 -name '_data.pre-rejoin-*' -exec rm -rf -- {} +
  mv "$dir" "$dir.pre-rejoin-$ts"
  install -d -o "${owner%:*}" -g "${owner#*:}" -m "$mode" "$dir"
  echo "$vol: старая копия $dir.pre-rejoin-$ts"
done

stamp "Туннель к $KOOP_PEER"
# Контейнеры ходят к туннелю на 172.17.0.1 через вход хоста: ufw по умолчанию его режет.
if ufw status 2>/dev/null | grep -q '^Status: active'; then
  ufw status | grep -q '^15432/tcp .*172.16.0.0/12' || ufw allow proto tcp from 172.16.0.0/12 to any port 15432 >/dev/null
  ufw status | grep -q '^16379/tcp .*172.16.0.0/12' || ufw allow proto tcp from 172.16.0.0/12 to any port 16379 >/dev/null
fi
systemctl enable koop-tunnel.service >/dev/null 2>&1 || true
systemctl restart koop-tunnel.service
for _ in $(seq 1 30); do
  if timeout 2 bash -c 'exec 3<>/dev/tcp/172.17.0.1/15432' 2>/dev/null; then break; fi
  sleep 1
done

stamp "Копия базы с $KOOP_PEER"
conn="host=host.docker.internal port=15432 user=replicator password=$pass"
slot="${KOOP_SELF}_slot"
pgrun() { docker run --rm --add-host host.docker.internal:host-gateway --user 70:70 "$@"; }
pgrun postgres:16-alpine pg_receivewal -d "$conn" --drop-slot -S "$slot" >/dev/null 2>&1 || true
pgrun -v mmo90s_mmo90s_postgres_data:/var/lib/postgresql/data postgres:16-alpine \
  pg_basebackup -d "$conn" -D /var/lib/postgresql/data -R -X stream -C -S "$slot" --checkpoint=fast

stamp "Запуск реплик PostgreSQL и Redis"
"${R[@]}" up -d --no-build --pull never --wait --wait-timeout 120 postgres redis
for _ in $(seq 1 60); do
  if [ "$(postgres "SELECT pg_is_in_recovery() AND EXISTS (SELECT 1 FROM pg_stat_wal_receiver WHERE status = 'streaming')" 2>/dev/null)" = t ] &&
     docker exec mmo90s-redis-1 redis-cli --raw info replication | grep -Fxq $'master_link_status:up\r'; then
    break
  fi
  sleep 2
done
[ "$(db_role)" = replica ]
docker exec mmo90s-redis-1 redis-cli --raw info replication | grep -Fxq $'master_link_status:up\r'

# Журнал для отката на любую секунду есть только там, где настроен (сейчас Beget).
if [ -s /etc/koop-wal.env ] && systemctl cat koop-wal-receive.service >/dev/null 2>&1; then
  stamp "Журнал изменений для отката"
  pgrun postgres:16-alpine pg_receivewal -d "$conn" --create-slot --if-not-exists -S "${KOOP_SELF}_wal_archive" >/dev/null
  for dir in /srv/pg-wal /srv/pg-base; do
    [ -d "$dir" ] || continue
    find /srv -maxdepth 1 -name "$(basename "$dir").pre-rejoin-*" -exec rm -rf -- {} +
    mv "$dir" "$dir.pre-rejoin-$ts"
    install -d -o 70 -g 70 -m 700 "$dir"
  done
  systemctl enable --now koop-wal-receive.service koop-pitr-base.timer >/dev/null 2>&1 || true
fi

stamp "Сброс состояния сторожа"
mkdir -p "$ST"
rm -f "$ST"/{promotion-approved,peer-frozen,dns-done,dns-error,battles-extended,down-since,split,stale,claim,promotion-error,peer-wait,rejoin-error}
rm -f "$P/.failover-done"
date +%s > "$ST/replica-ok"
stamp "$KOOP_SELF — реплика $KOOP_PEER"
