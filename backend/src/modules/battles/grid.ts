import { DESIGNER_CELL_CENTERS, DESIGNER_CELL_NEIGHBOURS } from './designer-grid-adjacency'

// =============================================================
// Поле боя — шестиугольные соты, как в Апехе.
//
// Координаты (x, y) — столбец и ряд смещённой сетки. Величины взяты не
// из формулы, а сняты с решётки слоя «Клетки» файла «ПБ основа.psd»:
// поле там 10×10, ряды перспективные (клетки растут к переднему краю),
// и нечётные ряды сдвинуты ВЛЕВО на половину клетки. Поэтому соседство
// хранится таблицей (designer-grid-adjacency), а не считается по чётности:
// так логика хода не может разойтись с тем, что нарисовано.
//
// Расстояние — длина кратчайшего пути по этой же таблице.
// =============================================================
export const BATTLE_GRID = { width: 10, height: 10 } as const

/** Дуэль (бой один на один) идёт в полосе 3×8 посреди поля: картинка
 *  большая, игровая зона ограничена (обещание игрокам 22.10). */
export const DUEL_ARENA = { x0: 1, x1: 8, y0: 4, y1: 6 } as const
export type Arena = { x0: number; x1: number; y0: number; y1: number }

/** Бочки в полосе дуэли: через них не пройти и не прострелить — укрытие
 *  от стрелка, чтобы до него можно было добежать. */
export const DUEL_OBSTACLES: readonly GridPosition[] = [{ x: 4, y: 6 }, { x: 5, y: 4 }]

/** Забор Дома бригад на поле осады (Дима 02.12: «ворота открыты? ломать их
 *  ещё нечем»). Клетки сняты наложением сетки на рисунок siege-field: сверху
 *  5:0–5:1, снизу 6:6–7:7–7:8–8:9 — сплошная цепочка соседних сот, обойти её
 *  нельзя. Ворота открыты: ряды 2–5 у столба свободны, войти во двор можно
 *  только через них. Сквозь забор не пройти и не прострелить, как сквозь бочку. */
export const SIEGE_WALL: readonly GridPosition[] = [
  { x: 5, y: 0 }, { x: 5, y: 1 },
  { x: 6, y: 6 }, { x: 7, y: 7 }, { x: 7, y: 8 }, { x: 8, y: 9 },
]

export function insideArena(position: GridPosition, arena: Arena): boolean {
  return position.x >= arena.x0 && position.x <= arena.x1 && position.y >= arena.y0 && position.y <= arena.y1
}

const OBSTACLE_ID = 'obstacle:'
const EDGE_ID = 'edge:'

/** Клетки вне полосы и бочки — как неподвижные «занятые» клетки: так их
 *  учитывают и ход, и одновременные перемещения, и луч выстрела (бочки). */
export function arenaBlockers(arena: Arena | undefined, obstacles: readonly GridPosition[] = []): PositionedParticipant[] {
  const out: PositionedParticipant[] = obstacles.map(p => ({ participantId: `${OBSTACLE_ID}${p.x}:${p.y}`, side: 0, isAlive: true, position: { ...p } }))
  if (!arena) return out
  for (let x = 0; x < BATTLE_GRID.width; x++) {
    for (let y = 0; y < BATTLE_GRID.height; y++) {
      if (!insideArena({ x, y }, arena)) out.push({ participantId: `${EDGE_ID}${x}:${y}`, side: 0, isAlive: true, position: { x, y } })
    }
  }
  return out
}

export function hexNeighbours(position: GridPosition): GridPosition[] {
  return (DESIGNER_CELL_NEIGHBOURS[`${position.x}:${position.y}`] ?? []).map(value => {
    const [x, y] = value.split(':').map(Number)
    return { x, y }
  })
}

export interface GridPosition {
  x: number
  y: number
}

export interface PositionedParticipant {
  participantId: string
  side: number
  isAlive: boolean
  position: GridPosition
}

const TEAM_SPAWNS: Readonly<Record<1 | 2, readonly GridPosition[]>> = {
  // Якорь и его шесть соседей: отряд всегда встаёт связным кольцом.
  // Между якорями пять клеток — сходиться есть куда.
  1: [
    { x: 2, y: 5 }, { x: 1, y: 4 }, { x: 2, y: 4 },
    { x: 1, y: 5 }, { x: 3, y: 5 }, { x: 1, y: 6 },
    { x: 2, y: 6 }, { x: 0, y: 5 }, { x: 3, y: 4 },
  ],
  2: [
    { x: 7, y: 5 }, { x: 6, y: 4 }, { x: 7, y: 4 },
    { x: 6, y: 5 }, { x: 8, y: 5 }, { x: 6, y: 6 },
    { x: 7, y: 6 }, { x: 9, y: 5 }, { x: 8, y: 4 },
  ],
}

