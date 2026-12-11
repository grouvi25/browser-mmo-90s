#!/usr/bin/env bash
# Аренда игры. Стоит на обоих серверах: правила ядра закрывают сеть игры (мост mmo90s_network),
# пока у сервера нет аренды свидетеля, даже при остановленном таймере. Реплике оставлен
# только путь к туннелю репликации (172.17.0.1:15432 и :16379), иначе она не догонит основной.
#   --init  — загрузить правила (до Docker, юнит koop-lease-firewall);
#   --renew — продлить аренду на 90 с у Timeweb, а если он молчит — у соседа-реплики;
#   --check — аренда сейчас действует (для выката).
set -euo pipefail
S="$(dirname "$(realpath "$0")")"
source "$S/health.sh"
source /etc/koop-lease-network
[[ "$KOOP_BRIDGE" =~ ^br-[a-f0-9]{12}$ ]]
[[ "$KOOP_SUBNET" =~ ^[0-9.]+/[0-9]+$ ]]
witness="$KOOP_WITNESS"
peer="$KOOP_PEER_IP"
tunnel=172.17.0.1

clear_lease() {
  nft -f - <<'NFT'
flush set inet koop_lease active
flush set bridge koop_lease active
NFT
}

case "${1:-}" in
  --init)
    # Загружается до Docker. Один атомарный пакет заменяет обе таблицы.
    nft -f - <<NFT
add table inet koop_lease
add table bridge koop_lease
delete table inet koop_lease
delete table bridge koop_lease
table inet koop_lease {
  set active { type ifname; flags timeout; }
  chain guard {
    iifname @active accept
    oifname @active accept
    ip saddr $KOOP_SUBNET ip daddr $tunnel tcp dport { 15432, 16379 } accept
    ip saddr $tunnel ip daddr $KOOP_SUBNET tcp sport { 15432, 16379 } accept
    iifname "$KOOP_BRIDGE" drop
    oifname "$KOOP_BRIDGE" drop
    ip saddr $KOOP_SUBNET drop
    ip daddr $KOOP_SUBNET drop
  }
  chain input { type filter hook input priority -50; policy accept; jump guard; }
  chain output { type filter hook output priority -50; policy accept; jump guard; }
  chain forward { type filter hook forward priority -50; policy accept; jump guard; }
}
table bridge koop_lease {
  set active { type ifname; flags timeout; }
  chain forward {
    type filter hook forward priority -300; policy accept;
    meta ibrname @active accept
    meta obrname @active accept
    meta ibrname "$KOOP_BRIDGE" drop
    meta obrname "$KOOP_BRIDGE" drop
    ip saddr $KOOP_SUBNET drop
    ip daddr $KOOP_SUBNET drop
  }
}
NFT
    ;;
  --renew)
    read -r started _ < /proc/uptime
    if ! answer="$(timeout -k 1 5 ssh -n -i /root/.ssh/koop_lease -o BatchMode=yes \
      -o ConnectTimeout=3 -o StrictHostKeyChecking=yes "root@$witness" renew)"; then
      answer="$(timeout -k 1 4 ssh -n -i /root/.ssh/koop_peer_lease -o BatchMode=yes \
        -o IdentitiesOnly=yes -o ConnectTimeout=3 -o StrictHostKeyChecking=yes \
        -o UserKnownHostsFile=/root/.ssh/known_hosts_koop_peer "root@$peer" renew)" || exit 1
    fi
    case "$answer" in
      revoked) clear_lease; exit 0 ;;
      granted) ;;
      *) exit 1 ;;
    esac
    read -r now _ < /proc/uptime
    left="$((90 - (${now%.*} - ${started%.*})))"
    [ "$left" -ge 80 ]
    nft -f - <<NFT
flush set inet koop_lease active
flush set bridge koop_lease active
add element inet koop_lease active { "$KOOP_BRIDGE" timeout ${left}s }
add element bridge koop_lease active { "$KOOP_BRIDGE" timeout ${left}s }
NFT
    ;;
  --check)
    network="$(docker network inspect mmo90s_network --format '{{.Id}} {{(index .IPAM.Config 0).Subnet}}')"
    read -r id subnet <<< "$network"
    [ "br-${id:0:12}" = "$KOOP_BRIDGE" ] && [ "$subnet" = "$KOOP_SUBNET" ]
    nft get element inet koop_lease active "{ \"$KOOP_BRIDGE\" }" >/dev/null
    nft get element bridge koop_lease active "{ \"$KOOP_BRIDGE\" }" >/dev/null
    ;;
  *) exit 2 ;;
esac
