/**
 * Свалка (Caesar №215, 03.12): раскопка даёт сырьё из своей кучи, пауза и
 * суточная норма держатся, Мусорщику больше раскопок и опыт, изредка —
 * сломанная вещь с остатком прочности.
 */
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import { randomUUID } from 'crypto'
import { BalanceConfig } from '../../config/balance.config'
import { DumpService, nextStreakReward, pickLoot, streakReward } from '../../modules/dump/dump.service'
import { moscowDay } from '../../modules/tickets/daily-ticket.service'
import { cleanDatabase, testPrisma, uid } from './helpers'

const c = BalanceConfig.dump

async function player(professions: string[] = []) {
  const login = uid('dump')
  const user = await testPrisma.user.create({ data: { login, email: `${login}@test.local`, passwordHash: 'x' } })
  const character = await testPrisma.character.create({
    data: { userId: user.id, nickname: login, archetype: 'WORKER', hpCurrent: 80, hpMax: 80, money: 1000 },
  })
  for (const professionCode of professions) await testPrisma.characterProfession.create({ data: { characterId: character.id, professionCode } })
  return character
}

async function resources() {
  const codes = [...new Set(Object.values(c.heaps).flatMap(heap => heap.loot.map(row => row.code)))]
  for (const code of codes) {
    await testPrisma.resourceTemplate.upsert({ where: { code }, update: {}, create: { code, name: `Сырьё ${code}`, category: 'PRIMARY', tier: 1, basePrice: 10, weight: 0.1 } })
  }
}

/** Сдвинуть прошлые раскопки назад, чтобы пауза прошла. */
const rewind = (characterId: string) =>
  testPrisma.dumpDig.updateMany({ where: { characterId }, data: { createdAt: new Date(Date.now() - (c.cooldownSec + 5) * 1000) } })

