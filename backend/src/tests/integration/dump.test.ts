/**
 * Свалка (Caesar №215, 03.12): раскопка даёт сырьё из своей кучи, пауза и
 * суточная норма держатся, Мусорщику больше раскопок и опыт, изредка —
 * сломанная вещь с остатком прочности.
 */
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import { randomUUID } from 'crypto'
import { BalanceConfig } from '../../config/balance.config'
import { DumpService, pickLoot } from '../../modules/dump/dump.service'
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
})
