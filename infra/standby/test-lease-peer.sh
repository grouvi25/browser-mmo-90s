#!/usr/bin/env bash
# Проверка переезда в обе стороны без доступа к продовым серверам (запускается в CI):
#   - свидетель: хозяин аренды, отзыв, ограждение через 150 с, передача аренды;
#   - аренда основного: обход к соседу-реплике, когда Timeweb молчит, и запрет при явном отзыве;
#   - сторож реплики: ограждение, захват аренды, повышение, DNS.
set -euo pipefail
trap 'echo "HA check failed at line $LINENO" >&2' ERR
S="$(cd -- "$(dirname -- "$0")" && pwd)"
fixture="$(mktemp -d)"
trap 'rm -rf -- "$fixture"' EXIT
mkdir "$fixture/bin" "$fixture/state" "$fixture/project" "$fixture/lease"
export PATH="$fixture/bin:$PATH" FIXTURE="$fixture"

for script in lease-primary lease-peer watch lease-witness health witness; do
  sed -e "s|/var/lib/koop-watch|$fixture/state|g" \
    -e "s|/var/lib/koop-lease|$fixture/lease|g" \
    -e "s|/etc/koop-lease-network|$fixture/network|g" \
    -e "s|/etc/koop-node.env|$fixture/node.env|g" \
    -e "s|/proc/uptime|$fixture/uptime|g" \
    -e "s|/proc/sys/kernel/random/boot_id|$fixture/boot_id|g" \
    -e "s|/opt/mmo90s|$fixture/project|g" "$S/$script.sh" > "$fixture/$script.sh"
done
echo boot-1 > "$fixture/boot_id"
printf '1000.00 0.00\n' > "$fixture/uptime"
cat > "$fixture/network" <<'EOF'
KOOP_BRIDGE=br-0123456789ab
KOOP_SUBNET=172.18.0.0/16
EOF
# Этот сервер — Beget, сосед — Aeza.
cat > "$fixture/node.env" <<'EOF'
KOOP_SELF=beget
KOOP_SELF_IP=85.198.67.48
KOOP_PEER=aeza
KOOP_PEER_IP=82.148.244.248
EOF
# Проверки здоровья: соседа не видно, своя игра готова, роль базы задаёт PG_RECOVERY.
cat >> "$fixture/health.sh" <<'EOF'
ready_at() { [ "${PEER_UP:-no}" = yes ]; }
local_ready() { [ -e "$FIXTURE/project/.failover-done" ]; }
postgres() { printf '%s\n' "${PG_RECOVERY:-t}"; }
EOF
cat > "$fixture/bin/docker" <<'EOF'
#!/usr/bin/env bash
printf 'role:%s\r\n' "${REDIS_ROLE:-slave}"
EOF
cat > "$fixture/bin/curl" <<'EOF'
#!/usr/bin/env bash
[ "${HOLDER_UP:-no}" = yes ] && echo '{"status":"ready"}'
EOF
cat > "$fixture/bin/ssh" <<'EOF'
#!/usr/bin/env bash
if [ "${*: -1}" = settings ]; then printf '%b' "${PEER_SETTINGS:-}"; exit; fi
if [[ " $* " = *' root@82.148.244.248 '* ]]; then
  touch "$FIXTURE/peer-called"
  SSH_ORIGINAL_COMMAND=renew bash "$FIXTURE/lease-peer.sh" --renew
  exit
fi
cmd="${*: -1}"
if [[ " $* " = *' /root/.ssh/koop_witness '* ]]; then
  [ "$cmd" = "status aeza" ] && echo 'aeza=down role=unknown'
  exit 0
fi
# Ключ аренды Beget: настоящий свидетель из фикстуры, если он доступен.
[ "${WITNESS:-up}" = up ] || exit 255
SSH_ORIGINAL_COMMAND="$cmd" bash "$FIXTURE/lease-witness.sh" beget
EOF
cat > "$fixture/bin/nft" <<'EOF'
#!/usr/bin/env bash
cat > "$FIXTURE/nft.input"
EOF
cat > "$fixture/failover.sh" <<'EOF'
#!/usr/bin/env bash
[[ "${1:-}" = --preflight ]] || touch "$FIXTURE/project/.failover-done"
EOF
cat > "$fixture/dns-cloudflare.py" <<'EOF'
pass
EOF
printf '#!/usr/bin/env bash\nexit 0\n' > "$fixture/bin/python3"
printf '#!/usr/bin/env bash\nprintf "%%s\\n" "$1" >> "$FIXTURE/notices"\n' > "$fixture/notify.sh"
chmod +x "$fixture/bin/"*
witness() { SSH_ORIGINAL_COMMAND="$2" bash "$fixture/lease-witness.sh" "$1"; }