describe('свалка', () => {
  beforeAll(async () => testPrisma.$connect())
  beforeEach(async () => { await cleanDatabase(); await resources() })
  afterAll(async () => testPrisma.$disconnect())

  it('раскопка даёт сырьё из своей кучи; повтор ключа без второй находки; пауза держится', async () => {
    const original = c.brokenChance
    c.brokenChance = 0
    try {
      const p = await player()
      const key = randomUUID()
      const first = await DumpService.dig(p.id, 'metal', key)
      expect(first.found.kind).toBe('RESOURCE')
      expect(c.heaps.metal.loot.map(row => row.code)).toContain(first.found.code)
      const replay = await DumpService.dig(p.id, 'metal', key)
      expect(replay.replayed).toBe(true)
      const stacks = await testPrisma.resourceStack.findMany({ where: { characterId: p.id } })
      expect(stacks.reduce((sum, row) => sum + row.amount, 0)).toBe(first.found.amount)
      await expect(DumpService.dig(p.id, 'metal', randomUUID())).rejects.toMatchObject({ statusCode: 409 })
      await expect(DumpService.dig(p.id, 'nope', randomUUID())).rejects.toMatchObject({ statusCode: 422 })
      expect(await DumpService.status(p.id)).toMatchObject({ left: c.digsPerDay - 1, scavenger: null })
    } finally {
      c.brokenChance = original
    }
  })

  it('суточная норма: без профессии digsPerDay, Мусорщику больше и опыт за раскопку', async () => {
    const plain = await player()
    const day = moscowDay()
    await testPrisma.dumpDig.createMany({ data: Array.from({ length: c.digsPerDay }, () => ({ characterId: plain.id, day, heap: 'bag', kind: 'RESOURCE', code: 'res_fabric', amount: 1 })) })
    await rewind(plain.id)
    await expect(DumpService.dig(plain.id, 'bag', randomUUID())).rejects.toMatchObject({ statusCode: 409 })

    const scavenger = await player(['scavenger'])
    await testPrisma.dumpDig.createMany({ data: Array.from({ length: c.digsPerDay }, () => ({ characterId: scavenger.id, day, heap: 'bag', kind: 'RESOURCE', code: 'res_fabric', amount: 1 })) })
    await rewind(scavenger.id)
    const dug = await DumpService.dig(scavenger.id, 'bag', randomUUID())
    expect(dug.left).toBe(c.digsBonusScavenger - 1)
    expect(dug.profession).toMatchObject({ exp: c.professionExpPerDig, level: 0 })
    expect((await DumpService.status(scavenger.id)).perDay).toBe(c.digsPerDay + c.digsBonusScavenger)
  })

  it('сломанная вещь: из Госмагазина, не дороже порога, прочность на исходе', async () => {
    const p = await player()
    const cheap = await testPrisma.itemTemplate.create({ data: { code: uid('knife'), name: 'Ножик', type: 'WEAPON', priceBase: 300, durabilityMax: 100 } })
    const dear = await testPrisma.itemTemplate.create({ data: { code: uid('sword'), name: 'Дорогой меч', type: 'WEAPON', priceBase: c.brokenMaxPrice + 1, durabilityMax: 100 } })
    await testPrisma.governmentShopItem.createMany({ data: [{ templateId: cheap.id }, { templateId: dear.id }] })
    const original = c.brokenChance
    c.brokenChance = 1
    try {
      const dug = await DumpService.dig(p.id, 'junk', randomUUID())
      expect(dug.found).toMatchObject({ kind: 'ITEM', name: 'Ножик', amount: 1 })
      const item = await testPrisma.itemInstance.findUniqueOrThrow({ where: { id: dug.found.itemId! } })
      expect(item.ownerId).toBe(p.id)
      expect(item.durabilityCurrent).toBeGreaterThanOrEqual(10)
      expect(item.durabilityCurrent).toBeLessThanOrEqual(30)
      expect(await testPrisma.itemLog.count({ where: { itemId: item.id, actionCode: 'FOUND_IN_DUMP' } })).toBe(1)
    } finally {
      c.brokenChance = original
    }
  })

  it('выбор по весам и шансы на экране', async () => {
    const loot = c.heaps.metal.loot
    expect(pickLoot(loot, 0)).toEqual(loot[0])
    expect(pickLoot(loot, loot[0].weight)).toEqual(loot[1])
    const p = await player()
    const status = await DumpService.status(p.id)
    expect(status.heaps.map(heap => heap.key)).toEqual(['bag', 'junk', 'build', 'metal'])
    for (const heap of status.heaps) {
      const sum = heap.loot.reduce((total, row) => total + row.chance, 0) + status.brokenChance
      expect(Math.round(sum)).toBe(100)
    }
  })

  it('серия (Дима 05.12): 7, 14, 30 дней со всей нормой дают премию, потом по кругу', () => {
    expect([1, 6, 7, 8, 14, 30, 31, 37, 44, 60].map(streakReward)).toEqual([0, 0, 3000, 0, 5000, 7000, 0, 3000, 5000, 7000])
    expect(nextStreakReward(1)).toEqual({ day: 7, rub: 3000, left: 7 })
    expect(nextStreakReward(7)).toEqual({ day: 7, rub: 3000, left: 1 })
    expect(nextStreakReward(8)).toEqual({ day: 14, rub: 5000, left: 7 })
    expect(nextStreakReward(31)).toEqual({ day: 37, rub: 3000, left: 7 })
  })

  it('день со всей нормой идёт в серию, на седьмом подряд премия рублями', async () => {
    const saved = { brokenChance: c.brokenChance, cooldownSec: c.cooldownSec }
    c.brokenChance = 0
    c.cooldownSec = 0
    try {
      const p = await player()
      const yesterday = new Date(moscowDay().getTime() - 86_400_000)
      await testPrisma.dumpFullDay.create({ data: { characterId: p.id, day: yesterday, streak: 6 } })
      expect((await DumpService.status(p.id)).streak).toMatchObject({ days: 6, todayFull: false, next: { day: 7, rub: 3000, left: 1 } })

      let last
      for (let i = 0; i < c.digsPerDay; i++) {
        last = await DumpService.dig(p.id, 'metal', randomUUID())
        if (i < c.digsPerDay - 1) expect(last.streak).toBeNull()
      }
      expect(last!.streak).toEqual({ days: 7, reward: 3000 })
      expect((await testPrisma.character.findUniqueOrThrow({ where: { id: p.id } })).money).toBe(1000 + 3000)
      expect(await testPrisma.currencyLog.count({ where: { characterId: p.id, reasonCode: 'DUMP_STREAK', amount: 3000 } })).toBe(1)
      expect((await DumpService.status(p.id)).streak).toMatchObject({ days: 7, todayFull: true, next: { day: 14, rub: 5000, left: 7 } })
    } finally {
      Object.assign(c, saved)
    }
  })

  it('норма выросла после полного дня (стал Мусорщиком, №234): последняя раскопка без ошибки и без второй записи дня', async () => {
    const saved = { brokenChance: c.brokenChance, cooldownSec: c.cooldownSec }
    c.brokenChance = 0
    c.cooldownSec = 0
    try {
      const p = await player()
      for (let i = 0; i < c.digsPerDay; i++) await DumpService.dig(p.id, 'metal', randomUUID())
      expect((await DumpService.status(p.id)).streak.todayFull).toBe(true)
      await testPrisma.characterProfession.create({ data: { characterId: p.id, professionCode: 'scavenger' } })
      let last
      for (let i = 0; i < c.digsBonusScavenger; i++) last = await DumpService.dig(p.id, 'metal', randomUUID())
      expect(last!.left).toBe(0)
      expect(last!.streak).toBeNull()
      expect(await testPrisma.dumpFullDay.count({ where: { characterId: p.id } })).toBe(1)
    } finally {
      Object.assign(c, saved)
    }
  })

  it('пропуск дня обнуляет серию', async () => {
    const p = await player()
    await testPrisma.dumpFullDay.create({ data: { characterId: p.id, day: new Date(moscowDay().getTime() - 2 * 86_400_000), streak: 13 } })
    expect((await DumpService.status(p.id)).streak).toMatchObject({ days: 0, next: { day: 7, left: 7 } })
  })
})
