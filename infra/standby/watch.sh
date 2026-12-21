#!/usr/bin/env bash
# Сторож. Стоит на обоих серверах (таймер koop-watch, раз в 30 с) и работает по роли:
#   - реплика: следит за основным; основной не отвечает 5 минут, Timeweb подтверждает,
#     аренда основного отозвана и истекла → забрать аренду, поднять игру здесь, сменить DNS;
#   - основной: дочинивает DNS после переключения, если он не сменился с первого раза;
#   - бывший основной, у которого свидетель забрал аренду, а сосед уже работает основным:
#     сам становится репликой соседа (rejoin.sh), старая база остаётся рядом копией.
# Повышение базы, смена DNS и возврат репликой повторяются независимо при сбоях.
set -euo pipefail
P=/opt/mmo90s
S="$(dirname "$(realpath "$0")")"
ST=/var/lib/koop-watch
source "$S/health.sh"
mkdir -p "$ST"
exec 9>"$ST/lock"
flock -n 9 || exit 0
[ ! -e "$ST/disabled" ] || exit 0

notify() { bash "$S/notify.sh" "$1"; }
warn() {
  local key="$1"
  echo "$2" >&2
  if [ ! -e "$ST/$key" ] || [ -n "$(find "$ST/$key" -mmin +60)" ]; then
    touch "$ST/$key"
    notify "$2"
  fi
}
lease() {
  timeout -k 2 12 ssh -n -i /root/.ssh/koop_lease -o BatchMode=yes \
    -o ConnectTimeout=6 -o StrictHostKeyChecking=yes "root@$KOOP_WITNESS" "$1"
}
dns_to_self() {
  if local_ready && python3 "$S/dns-cloudflare.py" --to "$KOOP_SELF" >> "$ST/failover.log" 2>&1; then
    touch "$ST/dns-done"
    notify "Игра работает на $KOOP_SELF, оба NS Cloudflare смотрят сюда ($KOOP_SELF_IP). $KOOP_PEER ограждён."
  else
    warn dns-error "$KOOP_SELF ещё не прошёл проверку HTTPS или DNS Cloudflare. Сторож повторит проверку."
    return 1
  fi
}

# Настройки игры (backend/.env) в репозитории не лежат и на каждый сервер попадают руками.
# 11.12 после переезда на Beget там не оказалось ключа Firebase, и пуши молча не шли 10 дней.
# Реплика раз в час сверяет имена с основным; о расхождении пишет сразу и потом раз в сутки.
# Намеренные отличия перечислены в KOOP_SETTINGS_IGNORE (/etc/koop-node.env, через пробел).
skip_known() { grep -vxF -f <(printf '%s\n' - ${KOOP_SETTINGS_IGNORE:-}) || true; }
settings_check() {
  [ -z "$(find "$ST/settings-checked" -mmin -60 2>/dev/null)" ] || return 0
  touch "$ST/settings-checked"
  local theirs mine here there text
  theirs="$(timeout -k 2 20 ssh -n -i /root/.ssh/koop_witness -o BatchMode=yes -o ConnectTimeout=6 \
    -o StrictHostKeyChecking=yes "root@$KOOP_PEER_IP" settings 2>/dev/null)" || return 0
  mine="$(SSH_ORIGINAL_COMMAND=settings bash "$S/witness.sh")" || return 0
  [ -n "$theirs" ] && [ -n "$mine" ] || return 0
  here="$(comm -13 <(sort -u <<< "$mine") <(sort -u <<< "$theirs") | skip_known | paste -sd' ')"
  there="$(comm -23 <(sort -u <<< "$mine") <(sort -u <<< "$theirs") | skip_known | paste -sd' ')"
  text="${here:+ На $KOOP_SELF нет: $here.}${there:+ На $KOOP_PEER нет: $there.}"
  if [ -z "$text" ]; then rm -f "$ST/settings"; return 0; fi
  if [ "$(cat "$ST/settings" 2>/dev/null)" != "$text" ] || [ -n "$(find "$ST/settings" -mmin +1440)" ]; then
    printf '%s' "$text" > "$ST/settings"
    notify "Настройки серверов разошлись, часть функций может не работать.$text Допишите в backend/.env."
  fi
}

role="$(db_role)"
holder="$(lease status 2>/dev/null || echo unknown)"

