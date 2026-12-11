#!/usr/bin/env bash
# Общие проверки обоих серверов. Кто этот сервер и кто сосед, лежит в /etc/koop-node.env:
#   KOOP_SELF=aeza|beget   KOOP_SELF_IP=...   KOOP_PEER=beget|aeza   KOOP_PEER_IP=...
# С 12.12 оба сервера одинаковые: основной тот, у кого аренда свидетеля и база не реплика.
KOOP_SITE=kooperativ.space
KOOP_AEZA=82.148.244.248
KOOP_BEGET=85.198.67.48
KOOP_WITNESS=195.133.81.121
if [ -r /etc/koop-node.env ]; then
  # shellcheck disable=SC1091
  . /etc/koop-node.env
fi
KOOP_SELF="${KOOP_SELF:-beget}"
KOOP_SELF_IP="${KOOP_SELF_IP:-$KOOP_BEGET}"
KOOP_PEER="${KOOP_PEER:-aeza}"
KOOP_PEER_IP="${KOOP_PEER_IP:-$KOOP_AEZA}"

ready_at() {
  local ip="$1"
  curl --noproxy '*' -fsS --max-time 8 --resolve "$KOOP_SITE:443:$ip" "https://$KOOP_SITE/ready" |
    jq -e '.status == "ready" and .checks.postgres == "ok" and .checks.redis == "ok"' >/dev/null
}

# Игра на этом сервере готова принимать игроков (контейнеры, /ready и все три имени по HTTPS).
local_ready() {
  local host service
  for service in postgres redis pgbouncer backend worker frontend; do
    [ "$(docker inspect -f '{{.State.Health.Status}}' "mmo90s-$service-1" 2>/dev/null)" = healthy ] || return 1
  done
  ready_at 127.0.0.1 || return 1
  for host in "$KOOP_SITE" "www.$KOOP_SITE" "admin.$KOOP_SITE"; do
    [ "$(curl --noproxy '*' -fsSL --max-time 8 --resolve "$host:443:127.0.0.1" \
      --resolve "$KOOP_SITE:443:127.0.0.1" -o /dev/null -w '%{http_code}' "https://$host/")" = 200 ] || return 1
  done
}
# Старое имя: так проверку зовут скрипты до 12.12.
beget_ready() { local_ready; }

postgres() {
  docker exec mmo90s-postgres-1 sh -c 'psql -v ON_ERROR_STOP=1 -U "$POSTGRES_USER" -d "$POSTGRES_DB" -Atc "$1"' _ "$1"
}

# primary | replica | unknown — роль базы этого сервера.
db_role() {
  case "$(postgres 'SELECT pg_is_in_recovery()' 2>/dev/null)" in
    t) echo replica ;;
    f) echo primary ;;
    *) echo unknown ;;
  esac
}
