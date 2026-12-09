// Пригород: та же геометрия, что у сервера (backend/modules/outskirts/outskirts-map.ts),
// плюс поиск пути по сетке. Сервер проверяет маршрут теми же правилами.
import { OUTSKIRTS_MAP as MAP } from './outskirts-map.data'

export type Point = { x: number; y: number }
export { MAP }
const CELL = MAP.cell

export function walkable(x: number, y: number): boolean {
  if (!Number.isFinite(x) || !Number.isFinite(y)) return false
  if (x < 0 || y < 0 || x >= MAP.w || y >= MAP.h) return false
  return MAP.grid[Math.floor(y / CELL)]?.[Math.floor(x / CELL)] === '1'
}

export function segmentWalkable(a: Point, b: Point): boolean {
  const length = Math.hypot(b.x - a.x, b.y - a.y)
  const steps = Math.max(1, Math.ceil(length / (CELL / 2)))
  for (let i = 0; i <= steps; i++) {
    const t = i / steps
    if (!walkable(a.x + (b.x - a.x) * t, a.y + (b.y - a.y) * t)) return false
  }
  return true
}

export function pathLength(path: Point[]): number {
  let sum = 0
  for (let i = 1; i < path.length; i++) sum += Math.hypot(path[i].x - path[i - 1].x, path[i].y - path[i - 1].y)
  return sum
}

/** Где идущий через elapsedMs и куда смотрит (вектор текущего отрезка). */
export function positionAlong(path: Point[], elapsedMs: number, speed: number): { at: Point; dir: Point; moving: boolean } {
  if (!path.length) return { at: { x: MAP.spawn.x, y: MAP.spawn.y }, dir: { x: 0, y: 1 }, moving: false }
  let left = Math.max(0, elapsedMs) / 1000 * speed
  for (let i = 1; i < path.length; i++) {
    const a = path[i - 1]
    const b = path[i]
    const step = Math.hypot(b.x - a.x, b.y - a.y)
    if (left <= step && step > 0) {
      const t = left / step
      return { at: { x: a.x + (b.x - a.x) * t, y: a.y + (b.y - a.y) * t }, dir: { x: b.x - a.x, y: b.y - a.y }, moving: true }
    }
    left -= step
  }
  const last = path[path.length - 1]
  const prev = path.length > 1 ? path[path.length - 2] : last
  return { at: { ...last }, dir: { x: last.x - prev.x, y: last.y - prev.y }, moving: false }
}

export function exitAt(p: Point) {
  return MAP.exits.find(e => p.x >= e.x && p.x <= e.x + e.w && p.y >= e.y && p.y <= e.y + e.h) ?? null
}

const cellOf = (p: Point) => ({ cx: Math.floor(p.x / CELL), cy: Math.floor(p.y / CELL) })
const open = (cx: number, cy: number) => cx >= 0 && cy >= 0 && cx < MAP.cols && cy < MAP.rows && MAP.grid[cy][cx] === '1'
const center = (cx: number, cy: number) => ({ x: cx * CELL + CELL / 2, y: cy * CELL + CELL / 2 })

/** Ближайшая проходимая клетка к точке (клик в забор — идём к забору). */
function nearestOpen(p: Point): { cx: number; cy: number } | null {
  const { cx, cy } = cellOf(p)
  if (open(cx, cy)) return { cx, cy }
  for (let r = 1; r < 12; r++) {
    let best: { cx: number; cy: number; d: number } | null = null
    for (let dy = -r; dy <= r; dy++) for (let dx = -r; dx <= r; dx++) {
      if (Math.max(Math.abs(dx), Math.abs(dy)) !== r || !open(cx + dx, cy + dy)) continue
      const d = dx * dx + dy * dy
      if (!best || d < best.d) best = { cx: cx + dx, cy: cy + dy, d }
    }
    if (best) return best
  }
  return null
}

/**
 * Путь от from до to: A* по клеткам с диагоналями, потом выпрямление —
 * оставляем только повороты, между которыми видно напрямую.
 */