# ── Основной ──────────────────────────────────────────────────────────────
if [ "$role" = primary ]; then
  case "$holder" in
    "$KOOP_SELF "*)
      # Мы хозяин аренды: после своего переключения доводим запуск игры и DNS.
      if [ -e "$ST/promotion-approved" ] && [ ! -e "$ST/dns-done" ]; then
        if ! local_ready && ! bash "$S/failover.sh" > "$ST/failover.log" 2>&1; then
          warn promotion-error "Запуск игры на $KOOP_SELF пока не удался. Повторю. Журнал $ST/failover.log."
          exit 1
        fi
        dns_to_self || exit 1
      fi
      exit 0
      ;;
    "$KOOP_PEER "*)
      # Аренда у соседа: мы бывший основной. Становимся его репликой, когда он точно работает.
      ready_at "$KOOP_PEER_IP" || { warn peer-wait "Аренда у $KOOP_PEER, но игра там не отвечает. Жду, базу здесь не трогаю."; exit 0; }
      peer_role="$(timeout -k 2 20 ssh -n -i /root/.ssh/koop_witness -o BatchMode=yes -o ConnectTimeout=6 \
        -o StrictHostKeyChecking=yes "root@$KOOP_PEER_IP" role 2>/dev/null || true)"
      [ "$peer_role" = role=primary ] || { warn peer-wait "Аренда у $KOOP_PEER, но база там не основная ($peer_role). Жду."; exit 0; }
      if ! bash "$S/rejoin.sh" > "$ST/rejoin.log" 2>&1; then
        warn rejoin-error "Не получилось стать репликой $KOOP_PEER. Повторю. Журнал $ST/rejoin.log."
        exit 1
      fi
      notify "$KOOP_SELF снова реплика $KOOP_PEER: база и Redis догоняют основной. Старая база сохранена рядом."
      exit 0
      ;;
    *) exit 0 ;;
  esac
fi
[ "$role" = replica ] || exit 0

# ── Реплика ───────────────────────────────────────────────────────────────
if [ ! -e "$ST/promotion-approved" ]; then
  now="$(date +%s)"
  if ready_at "$KOOP_PEER_IP"; then
    rm -f "$ST/down-since" "$ST/split" "$ST/stale"
    if [ "$(postgres "SELECT pg_is_in_recovery() AND NOT pg_is_wal_replay_paused() AND EXISTS (SELECT 1 FROM pg_stat_wal_receiver WHERE status = 'streaming' AND last_msg_receipt_time > now() - interval '2 minutes') AND pg_wal_lsn_diff(pg_last_wal_receive_lsn(), pg_last_wal_replay_lsn()) <= 16777216")" = t ] &&
       docker exec mmo90s-redis-1 redis-cli --raw info replication | grep -Fxq $'master_link_status:up\r'; then
      echo "$now" > "$ST/replica-ok"
      rm -f "$ST/repl"
    else
      warn repl "Реплика PostgreSQL или Redis на $KOOP_SELF отстаёт. Автопереключение требует свежей копии."
    fi
    settings_check || true
    exit 0
  fi
  down="$(cat "$ST/down-since" 2>/dev/null || echo "$now")"
  [[ "$down" =~ ^[0-9]+$ ]]
  echo "$down" > "$ST/down-since"
  [ "$((now - down))" -ge 300 ] || exit 0
  last="$(cat "$ST/replica-ok" 2>/dev/null || echo 0)"
  [[ "$last" =~ ^[0-9]+$ ]]
  if [ "$last" -gt "$down" ] || [ "$((down - last))" -gt 120 ]; then
    warn stale "$KOOP_PEER недоступен, свежесть реплик $KOOP_SELF перед сбоем не подтверждена. Нужна проверка."
    exit 1
  fi
  vote="$(timeout -k 2 35 ssh -n -i /root/.ssh/koop_witness -o BatchMode=yes \
    -o ConnectTimeout=8 -o StrictHostKeyChecking=yes "root@$KOOP_WITNESS" "status $KOOP_PEER")" || vote=unknown
  case "$vote" in
    "$KOOP_PEER=down role="*) ;;
    *) warn split "Проверка Timeweb не подтвердила отключение $KOOP_PEER. Резерв ждёт." ; exit 0 ;;
  esac
  case "$holder" in
    "$KOOP_PEER open")
      bash "$S/failover.sh" --preflight
      python3 "$S/dns-cloudflare.py" --to "$KOOP_SELF" --dry-run
      if ready_at "$KOOP_PEER_IP"; then exit 0; fi
      ;;
    "$KOOP_PEER revoked"|"$KOOP_SELF "*) ;;
    *) exit 1 ;;
  esac
  if [ "${holder%% *}" = "$KOOP_PEER" ]; then
    witness_fence="$(lease freeze)"
    case "$witness_fence" in
      healthy) exit 0 ;;
      waiting|fenced) ;;
      *) exit 1 ;;
    esac
  else
    witness_fence=fenced
  fi
  # Держим тот же lock, что и запасная выдача аренды. С этого момента
  # закрыты оба источника, а срок последней аренды соседа ещё может идти.
  peer_fence="$(bash "$S/lease-peer.sh" --freeze)"
  [ "$witness_fence" = fenced ] && [ "$peer_fence" = fenced ] || exit 0
  touch "$ST/promotion-approved"
fi

# Аренду — себе, иначе правила ядра не пустят игру в сеть.
[ "$(lease claim)" = claimed ] || { warn claim "Timeweb не отдал аренду $KOOP_SELF. Повторю."; exit 1; }
bash "$S/lease-primary.sh" --renew
if [ "$(db_role)" != primary ] || ! local_ready; then
  if ! bash "$S/failover.sh" > "$ST/failover.log" 2>&1; then
    warn promotion-error "Запуск игры на $KOOP_SELF пока не удался. Повторю. Журнал $ST/failover.log."
    exit 1
  fi
fi
dns_to_self || exit 1
