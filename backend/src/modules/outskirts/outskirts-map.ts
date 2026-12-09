// =============================================================
// Пригород (Дима 02.12, 08.12): «бегать будет по локации персонаж,
// собирать ресы, нападать друг на друга; ресурсы и боты появляются
// случайно». Здесь геометрия карты: где можно стоять, как идти по
// маршруту и где сейчас игрок, если он вышел в путь в момент t.
//
// Сетка снята с картинки художника скриптом tools/art/outskirts-build.py,
// та же сетка лежит у клиента: путь ищет клиент, сервер его проверяет.
// =============================================================
import { OUTSKIRTS_MAP } from './outskirts-map.data'

export type Point = { x: number; y: number }
export type Path = Point[]

export const MAP = OUTSKIRTS_MAP
const CELL = MAP.cell

/** Можно ли стоять в точке карты (по клетке сетки). */
export function walkable(x: number, y: number): boolean {
  if (!Number.isFinite(x) || !Number.isFinite(y)) return false
  if (x < 0 || y < 0 || x >= MAP.w || y >= MAP.h) return false
  const row = MAP.grid[Math.floor(y / CELL)]
  return row?.[Math.floor(x / CELL)] === '1'
}

/** Отрезок проходим: проверяем точки через половину клетки. */
export function segmentWalkable(a: Point, b: Point): boolean {
  const length = Math.hypot(b.x - a.x, b.y - a.y)
  const steps = Math.max(1, Math.ceil(length / (CELL / 2)))
  for (let i = 0; i <= steps; i++) {
    const t = i / steps
    if (!walkable(a.x + (b.x - a.x) * t, a.y + (b.y - a.y) * t)) return false
  }
  return true
}

export function pathLength(path: Path): number {
  let sum = 0
  for (let i = 1; i < path.length; i++) sum += Math.hypot(path[i].x - path[i - 1].x, path[i].y - path[i - 1].y)
  return sum
}

/** Где игрок через elapsedMs после выхода по маршруту со скоростью speed px/с. */
export function positionAlong(path: Path, elapsedMs: number, speed: number): Point {
  if (!path.length) return { x: MAP.spawn.x, y: MAP.spawn.y }
  let left = Math.max(0, elapsedMs) / 1000 * speed
  for (let i = 1; i < path.length; i++) {
    const a = path[i - 1]
    const b = path[i]
    const step = Math.hypot(b.x - a.x, b.y - a.y)
    if (left <= step) {
      const t = step ? left / step : 1
      return { x: a.x + (b.x - a.x) * t, y: a.y + (b.y - a.y) * t }
    }
    left -= step
  }
  return { ...path[path.length - 1] }
}

/** В какой выход попал игрок, если стоит в нём. */
export function exitAt(p: Point) {
  return MAP.exits.find(e => p.x >= e.x && p.x <= e.x + e.w && p.y >= e.y && p.y <= e.y + e.h) ?? null
}

let reachableCells: Uint8Array | null = null

/**
 * Клетки, до которых можно дойти от ворот. Проходимых кусков на карте
 * несколько: за забором у входа и в углу сверху (Дима 09.12: «левый
 * край возле входа — ресы спавнятся вне зоны поиска»).
 */
export function reachable(x: number, y: number): boolean {
  if (!walkable(x, y)) return false
  if (!reachableCells) {
    const cells = new Uint8Array(MAP.cols * MAP.rows)
    const start = Math.floor(MAP.spawn.y / CELL) * MAP.cols + Math.floor(MAP.spawn.x / CELL)
    const stack = [start]
    cells[start] = 1
    while (stack.length) {
      const at = stack.pop()!
      const r = Math.floor(at / MAP.cols)
      const c = at % MAP.cols
      for (const [dr, dc] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
        const rr = r + dr
        const cc = c + dc
        if (rr < 0 || cc < 0 || rr >= MAP.rows || cc >= MAP.cols) continue
        const next = rr * MAP.cols + cc
        if (cells[next] || MAP.grid[rr][cc] !== '1') continue
        cells[next] = 1
        stack.push(next)
      }
    }
    reachableCells = cells
  }
  return reachableCells[Math.floor(y / CELL) * MAP.cols + Math.floor(x / CELL)] === 1
}

