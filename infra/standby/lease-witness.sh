#!/usr/bin/env bash
# Аренда на Timeweb: кто из двух серверов сейчас основной. У каждого сервера свой ключ
# с принудительной командой «lease-witness.sh aeza|beget», сервер говорит только за себя.
#   renew  — основной продлевает аренду: granted, если он хозяин и аренду не отозвали;
#   status — «<хозяин> open|revoked»;
#   freeze — резерв просит отозвать аренду хозяина: healthy, пока хозяин отвечает игрокам,
#            потом waiting, а через 150 с после отзыва fenced (аренда хозяина живёт до 90 с);
#   claim  — резерв после fenced становится хозяином: claimed.
# С 12.12 работает в обе стороны (было только Aeza → Beget). Хозяин по умолчанию — aeza.
set -euo pipefail
state=/var/lib/koop-lease
mkdir -p "$state"
exec 9>"$state/lock"
flock -x 9

node="${1:-}"
case "$node" in
  aeza) other=beget ;;
  beget) other=aeza ;;
  *) exit 2 ;;
esac
ip_of() { case "$1" in aeza) echo 82.148.244.248 ;; beget) echo 85.198.67.48 ;; esac; }
holder="$(cat "$state/holder" 2>/dev/null || echo aeza)"
case "$holder" in aeza|beget) ;; *) exit 1 ;; esac

uptime_now() { local u _; read -r u _ < /proc/uptime; echo "${u%.*}"; }
fenced_for() {
  local boot revoked_boot revoked_at
  boot="$(cat /proc/sys/kernel/random/boot_id)"
  read -r revoked_boot revoked_at < "$state/revoked"
  [[ "$revoked_at" =~ ^[0-9]+$ ]]
  if [ "$revoked_boot" != "$boot" ]; then revoked_at=0; fi
  echo "$(( $(uptime_now) - revoked_at ))"
}

case "${SSH_ORIGINAL_COMMAND:-}" in
  renew)
    if [ "$holder" = "$node" ] && [ ! -e "$state/revoked" ]; then echo granted; else echo revoked; fi
    ;;
  status)
    if [ -e "$state/revoked" ]; then echo "$holder revoked"; else echo "$holder open"; fi
    ;;
  freeze)
    [ "$holder" = "$other" ] || { echo holder; exit 0; }
    if [ ! -e "$state/revoked" ]; then
      if curl --noproxy '*' -fsS --max-time 6 --resolve "kooperativ.space:443:$(ip_of "$holder")" \
          https://kooperativ.space/ready | grep -Fq '"status":"ready"'; then
        echo healthy
        exit 0
      fi
      printf '%s %s\n' "$(cat /proc/sys/kernel/random/boot_id)" "$(uptime_now)" > "$state/revoked.tmp"
      mv -f "$state/revoked.tmp" "$state/revoked"
      sync -f "$state"
    fi
    if [ "$(fenced_for)" -ge 150 ]; then echo fenced; else echo waiting; fi
    ;;
  claim)
    if [ "$holder" = "$node" ] && [ ! -e "$state/revoked" ]; then echo claimed; exit 0; fi
    [ "$holder" = "$other" ] && [ -e "$state/revoked" ] && [ "$(fenced_for)" -ge 150 ] || { echo refused; exit 0; }
    echo "$node" > "$state/holder.tmp"
    mv -f "$state/holder.tmp" "$state/holder"
    mv -f "$state/revoked" "$state/revoked.$(date -u +%Y%m%dT%H%M%SZ)"
    sync -f "$state"
    echo claimed
    ;;
  *) exit 2 ;;
esac