export function findPath(from: Point, to: Point): Point[] | null {
  const start = nearestOpen(from)
  const goal = nearestOpen(to)
  if (!start || !goal) return null
  const W = MAP.cols
  const key = (cx: number, cy: number) => cy * W + cx
  const g = new Map<number, number>()
  const came = new Map<number, number>()
  const heap: Array<[number, number]> = []
  const push = (f: number, k: number) => {
    heap.push([f, k])
    let i = heap.length - 1
    while (i > 0) {
      const p = (i - 1) >> 1
      if (heap[p][0] <= heap[i][0]) break
      ;[heap[p], heap[i]] = [heap[i], heap[p]]
      i = p
    }
  }
  const pop = () => {
    const top = heap[0]
    const last = heap.pop()!
    if (heap.length) {
      heap[0] = last
      let i = 0
      for (;;) {
        const l = i * 2 + 1, r = l + 1
        let m = i
        if (l < heap.length && heap[l][0] < heap[m][0]) m = l
        if (r < heap.length && heap[r][0] < heap[m][0]) m = r
        if (m === i) break
        ;[heap[m], heap[i]] = [heap[i], heap[m]]
        i = m
      }
    }
    return top
  }
  const h = (cx: number, cy: number) => {
    const dx = Math.abs(cx - goal.cx), dy = Math.abs(cy - goal.cy)
    return Math.max(dx, dy) + 0.414 * Math.min(dx, dy)
  }
  const s = key(start.cx, start.cy), t = key(goal.cx, goal.cy)
  g.set(s, 0)
  push(h(start.cx, start.cy), s)
  let found = s === t
  while (heap.length && !found) {
    const [, k] = pop()
    if (k === t) { found = true; break }
    const cx = k % W, cy = Math.floor(k / W)
    const base = g.get(k)!
    for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) {
      if (!dx && !dy) continue
      const nx = cx + dx, ny = cy + dy
      if (!open(nx, ny)) continue
      // По диагонали не срезаем угол стены.
      if (dx && dy && (!open(cx + dx, cy) || !open(cx, cy + dy))) continue
      const nk = key(nx, ny)
      const cost = base + (dx && dy ? 1.414 : 1)
      if (cost < (g.get(nk) ?? Infinity)) {
        g.set(nk, cost)
        came.set(nk, k)
        push(cost + h(nx, ny), nk)
      }
    }
  }
  if (!found) return null
  const cells: Point[] = []
  for (let k: number | undefined = t; k !== undefined; k = came.get(k)) {
    cells.push(center(k % W, Math.floor(k / W)))
    if (k === s) break
  }
  cells.reverse()
  // Концы — точные: старт там, где стоим, финиш — куда кликнули, если туда можно.
  const points = [from, ...cells.slice(1, -1), walkable(to.x, to.y) ? to : cells[cells.length - 1]]
  const out: Point[] = [points[0]]
  let anchor = 0
  for (let i = 2; i < points.length; i++) {
    if (!segmentWalkable(points[anchor], points[i])) {
      out.push(points[i - 1])
      anchor = i - 1
    }
  }
  if (points.length > 1) out.push(points[points.length - 1])
  return out.map(p => ({ x: Math.round(p.x), y: Math.round(p.y) }))
}

/** Обрезать путь так, чтобы остановиться в stop px от его конца. */
export function trimEnd(path: Point[], stop: number): Point[] {
  const total = pathLength(path)
  if (total <= stop) return [path[0], path[0]]
  const keep = total - stop
  const out: Point[] = [path[0]]
  let walked = 0
  for (let i = 1; i < path.length; i++) {
    const a = path[i - 1], b = path[i]
    const step = Math.hypot(b.x - a.x, b.y - a.y)
    if (walked + step >= keep) {
      const t = step ? (keep - walked) / step : 0
      out.push({ x: Math.round(a.x + (b.x - a.x) * t), y: Math.round(a.y + (b.y - a.y) * t) })
      return out
    }
    out.push(b)
    walked += step
  }
  return out
}

type Box = { x: number; y: number; w: number; h: number }
/**
 * Поле крестом (карта v2): куда камера может смотреть, не захватывая пустоту.
 * Это сплошные полосы кусков: ряды (куски бок о бок) и столбцы (друг над другом).
 * Экран целиком внутри одной полосы — значит, за краем ничего не видно.
 */