/**
 * Случайная точка, до которой можно дойти от ворот, подальше от входа и от уже занятых мест.
 * random — от 0 до 1 (в тестах подставляется своя).
 */
export function randomSpot(random: () => number, taken: Point[] = [], gap = 64, tries = 200): Point | null {
  for (let i = 0; i < tries; i++) {
    const x = Math.round(CELL + random() * (MAP.w - CELL * 2))
    const y = Math.round(CELL + random() * (MAP.h - CELL * 2))
    if (!reachable(x, y)) continue
    // Вокруг точки тоже должно быть место: иначе ресурс прилипнет к стене.
    if (!reachable(x - CELL, y) || !reachable(x + CELL, y) || !reachable(x, y - CELL) || !reachable(x, y + CELL)) continue
    if (Math.hypot(x - MAP.spawn.x, y - MAP.spawn.y) < 160) continue
    if (MAP.exits.some(e => x > e.x - 80 && x < e.x + e.w + 80 && y > e.y - 80 && y < e.y + e.h + 80)) continue
    if (taken.some(p => Math.hypot(p.x - x, p.y - y) < gap)) continue
    return { x, y }
  }
  return null
}

// ── Боты бродят (Дима 09.12: у ботов и врагов есть ходьба) ──────────────
// Бот ходит по короткому кругу у своего места: дом → точка → дом → точка → дом,
// на каждой точке стоит pause мс. Где он сейчас, считается от времени, а не
// хранится: сервер и игра видят его в одном месте без лишних сообщений.
export const STROLL_SPEED = 35
export type Stroll = { route: Point[]; pause: number; at: number }

export function strollAt(s: Partial<Stroll> & Point, now: number): { at: Point; dir: Point; moving: boolean } {
  const route = s.route && s.route.length > 1 ? s.route : null
  if (!route) return { at: { x: s.x, y: s.y }, dir: { x: 0, y: 1 }, moving: false }
  const pause = Math.max(0, s.pause ?? 0)
  const legs = route.slice(1).map((b, i) => ({ a: route[i], b, ms: Math.hypot(b.x - route[i].x, b.y - route[i].y) / STROLL_SPEED * 1000 }))
  const cycle = legs.reduce((sum, leg) => sum + pause + leg.ms, 0)
  if (cycle <= 0) return { at: { ...route[0] }, dir: { x: 0, y: 1 }, moving: false }
  let t = ((now - (s.at ?? 0)) % cycle + cycle) % cycle
  let dir = { x: 0, y: 1 }
  for (const leg of legs) {
    if (t < pause) return { at: { ...leg.a }, dir, moving: false }
    t -= pause
    dir = { x: leg.b.x - leg.a.x, y: leg.b.y - leg.a.y }
    if (t < leg.ms) {
      const k = leg.ms ? t / leg.ms : 1
      return { at: { x: leg.a.x + dir.x * k, y: leg.a.y + dir.y * k }, dir, moving: true }
    }
    t -= leg.ms
  }
  return { at: { ...route[route.length - 1] }, dir, moving: false }
}

/** Круг прогулки у места home: до двух точек в 50–130 px, к каждой — прямо по проходимому. */
export function strollRoute(from: Point, random: () => number): Point[] {
  // Только x и y: from бывает самим ботом, и маршрут не должен ссылаться на него.
  const home = { x: from.x, y: from.y }
  const stops: Point[] = []
  for (let tries = 0; tries < 40 && stops.length < 2; tries++) {
    const angle = random() * Math.PI * 2, dist = 50 + random() * 80
    const p = { x: Math.round(home.x + Math.cos(angle) * dist), y: Math.round(home.y + Math.sin(angle) * dist) }
    if (walkable(p.x, p.y) && segmentWalkable(home, p) && stops.every(q => Math.hypot(q.x - p.x, q.y - p.y) > 40)) stops.push(p)
  }
  return stops.length ? [home, ...stops.flatMap(p => [p, home])] : [home]
}
