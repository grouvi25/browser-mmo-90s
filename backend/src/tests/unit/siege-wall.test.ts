import { describe, expect, it } from 'vitest'
import { SIEGE_WALL, arenaBlockers, canAttackTarget, canMoveTo, hexNeighbours, stepAlongPath, teamSpawnPositions, type GridPosition, type PositionedParticipant } from '../../modules/battles/grid'

// Дима 02.12: на осаде забор — стена, ворота открыты, во двор только через них.
const fighter = (id: string, side: number, x: number, y: number): PositionedParticipant => ({ participantId: id, side, isAlive: true, position: { x, y } })
const key = (cell: GridPosition) => `${cell.x}:${cell.y}`
// Проём ворот между столбами — цепочка от верхнего забора к нижнему.
const GATE: GridPosition[] = [{ x: 5, y: 2 }, { x: 5, y: 3 }, { x: 5, y: 4 }, { x: 6, y: 5 }]

/** Куда можно дойти от клеток start, не наступая на closed. */
function reachable(start: GridPosition[], closed: GridPosition[]): Set<string> {
  const shut = new Set(closed.map(key))
  const seen = new Set(start.map(key))
  const queue = [...start]
  while (queue.length) {
    const cell = queue.shift()!
    for (const next of hexNeighbours(cell)) {
      if (shut.has(key(next)) || seen.has(key(next))) continue
      seen.add(key(next))
      queue.push(next)
    }
  }
  return seen
}

describe('Осада: забор Дома бригад', () => {
  const attackers = teamSpawnPositions(1, 10, true)
  const defenders = teamSpawnPositions(2, 10, true)

  it('по десять мест на сторону, и ни одно не на заборе', () => {
    expect(attackers).toHaveLength(10)
    expect(defenders).toHaveLength(10)
    const wall = new Set(SIEGE_WALL.map(key))
    expect([...attackers, ...defenders].filter(cell => wall.has(key(cell)))).toEqual([])
    expect(new Set([...attackers, ...defenders].map(key)).size).toBe(20)
  })

  it('забор сплошной: закрой ворота — во двор не попасть; открыты — заходишь через них', () => {
    const closed = reachable(attackers, [...SIEGE_WALL, ...GATE])
    expect(defenders.some(cell => closed.has(key(cell)))).toBe(false)
    const open = reachable(attackers, [...SIEGE_WALL])
    expect(defenders.every(cell => open.has(key(cell)))).toBe(true)
  })

  it('на забор не шагнуть и сквозь него не выстрелить', () => {
    const blockers = arenaBlockers(undefined, SIEGE_WALL)
    const outside = fighter('a', 1, 4, 1)
    expect(canMoveTo(outside, { x: 5, y: 1 }, [...blockers, outside])).toBe(false)
    expect(canMoveTo(outside, { x: 4, y: 2 }, [...blockers, outside])).toBe(true)
    // Стрелок во дворе за верхним забором, цель снаружи в том же ряду.
    const shooter = fighter('s', 2, 6, 1)
    const target = fighter('t', 1, 4, 1)
    expect(canAttackTarget(shooter, target, [...blockers, shooter, target], 5)).toBe(false)
    // Без забора тот же выстрел проходит.
    expect(canAttackTarget(shooter, target, [shooter, target], 5)).toBe(true)
  })

  it('обычный командный бой расставляется как раньше', () => {
    expect(teamSpawnPositions(2, 9)).toContainEqual({ x: 6, y: 6 })
    expect(teamSpawnPositions(2, 9, true)).not.toContainEqual({ x: 6, y: 6 })
  })
})

describe('Обход забора', () => {
  it('фигура доходит до цели от любой клетки к любой: забор обходит через ворота', () => {
    const walls = arenaBlockers(undefined, SIEGE_WALL)
    const cells: GridPosition[] = []
    for (let x = 0; x < 10; x++) for (let y = 0; y < 10; y++) {
      if (hexNeighbours({ x, y }).length && !SIEGE_WALL.some(w => w.x === x && w.y === y)) cells.push({ x, y })
    }
    // Каждая седьмая клетка старта: полный перебор 8 742 пар прогнан 22.12, здесь — быстрая сверка.
    for (const start of cells.filter((_, i) => i % 7 === 0)) for (const goal of cells) {
      if (key(start) === key(goal)) continue
      let here = start
      const near = () => hexNeighbours(here).some(c => key(c) === key(goal))
      for (let step = 0; step < 20 && !near(); step++) {
        const me = fighter('me', 1, here.x, here.y)
        const next = stepAlongPath(here, goal, [...walls, me, fighter('goal', 2, goal.x, goal.y)], 'me')
        if (!next) break
        expect(canMoveTo(me, next, walls)).toBe(true)
        here = next
      }
      expect(near(), `${key(start)} → ${key(goal)}`).toBe(true)
    }
  })
})