/** Осада: нападающие снаружи слева, защитники во дворе за забором — ни одна
 *  клетка не на заборе. По десять мест: столько бойцов пускает осада. */
const SIEGE_SPAWNS: Readonly<Record<1 | 2, readonly GridPosition[]>> = {
  1: [...TEAM_SPAWNS[1], { x: 3, y: 6 }],
  2: [
    { x: 8, y: 5 }, { x: 7, y: 5 }, { x: 9, y: 5 },
    { x: 7, y: 4 }, { x: 8, y: 4 }, { x: 7, y: 6 },
    { x: 8, y: 6 }, { x: 9, y: 4 }, { x: 9, y: 6 }, { x: 8, y: 3 },
  ],
}

export function teamSpawnPositions(side: number, count: number, siege = false): GridPosition[] {
  if (!Number.isInteger(count) || count < 1 || count > BATTLE_GRID.height) {
    throw new Error(`Team size must be between 1 and ${BATTLE_GRID.height}`)
  }
  const spawns = siege ? SIEGE_SPAWNS : TEAM_SPAWNS
  return spawns[side === 1 ? 1 : 2].slice(0, count).map(position => ({ ...position }))
}

export function selectEnemyTarget<T extends PositionedParticipant>(
  actor: T,
  participants: T[],
  requestedTargetId?: string,
): T {
  const enemies = participants.filter(participant => participant.isAlive && participant.side !== actor.side)
  const target = requestedTargetId
    ? enemies.find(participant => participant.participantId === requestedTargetId)
    : enemies.length === 1 ? enemies[0] : undefined
  if (!target) throw new Error('Invalid battle target')
  return target
}

export function isInsideGrid(position: GridPosition): boolean {
  return Number.isInteger(position.x) && Number.isInteger(position.y)
    && position.x >= 0 && position.x < BATTLE_GRID.width
    && position.y >= 0 && position.y < BATTLE_GRID.height
}

export function samePosition(a: GridPosition, b: GridPosition): boolean {
  return a.x === b.x && a.y === b.y
}

export function gridDistance(a: GridPosition, b: GridPosition): number {
  if (samePosition(a, b)) return 0
  const target = `${b.x}:${b.y}`
  const visited = new Set([`${a.x}:${a.y}`])
  let frontier = [a]
  for (let distance = 1; frontier.length > 0; distance++) {
    const next: GridPosition[] = []
    for (const cell of frontier) {
      for (const neighbour of hexNeighbours(cell)) {
        const key = `${neighbour.x}:${neighbour.y}`
        if (visited.has(key)) continue
        if (key === target) return distance
        visited.add(key)
        next.push(neighbour)
      }
    }
    frontier = next
  }
  return Number.POSITIVE_INFINITY
}

export function isAdjacentStep(from: GridPosition, to: GridPosition): boolean {
  return isInsideGrid(to) && hexNeighbours(from).some(cell => samePosition(cell, to))
}

export function participantAt(
  participants: PositionedParticipant[],
  position: GridPosition,
  exceptParticipantId?: string,
): PositionedParticipant | undefined {
  return participants.find(participant => participant.isAlive
    && participant.participantId !== exceptParticipantId
    && samePosition(participant.position, position))
}

export function canMoveTo(
  participant: PositionedParticipant,
  destination: GridPosition,
  participants: PositionedParticipant[],
): boolean {
  return isAdjacentStep(participant.position, destination)
    && !participantAt(participants, destination, participant.participantId)
}

export interface GridMoveRequest {
  participantId: string
  destination: GridPosition
}

export function resolveSimultaneousMoves(
  participants: PositionedParticipant[],
  requests: GridMoveRequest[],
): PositionedParticipant[] {
  const activeRequests = requests.filter((request, index) =>
    requests.findIndex(candidate => candidate.participantId === request.participantId) === index)
  if (activeRequests.length !== requests.length) throw new Error('Duplicate movement request')

  for (const request of activeRequests) {
    const actor = participants.find(participant => participant.participantId === request.participantId)
    if (!actor?.isAlive || !isAdjacentStep(actor.position, request.destination)) {
      throw new Error('Invalid destination cell')
    }
  }

  for (let index = 0; index < activeRequests.length; index++) {
    if (activeRequests.slice(index + 1).some(request =>
      samePosition(request.destination, activeRequests[index].destination))) {
      throw new Error('Multiple fighters cannot occupy the same cell')
    }
  }

  for (const request of activeRequests) {
    const blocker = participantAt(participants, request.destination, request.participantId)
    const blockerMovesAway = blocker && activeRequests.some(candidate =>
      candidate.participantId === blocker.participantId
      && !samePosition(candidate.destination, blocker.position))
    if (blocker && !blockerMovesAway) throw new Error('Destination cell is occupied')
  }

  return participants.map(participant => {
    const request = activeRequests.find(candidate => candidate.participantId === participant.participantId)
    return request
      ? { ...participant, position: { ...request.destination } }
      : { ...participant, position: { ...participant.position } }
  })
}

