#!/usr/bin/env bash
# Вход автовыкатки на сервер. Ключ из GitHub прописан в authorized_keys с forced command,
# поэтому этот скрипт принимает только эти команды и не даёт выполнить что-то другое.
set -euo pipefail
T=/opt/mmo90s-tools

case "${SSH_ORIGINAL_COMMAND:-}" in
  ping)
    echo ok
    ;;
  load)
    gunzip | docker load
    ;;
  pull-ghcr\ *)
    # Образы прогона из ghcr.io (11.12: поток docker save | ssh load на Beget вставал).
    # Пропуск GitHub приходит через stdin, лежит только во временной папке и умирает с прогоном.
    sha="${SSH_ORIGINAL_COMMAND#pull-ghcr }"
    [[ "$sha" =~ ^[0-9a-f]{40}$ ]] || { echo "Плохой коммит" >&2; exit 2; }
    DOCKER_CONFIG="$(mktemp -d)"
    export DOCKER_CONFIG
    trap 'rm -rf "$DOCKER_CONFIG"' EXIT
    head -c 4096 | docker login ghcr.io -u github --password-stdin >/dev/null
    for s in backend worker frontend; do
      img="ghcr.io/grouvi25/mmo90s-$s:$sha"
      docker pull -q "$img"
      docker tag "$img" "mmo90s-$s:incoming"
      docker rmi "$img" >/dev/null
    done
    echo "образы $sha получены"
    ;;
  board-gate\ *)
    # Замок доски (09.12): у каждого нового коммита задача на доске и свои файлы.
    sha="${SSH_ORIGINAL_COMMAND#board-gate }"
    [[ "$sha" =~ ^[0-9a-f]{40}$ ]] || { echo "Плохой коммит" >&2; exit 2; }
    bash "$T/board-gate.sh" "$sha"
    ;;
  deploy\ *)
    sha="${SSH_ORIGINAL_COMMAND#deploy }"
    [[ "$sha" =~ ^[0-9a-f]{40}$ ]] || { echo "Плохой коммит" >&2; exit 2; }
    rm -f "$T/cd.status"
    # Выкат живёт отдельно от SSH: при обрыве связи он доедет или откатится сам.
    setsid nohup flock -n "$T/cd.lock" bash "$T/cd-deploy.sh" "$sha" > "$T/cd.log" 2>&1 < /dev/null &
    tail --pid=$! -n +1 -f "$T/cd.log"
    [ "$(cat "$T/cd.status" 2>/dev/null)" = ok ]
    ;;
  *)
    echo "Команда запрещена" >&2
    exit 2
    ;;
esac