const BARS: Box[] = (() => {
  const tiles = MAP.tiles
  const bars: Box[] = [...tiles]
  const runs = (key: 'y' | 'x', along: 'x' | 'y', size: 'w' | 'h') => {
    const lines = new Map<number, Box[]>()
    for (const tile of tiles) lines.set(tile[key], [...(lines.get(tile[key]) ?? []), tile])
    for (const line of lines.values()) {
      line.sort((a, b) => a[along] - b[along])
      let run = { ...line[0] }
      for (const tile of line.slice(1)) {
        if (tile[along] === run[along] + run[size]) run = { ...run, [size]: run[size] + tile[size] }
        else { bars.push(run); run = { ...tile } }
      }
      bars.push(run)
    }
  }
  runs('y', 'x', 'w')
  runs('x', 'y', 'h')
  return bars
})()
export const TILE_MIN = { w: Math.min(...MAP.tiles.map(tile => tile.w)), h: Math.min(...MAP.tiles.map(tile => tile.h)) }
/** Куда поставить левый верхний угол экрана в полосе: ближе всего к want. */
const fitIn = (bar: Box, want: Point, w: number, h: number): Point => ({
  x: Math.max(bar.x, Math.min(bar.x + bar.w - w, want.x)),
  y: Math.max(bar.y, Math.min(bar.y + bar.h - h, want.y)),
})
/** Ближайшее к want место камеры, где весь экран над картой; inside — только полосы, где стоит игрок. */
export function cameraAt(want: Point, w: number, h: number, inside?: Point): Point {
  let best: Point | null = null
  let bestD = Infinity
  for (const bar of BARS) {
    if (bar.w < w || bar.h < h) continue
    if (inside && (inside.x < bar.x || inside.x >= bar.x + bar.w || inside.y < bar.y || inside.y >= bar.y + bar.h)) continue
    const p = fitIn(bar, want, w, h)
    const d = Math.hypot(p.x - want.x, p.y - want.y)
    if (d < bestD) { best = p; bestD = d }
  }
  return best ?? (inside ? cameraAt(want, w, h) : want)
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

/**
 * Шаг камеры к want без рывков (Дима 09.12: «на стыках, и даже где ровно, экран дёргало»).
 * Раньше камеру каждый кадр ставили в ближайшую полосу — на стыке полос ближайшая
 * менялась, и экран прыгал на десятки пикселей за кадр. Теперь камера едет на долю
 * пути к want (want уже поставлен в полосу игрока — cameraAt с inside), не быстрее
 * maxStep за кадр, и, если упёрлась в край, скользит вдоль него внутри той полосы, где стоит.
 * За кадр она сдвигается не дальше, чем просили, а за край карты не заглядывает.
 */
export function cameraStep(cam: Point, want: Point, w: number, h: number, ease: number, maxStep = Infinity): Point {
  const rooms = BARS.filter(bar => bar.w >= w && bar.h >= h)
    .map(bar => ({ x0: bar.x, y0: bar.y, x1: bar.x + bar.w - w, y1: bar.y + bar.h - h }))
  const dx = (want.x - cam.x) * ease, dy = (want.y - cam.y) * ease
  // Переход на соседний кусок — не прыжок, а проезд с ограниченной скоростью.
  const k = Math.min(1, maxStep / (Math.hypot(dx, dy) || 1))
  const next = { x: cam.x + dx * k, y: cam.y + dy * k }
  if (rooms.length === 0) return next
  const holds = (r: typeof rooms[number], p: Point) => p.x >= r.x0 - 0.5 && p.x <= r.x1 + 0.5 && p.y >= r.y0 - 0.5 && p.y <= r.y1 + 0.5
  if (rooms.some(r => holds(r, next))) return next
  const mine = rooms.filter(r => holds(r, cam))
  // Камера вне всех полос (первый кадр, поворот экрана) — ставим в ближайшую.
  if (mine.length === 0) return cameraAt(want, w, h)
  // Упёрлись: пробуем скользнуть вдоль края полосы или проехать одной осью — к
  // соседней полосе на стыке. Из того, что не выводит за край, берём ближайшее к want.
  const cap = (v: number) => Math.max(-maxStep, Math.min(maxStep, v))
  const options: Point[] = mine.map(r => ({ x: Math.max(r.x0, Math.min(r.x1, next.x)), y: Math.max(r.y0, Math.min(r.y1, next.y)) }))
  options.push({ x: cam.x, y: cam.y + cap(want.y - cam.y) }, { x: cam.x + cap(want.x - cam.x), y: cam.y })
  let best = cam
  let bestD = Math.hypot(want.x - cam.x, want.y - cam.y)
  for (const p of options) {
    if (!rooms.some(r => holds(r, p))) continue
    const d = Math.hypot(want.x - p.x, want.y - p.y)
    if (d < bestD) { best = p; bestD = d }
  }
  return best
}