export function isInWeaponRange(
  attacker: GridPosition,
  target: GridPosition,
  maxRange: number,
): boolean {
  return gridDistance(attacker, target) <= Math.max(1, maxRange)
}

// Луч по сотам: линейная интерполяция в кубических координатах с
// округлением к ближайшей клетке. Любая занятая клетка на пути
// прикрывает тех, кто стоит за ней.
export function hasLineOfSight(
  from: GridPosition,
  to: GridPosition,
  participants: PositionedParticipant[],
  attackerId: string,
  targetId: string,
): boolean {
  if (gridDistance(from, to) <= 1) return true
  const start = DESIGNER_CELL_CENTERS[`${from.x}:${from.y}`]
  const end = DESIGNER_CELL_CENTERS[`${to.x}:${to.y}`]
  if (!start || !end) return false
  const dx = end[0] - start[0], dy = end[1] - start[1]
  const lengthSquared = dx * dx + dy * dy
  return !participants.some(participant => {
    if (!participant.isAlive || participant.participantId === attackerId || participant.participantId === targetId) return false
    // Край полосы дуэли — граница хода, а не стена: стрелять вдоль него можно.
    if (participant.participantId.startsWith(EDGE_ID)) return false
    // Питомцы занимают клетку, но выстрел не закрывают: свой помощник перед стрелком
    // оставлял игрока без урона и опыта (Дима 4.11, обращение 13).
    if (/^(helper|dog):/.test(participant.participantId)) return false
    const point = DESIGNER_CELL_CENTERS[`${participant.position.x}:${participant.position.y}`]
    if (!point) return false
    const projection = ((point[0] - start[0]) * dx + (point[1] - start[1]) * dy) / lengthSquared
    if (projection <= 0.05 || projection >= 0.95) return false
    const nearestX = start[0] + projection * dx
    const nearestY = start[1] + projection * dy
    return Math.hypot(point[0] - nearestX, point[1] - nearestY) < 4
  })
}

export function canAttackTarget(
  attacker: PositionedParticipant,
  target: PositionedParticipant,
  participants: PositionedParticipant[],
  maxRange: number,
): boolean {
  if (!attacker.isAlive || !target.isAlive || attacker.side === target.side) return false
  if (!isInWeaponRange(attacker.position, target.position, maxRange)) return false
  return maxRange <= 1 || hasLineOfSight(
    attacker.position,
    target.position,
    participants,
    attacker.participantId,
    target.participantId,
  )
}

/** Соседние клетки, которые сокращают дистанцию, ближайшая первой. */
export function stepToward(from: GridPosition, to: GridPosition): GridPosition[] {
  const current = gridDistance(from, to)
  return hexNeighbours(from)
    .filter(cell => gridDistance(cell, to) < current)
    .sort((a, b) => gridDistance(a, to) - gridDistance(b, to))
}

/** Шаг к цели, а если прямые клетки заняты (бочка, край полосы) — в обход:
 *  сначала сближающие, затем остальные соседние по близости к цели. */
export function stepTowardOrAround(from: GridPosition, to: GridPosition): GridPosition[] {
  const direct = stepToward(from, to)
  const rest = hexNeighbours(from)
    .filter(cell => !direct.some(d => samePosition(d, cell)))
    .sort((a, b) => gridDistance(a, to) - gridDistance(b, to))
  return [...direct, ...rest]
}

/**
 * Первый шаг кратчайшего пути к цели в обход занятых клеток и преград; null — пути нет.
 * Шаг «к цели напрямик» у забора осады ходил туда-сюда: забор надо обходить через ворота.
 */
export function stepAlongPath(from: GridPosition, to: GridPosition, board: readonly PositionedParticipant[], selfId: string): GridPosition | null {
  const key = (cell: GridPosition) => `${cell.x}:${cell.y}`
  const closed = new Set(board.filter(p => p.isAlive && p.participantId !== selfId).map(p => key(p.position)))
  const goal = key(to)
  const seen = new Set([key(from)])
  let frontier = hexNeighbours(from).filter(cell => !closed.has(key(cell))).map(cell => ({ cell, first: cell }))
  for (const item of frontier) seen.add(key(item.cell))
  while (frontier.length > 0) {
    const next: typeof frontier = []
    for (const { cell, first } of frontier) {
      const around = hexNeighbours(cell)
      if (around.some(n => key(n) === goal)) return first
      for (const n of around) {
        if (seen.has(key(n)) || closed.has(key(n))) continue
        seen.add(key(n))
        next.push({ cell: n, first })
      }
    }
    frontier = next
  }
  return null
}

/** Соседние клетки, отсортированные по удалению от угрозы. */
export function stepAway(from: GridPosition, threat: GridPosition): GridPosition[] {
  return hexNeighbours(from)
    .sort((a, b) => gridDistance(b, threat) - gridDistance(a, threat))
}

