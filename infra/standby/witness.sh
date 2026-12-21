#!/usr/bin/env bash
# Свидетель. Стоит на Timeweb и на обоих серверах за forced command ключей соседей.
#   status [aeza|beget] — отвечает ли игра на этом сервере и кем здесь работает база:
#                         «<имя>=up|down role=replica|primary|unknown» (по умолчанию aeza)
#   role                — только роль базы здесь (быстро, без проверки соседа)
#   settings            — имена заполненных настроек игры, без значений (сверяет watch.sh)
set -uo pipefail

role() {
  local r
  r="$(docker exec mmo90s-postgres-1 sh -c 'psql -U "$POSTGRES_USER" -d "$POSTGRES_DB" -tAc "select pg_is_in_recovery()"' 2>/dev/null)"
  case "$r" in t) echo replica ;; f) echo primary ;; *) echo unknown ;; esac
}

cmd="${SSH_ORIGINAL_COMMAND:-status}"
case "$cmd" in
  status|status\ aeza|status\ beget)
    name="${cmd#status}"; name="${name# }"; name="${name:-aeza}"
    case "$name" in aeza) ip=82.148.244.248 ;; beget) ip=85.198.67.48 ;; esac
    up=down
    for _ in 1 2 3; do
      if curl -sk -m 6 --resolve "kooperativ.space:443:$ip" https://kooperativ.space/ready | grep -q '"ready"'; then up=up; break; fi
      sleep 2
    done
    echo "$name=$up role=$(role)"
    ;;
  role)
    echo "role=$(role)"
    ;;
  settings)
    sed -nE 's/^[[:space:]]*([A-Za-z_][A-Za-z0-9_]*)=.+/\1/p' /opt/mmo90s/backend/.env | sort -u
    ;;
  *)
    echo "Команда запрещена" >&2
    exit 2
    ;;
esac
