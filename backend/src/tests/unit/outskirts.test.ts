// Пригород (Дима 08.12): геометрия карты и правила, которые не трогают базу.
import { describe, expect, it } from 'vitest'
import { MAP, exitAt, pathLength, positionAlong, randomSpot, reachable, segmentWalkable, walkable } from '../../modules/outskirts/outskirts-map'
import { chooseBot, lookOf, pathRefusal, pickWeighted } from '../../modules/outskirts/outskirts.service'
import { BalanceConfig } from '../../config/balance.config'

const seeded = (seed: number) => () => {
  seed = (seed * 16807) % 2147483647
  return (seed - 1) / 2147483646
}

describe('карта пригорода', () => {
  it('сетка совпадает с размером карты, вход и выходы проходимы', () => {
    expect(MAP.grid).toHaveLength(MAP.rows)
    expect(MAP.grid.every(row => row.length === MAP.cols)).toBe(true)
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
    // Правый нижний угол — овраг.
    expect(walkable(MAP.w - 20, MAP.h - 20)).toBe(false)
  })

  it('отрезок через непроходимое не проходит', () => {
    expect(segmentWalkable(MAP.spawn, { x: MAP.spawn.x + 20, y: MAP.spawn.y })).toBe(true)
    expect(segmentWalkable(MAP.spawn, { x: MAP.w - 20, y: MAP.h - 20 })).toBe(false)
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

  it('за забором у входа стоять можно, а дойти нельзя (Дима 09.12)', () => {
    // Клетка 48-го ряда у левого края: проходима, но отрезана забором от ворот.
    // Участок 08.12 лежит в общем поле карты v2 со сдвигом: от ворот.
    const origin = { x: MAP.exits[0].x, y: MAP.spawn.y - 620 }
    const behind = { x: origin.x + 2 * MAP.cell + 8, y: origin.y + 50 * MAP.cell + 8 }
    expect(walkable(behind.x, behind.y)).toBe(true)
    expect(reachable(behind.x, behind.y)).toBe(false)
    expect(reachable(MAP.spawn.x, MAP.spawn.y)).toBe(true)
  })

  it('случайные места проходимы, не у входа и не друг на друге', () => {
    const random = seeded(7)
    const taken: Array<{ x: number; y: number }> = []
    for (let i = 0; i < 30; i++) {
      const spot = randomSpot(random, taken, 72)
      expect(spot).not.toBeNull()
      expect(walkable(spot!.x, spot!.y)).toBe(true)
      expect(reachable(spot!.x, spot!.y)).toBe(true)
      expect(Math.hypot(spot!.x - MAP.spawn.x, spot!.y - MAP.spawn.y)).toBeGreaterThanOrEqual(160)
      expect(taken.every(p => Math.hypot(p.x - spot!.x, p.y - spot!.y) >= 72)).toBe(true)
      taken.push(spot!)
    }
  })
})

describe('правила пригорода', () => {
  const from = { x: MAP.spawn.x, y: MAP.spawn.y }

  it('маршрут: начало там, где стоишь, только по проходимому, не слишком длинный', () => {
    expect(pathRefusal([from, { x: from.x + 40, y: from.y }], from)).toBeNull()
    expect(pathRefusal([{ x: from.x + 300, y: from.y }, { x: from.x + 340, y: from.y }], from)).toMatch('не там')
    expect(pathRefusal([from, { x: MAP.w - 20, y: MAP.h - 20 }], from)).toMatch('не пройти')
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
