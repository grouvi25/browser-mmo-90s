#!/usr/bin/env bash
# Замок доски перед выкладкой (09.12, backend/src/modules/dev-board/dev-board.gate.ts).
# Берёт коммиты от выкачанного сейчас до нового и спрашивает доску: у каждого ли
# есть номер задачи, его ли задача и не лезет ли он в файлы чужой задачи.
# Код 1 — выкладка стоит, причины пишет и сюда, и бот в «Задачи».
# Правки этого файла вступают в силу после ручного копирования в /opt/mmo90s-tools.
set -uo pipefail
SHA="$1"
P=/opt/mmo90s
C="docker compose -p mmo90s -f docker-compose.prod.yml -f docker-compose.vps.yml"
cd "$P"
if ! $C exec -T backend test -f dist/scripts/dev-board-gate.js 2>/dev/null; then
  echo "Замка доски в выкачанной версии ещё нет — пропускаю"
  exit 0
fi
git fetch -q --depth 300 origin "$SHA" || { echo "Не скачался коммит — замок пропущен"; exit 0; }
BASE="$(git rev-parse HEAD)"
if git merge-base --is-ancestor "$BASE" "$SHA" 2>/dev/null; then RANGE="$BASE..$SHA"; else RANGE="-1 $SHA"; fi
# shellcheck disable=SC2086
git log --no-merges --format='%x1e%H%x1f%ae%x1f%an%x1f%B%x1f' --name-only $RANGE \
  | $C exec -T backend node dist/scripts/dev-board-gate.js check "$SHA"
