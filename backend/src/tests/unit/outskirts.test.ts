// Пригород (Дима 08.12): геометрия карты и правила, которые не трогают базу.
import { describe, expect, it } from 'vitest'
import { MAP, STROLL_SPEED, exitAt, pathLength, positionAlong, randomSpot, segmentWalkable, standingSpot, strollAt, strollRoute, unpackGrid, walkable } from '../../modules/outskirts/outskirts-map'
import { chooseBot, lookOf, mobNear, pathRefusal, pickWeighted } from '../../modules/outskirts/outskirts.service'
import { BalanceConfig } from '../../config/balance.config'

/** Середина озера. */
const LAKE = { x: 4800, y: 7200 }

const seeded = (seed: number) => () => {
  seed = (seed * 16807) % 2147483647
  return (seed - 1) / 2147483646
}

describe('карта пригорода', () => {
  it('сетка совпадает с размером карты, вход и выходы проходимы', () => {
    const lengths = MAP.grid.split(',').map(run => parseInt(run, 36))
    expect(lengths.reduce((a, b) => a + b, 0)).toBe(MAP.cols * MAP.rows)
    expect(MAP.cols * MAP.cell).toBe(MAP.w)
    expect(MAP.rows * MAP.cell).toBe(MAP.h)
    expect([...unpackGrid('2,3,1', 6)]).toEqual([0, 0, 1, 1, 1, 0])
    expect(walkable(MAP.spawn.x, MAP.spawn.y)).toBe(true)
    for (const e of MAP.exits) {
      expect(walkable(e.x + e.w / 2, e.y + e.h / 2)).toBe(true)
      expect(exitAt({ x: e.x + 1, y: e.y + 1 })?.key).toBe(e.key)
    }
    expect(exitAt(MAP.spawn)).toBeNull()
  })

  it('за краем карты и в овраге стоять нельзя', () => {
    expect(walkable(-1, 10)).toBe(false)
    expect(walkable(MAP.w + 5, 10)).toBe(false)
    expect(walkable(NaN, 10)).toBe(false)
    // Озеро, овраг под первым участком и пустота слева от леса.
    expect(walkable(LAKE.x, LAKE.y)).toBe(false)
    expect(walkable(MAP.spawn.x + 1200, 9520)).toBe(false)
    expect(walkable(8000, 2000)).toBe(false)
  })

  it('отрезок через непроходимое не проходит', () => {
    expect(segmentWalkable(MAP.spawn, { x: MAP.spawn.x + 20, y: MAP.spawn.y })).toBe(true)
    expect(segmentWalkable(MAP.spawn, LAKE)).toBe(false)
  })

  it('позиция по маршруту: начало, середина, конец и дальше конца', () => {
    const path = [{ x: 0, y: 0 }, { x: 100, y: 0 }, { x: 100, y: 100 }]
    expect(pathLength(path)).toBe(200)
    expect(positionAlong(path, 0, 100)).toEqual({ x: 0, y: 0 })
    expect(positionAlong(path, 500, 100)).toEqual({ x: 50, y: 0 })
    expect(positionAlong(path, 1500, 100)).toEqual({ x: 100, y: 50 })
    expect(positionAlong(path, 9000, 100)).toEqual({ x: 100, y: 100 })
    expect(positionAlong([], 0, 100)).toEqual(MAP.spawn)
  })

  it('от ворот можно дойти в каждый район, за воротами тоже карта (Дима 27.12)', () => {
    // Клетки, куда от ворот не дойти, закрывает сборщик: проходимо — значит, дойти можно.
    const seen = new Uint8Array(MAP.cols * MAP.rows)
    const at = (x: number, y: number) => Math.floor(y / MAP.cell) * MAP.cols + Math.floor(x / MAP.cell)
    const todo = [at(MAP.spawn.x, MAP.spawn.y)]
    seen[todo[0]] = 1
    while (todo.length) {
      const k = todo.pop()!
      for (const [dx, dy] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
        const cx = k % MAP.cols + dx, cy = Math.floor(k / MAP.cols) + dy
        if (cx < 0 || cy < 0 || cx >= MAP.cols || cy >= MAP.rows) continue
        const next = cy * MAP.cols + cx
        if (seen[next] || !walkable(cx * MAP.cell + 1, cy * MAP.cell + 1)) continue
        seen[next] = 1
        todo.push(next)
      }
    }
    let open = 0
    for (let k = 0; k < seen.length; k++) if (walkable(k % MAP.cols * MAP.cell + 1, Math.floor(k / MAP.cols) * MAP.cell + 1)) open++
    expect(seen.reduce((a, b) => a + b, 0)).toBe(open)
    // Дороги между районами из «Мира» художника: дачи, озеро, лес, склады, мост через овраг.
    for (const [x, y] of [[3200, 3177], [0, 1870], [0, 3510], [5398, -640], [9600, 1942], [9600, 3268], [12210, -640]]) {
      expect(seen[at(x + 12800, y + 5440)], `${x},${y}`).toBe(1)
    }
  })

  it('случайные места проходимы, не у входа и не друг на друге', () => {
    const random = seeded(7)
    const taken: Array<{ x: number; y: number }> = []
    for (let i = 0; i < 30; i++) {
      const spot = randomSpot(random, taken, 72)
      expect(spot).not.toBeNull()
      expect(walkable(spot!.x, spot!.y)).toBe(true)
      expect(Math.hypot(spot!.x - MAP.spawn.x, spot!.y - MAP.spawn.y)).toBeGreaterThanOrEqual(160)
      expect(taken.every(p => Math.hypot(p.x - spot!.x, p.y - spot!.y) >= 72)).toBe(true)
      taken.push(spot!)
    }
  })
})