# ── Свидетель ──
test "$(witness aeza renew)" = granted
test "$(witness beget renew)" = revoked
test "$(witness aeza freeze)" = holder
test "$(HOLDER_UP=yes witness beget freeze)" = healthy
test "$(witness beget status)" = 'aeza open'
test "$(witness beget claim)" = refused
test "$(witness beget freeze)" = waiting
test "$(witness aeza renew)" = revoked
test "$(witness beget claim)" = refused
printf '1150.00 0.00\n' > "$fixture/uptime"
test "$(witness beget freeze)" = fenced
test "$(witness beget claim)" = claimed
test "$(witness beget renew)" = granted
test "$(witness aeza renew)" = revoked
test "$(witness aeza status)" = 'beget open'
# Обратно: теперь Aeza ограждает Beget.
test "$(witness aeza freeze)" = waiting
printf '1300.00 0.00\n' > "$fixture/uptime"
test "$(witness aeza claim)" = claimed
test "$(witness beget renew)" = revoked
rm -rf "$fixture/lease"; mkdir "$fixture/lease"
printf '1000.00 0.00\n' > "$fixture/uptime"

# ── Аренда основного ──
# Недоступность свидетеля не закрывает основной, если живой сосед остаётся репликой.
WITNESS=down bash "$fixture/lease-primary.sh" --renew
grep -q '^add element inet koop_lease active' "$fixture/nft.input"
test -e "$fixture/peer-called"
rm "$fixture/peer-called"
# Явный отзыв свидетеля не разрешает обход к соседу (Beget здесь не хозяин аренды).
bash "$fixture/lease-primary.sh" --renew
if grep -q '^add element' "$fixture/nft.input"; then exit 1; fi
test ! -e "$fixture/peer-called"
# Реплике путь к туннелю репликации оставлен.
bash "$fixture/lease-primary.sh" --init
grep -q 'ip daddr 172.17.0.1 tcp dport { 15432, 16379 } accept' "$fixture/nft.input"

if PG_RECOVERY=f WITNESS=down bash "$fixture/lease-primary.sh" --renew; then exit 1; fi
if REDIS_ROLE=master WITNESS=down bash "$fixture/lease-primary.sh" --renew; then exit 1; fi
if SSH_ORIGINAL_COMMAND=freeze bash "$fixture/lease-peer.sh" --renew; then exit 1; fi
(
  flock -x 9
  if SSH_ORIGINAL_COMMAND=renew bash "$fixture/lease-peer.sh" --renew; then exit 1; fi
) 9>"$fixture/state/lock"

# ── Сторож реплики: настройки разошлись ──
mkdir -p "$fixture/project/backend"
printf 'JWT_SECRET=secret-value\nEMPTY=\n# NOTE=x\nTEST_ONLY=1\n' > "$fixture/project/backend/.env"
drift() { rm -f "$fixture/state/settings-checked"; PEER_UP=yes PEER_SETTINGS="$1" bash "$fixture/watch.sh" 2>/dev/null; }
notices() { grep -c 'Настройки серверов' "$fixture/notices" 2>/dev/null || true; }
touch "$fixture/notices"
echo 'KOOP_SETTINGS_IGNORE="TEST_ONLY"' >> "$fixture/node.env"
drift 'JWT_SECRET\n'
test "$(notices)" -eq 0
# Ровно случай 11.12: ключа Firebase здесь нет, а у соседа он есть.
drift 'JWT_SECRET\nFCM_SERVICE_ACCOUNT\n'
grep -q 'На beget нет: FCM_SERVICE_ACCOUNT\.' "$fixture/notices"
if grep -q 'secret-value' "$fixture/notices"; then exit 1; fi
drift 'JWT_SECRET\nFCM_SERVICE_ACCOUNT\n'
test "$(notices)" -eq 1
# Сосед не ответил — это не расхождение.
drift ''
test "$(notices)" -eq 1

# ── Сторож реплики: Aeza пропала ──
now="$(date +%s)"
printf '%s\n' "$((now - 400))" > "$fixture/state/down-since"
printf '%s\n' "$((now - 450))" > "$fixture/state/replica-ok"
bash "$fixture/watch.sh"
test -s "$fixture/state/peer-frozen"
test ! -e "$fixture/state/promotion-approved"
test "$(SSH_ORIGINAL_COMMAND=renew bash "$fixture/lease-peer.sh" --renew)" = revoked
test "$(witness beget status)" = 'aeza revoked'

printf '1150.00 0.00\n' > "$fixture/uptime"
bash "$fixture/watch.sh"
test -e "$fixture/state/promotion-approved"
test -e "$fixture/project/.failover-done"
test -e "$fixture/state/dns-done"
test "$(witness beget status)" = 'beget open'
grep -q '^add element inet koop_lease active' "$fixture/nft.input"

# Уже основной: сторож ничего не делает.
PG_RECOVERY=f bash "$fixture/watch.sh"
echo 'HA lease, witness and promotion checks passed'