// №300: остановился у самого края ёлки — округление ставило внутрь неё, и любой путь отклонялся.
describe('где встать у ёлки', () => {
  it.each([[18063.766537296793, 8270.83268648397], [23615.542584591323, 9390.627753773972], [17247.75105780561, 8176.7468265831685]])('у края клетки %s, %s — в своей клетке', (x, y) => {
    expect(walkable(x, y)).toBe(true)
    expect(walkable(Math.round(x), Math.round(y))).toBe(false)
    const spot = standingSpot({ x, y })!
    expect(spot).toEqual({ x: Math.floor(x), y: Math.floor(y) })
    expect(walkable(spot.x, spot.y)).toBe(true)
  })

  it('на срезанном углу — в ближайшей открытой, посреди озера — негде', () => {
    const inside = { x: 18064.4, y: 8270.8 }
    expect(walkable(inside.x, inside.y)).toBe(false)
    const spot = standingSpot(inside)!
    expect(walkable(spot.x, spot.y)).toBe(true)
    expect(Math.hypot(spot.x - inside.x, spot.y - inside.y)).toBeLessThan(48)
    expect(standingSpot(LAKE)).toBeNull()
    expect(standingSpot({ x: NaN, y: 1 })).toBeNull()
  })
})

describe('правила пригорода', () => {
  const from = { x: MAP.spawn.x, y: MAP.spawn.y }

  it('маршрут: начало там, где стоишь, только по проходимому, не слишком длинный', () => {
    expect(pathRefusal([from, { x: from.x + 40, y: from.y }], from)).toBeNull()
    expect(pathRefusal([{ x: from.x + 300, y: from.y }, { x: from.x + 340, y: from.y }], from)).toMatch('не там')
    expect(pathRefusal([from, { x: MAP.spawn.x, y: MAP.h - 30 }], from)).toMatch('не пройти')
    expect(pathRefusal([from], from)).toMatch('не годится')
    expect(pathRefusal('кря', from)).toMatch('не годится')
    expect(pathRefusal([from, { x: 'a', y: 1 }], from)).toMatch('не годится')
    const zigzag = Array.from({ length: 70 }, (_, i) => ({ x: from.x + (i % 2) * 100, y: from.y }))
    expect(pathRefusal(zigzag, from)).toMatch('далеко')
  })

  it('персонаж на карте: по полу, вариант у игрока всегда один, все три в ходу (Дима 09.12)', () => {
    const ids = Array.from({ length: 60 }, (_, i) => `char-${i}`)
    expect(ids.every(id => /^m[123]$/.test(lookOf(id, 'MALE')))).toBe(true)
    expect(ids.every(id => /^w[123]$/.test(lookOf(id, 'FEMALE')))).toBe(true)
    expect(lookOf('char-7', 'MALE')).toBe(lookOf('char-7', 'MALE'))
    expect(lookOf('char-7', null)).toBe(lookOf('char-7', 'MALE'))
    expect(new Set(ids.map(id => lookOf(id, 'MALE'))).size).toBe(3)
  })

  it('бот бродит по кругу у своего места, только по проходимому, и возвращается домой', () => {
    let seed = 7
    const random = () => { seed = (seed * 16807) % 2147483647; return seed / 2147483647 }
    for (let i = 0; i < 40; i++) {
      const home = randomSpot(random)!
      const route = strollRoute(home, random)
      expect(route[0]).toEqual(home)
      expect(route[route.length - 1]).toEqual(home)
      for (let k = 1; k < route.length; k++) expect(segmentWalkable(route[k - 1], route[k])).toBe(true)
      const mob = { ...home, route, pause: 4000, at: 1000 }
      const cycle = route.length > 1 ? (route.length - 1) * 4000 + pathLength(route) / STROLL_SPEED * 1000 : 0
      expect(strollAt(mob, 1000).at).toEqual(home)
      if (cycle) expect(strollAt(mob, 1000 + cycle + 10).at).toEqual(home)
      for (let t = 0; t < 60_000; t += 700) {
        const p = strollAt(mob, t).at
        expect(Math.hypot(p.x - home.x, p.y - home.y)).toBeLessThanOrEqual(131)
        expect(walkable(p.x, p.y)).toBe(true)
      }
    }
  })

  it('прогулку старому боту строим от него самого — маршрут без ссылки на бота, сохраняется в JSON', () => {
    const mob: Record<string, unknown> = { id: 'old', kind: 'b1', x: MAP.spawn.x + 200, y: MAP.spawn.y }
    mob.route = strollRoute(mob as unknown as { x: number; y: number }, (() => { let k = 0; return () => (k = (k * 7 + 3) % 11) / 11 })())
    expect((mob.route as unknown[]).length).toBeGreaterThan(1)
    expect(() => JSON.stringify(mob)).not.toThrow()
  })

  it('бот без прогулки стоит на месте; драка засчитывается, если бот отошёл, пока игрок думал', () => {
    expect(strollAt({ x: 100, y: 200 }, 5000)).toEqual({ at: { x: 100, y: 200 }, dir: { x: 0, y: 1 }, moving: false })
    const mob = { id: 'm', kind: 'b1', x: 1000, y: 1000, route: [{ x: 1000, y: 1000 }, { x: 1130, y: 1000 }, { x: 1000, y: 1000 }], pause: 3000, at: 0 }
    // 3 с стоит дома, потом ~3.7 с идёт вправо на 130 px.
    expect(strollAt(mob, 2000).moving).toBe(false)
    expect(strollAt(mob, 4000).moving).toBe(true)
    const away = strollAt(mob, 3000 + 130 / STROLL_SPEED * 1000 + 500).at
    expect(away.x).toBe(1130)
    expect(mobNear({ x: 1000, y: 1000 }, mob, 3000 + 130 / STROLL_SPEED * 1000 + 500)).toBe(true)
    expect(mobNear({ x: 1000, y: 1400 }, mob, 8000)).toBe(false)
  })

  it('бот Б — на уровне игрока, бандит В — ступенью сильнее', () => {
    const bots = [{ code: 'l1', battleLevel: 1 }, { code: 'l4', battleLevel: 4 }, { code: 'l2', battleLevel: 2 }, { code: 'l6', battleLevel: 6 }]
    expect(chooseBot(bots, 5, false)?.code).toBe('l4')
    expect(chooseBot(bots, 5, true)?.code).toBe('l6')
    expect(chooseBot(bots, 2, false)?.code).toBe('l2')
    expect(chooseBot(bots, 2, true)?.code).toBe('l4')
    expect(chooseBot(bots, 30, true)?.code).toBe('l6')
    expect(chooseBot(bots, 0, false)?.code).toBe('l1')
    expect(chooseBot([], 3, false)).toBeNull()
  })

  it('выбор по весам и конфиг находок', () => {
    const rows = { a: { weight: 1 }, b: { weight: 3 }, z: { weight: 0 } }
    expect(pickWeighted(rows, 0)[0]).toBe('a')
    expect(pickWeighted(rows, 0.3)[0]).toBe('b')
    expect(pickWeighted(rows, 0.999)[0]).toBe('b')
    for (const find of Object.values(BalanceConfig.outskirts.finds)) {
      expect(find.loot.length).toBeGreaterThan(0)
      expect(find.sprites.length).toBeGreaterThan(0)
    }
  })
})
