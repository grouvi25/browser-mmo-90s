/**
 * Дима 30.11: дома на игрока не нападают; охранная грамота из госмагазина —
 * 3 часа без нападений, напал сам — сгорает. №208 (Mayday): вещь, выставленная
 * на рынок, не применяется и не надевается, пока её не снимут с продажи.
 */
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import { randomUUID } from 'crypto'
import type { FastifyInstance } from 'fastify'
import { buildApp } from '../../app'
import { storeSession } from '../../shared/security/jwt'
import { cleanDatabase, testPrisma, uid } from './helpers'
import { AmbushService } from '../../modules/battles/ambush.service'
import { ChatRedis } from '../../shared/db/redis'
import { AMBUSH_SHIELD_CODE, seedAmbushShield } from '../../../prisma/ambush-shield'

let app: FastifyInstance
beforeAll(async () => { await testPrisma.$connect(); app = await buildApp(); await app.ready() })
beforeEach(async () => { await cleanDatabase(); await seedAmbushShield(testPrisma) })
afterAll(async () => { await app.close(); await testPrisma.$disconnect() })

async function player(location = '/market') {
  const id = uid('sh')
  const user = await testPrisma.user.create({ data: { login: id, email: id + '@test.local', passwordHash: 'test' } })
  const character = await testPrisma.character.create({
    data: { userId: user.id, nickname: id.slice(0, 20), archetype: 'WORKER', hpCurrent: 100, hpMax: 100, battleLevel: 5, money: 10_000,
      location, lastLocation: location, pocketBinoculars: 1, stats: { create: { agi: 10 } } },
  })
  await ChatRedis.presenceTouch(character.id)
  const jti = randomUUID()
  await storeSession(jti, user.id)
  return { user, character, headers: { authorization: `Bearer ${app.jwt.sign({ sub: user.id, jti })}` } }
}
const shieldItem = async (ownerId: string, status: 'NORMAL' | 'ON_MARKET' = 'NORMAL') => {
  const template = await testPrisma.itemTemplate.findUniqueOrThrow({ where: { code: AMBUSH_SHIELD_CODE } })
  return testPrisma.itemInstance.create({ data: { templateId: template.id, ownerId, quality: 'COMMON', durabilityCurrent: 1, durabilityMax: 1, weight: 0.05, sourceType: 'GOVERNMENT', status } })
}
const use = (headers: Record<string, string>, itemInstanceId: string) => app.inject({ method: 'POST', url: '/api/inventory/use-item', headers, payload: { itemInstanceId } })

describe('Нападения: дом и охранная грамота', () => {
  it('у себя дома на игрока не нападают, бинокль цел', async () => {
    const hunter = await player('/housing/home'), victim = await player('/housing/home')
    await expect(AmbushService.ambush(hunter.user.id, victim.character.id, new Date(), 0)).rejects.toThrow('дома не нападают')
    expect((await testPrisma.character.findUniqueOrThrow({ where: { id: hunter.character.id } })).pocketBinoculars).toBe(1)
  })

  it('грамота: 3 часа нападать нельзя; госмагазин её продаёт', async () => {
    const hunter = await player(), victim = await player()
    const template = await testPrisma.itemTemplate.findUniqueOrThrow({ where: { code: AMBUSH_SHIELD_CODE } })
    expect(template.priceBase).toBe(300)
    expect(await testPrisma.governmentShopItem.count({ where: { templateId: template.id } })).toBe(1)
    const used = await use(victim.headers, (await shieldItem(victim.character.id)).id)
    expect(used.statusCode).toBe(200)
    expect(used.json().effectText).toContain('нельзя напасть')
    await expect(AmbushService.ambush(hunter.user.id, victim.character.id, new Date(), 0)).rejects.toThrow('охранная грамота')
    // Через 3 часа защита кончилась.
    await expect(AmbushService.ambush(hunter.user.id, victim.character.id, new Date(Date.now() + 181 * 60_000), 0)).rejects.not.toThrow('охранная грамота')
  })

  it('напал сам — своя грамота сгорает', async () => {
    const hunter = await player(), victim = await player()
    await use(hunter.headers, (await shieldItem(hunter.character.id)).id)
    await AmbushService.ambush(hunter.user.id, victim.character.id, new Date(), 0)
    const effects = (await testPrisma.character.findUniqueOrThrow({ where: { id: hunter.character.id } })).activeEffects as Array<{ ambushShield?: boolean }>
    expect(effects.some(effect => effect.ambushShield)).toBe(false)
  })

  it('№208: вещь на рынке не применяется и не надевается', async () => {
    const seller = await player()
    const listed = await shieldItem(seller.character.id, 'ON_MARKET')
    const res = await use(seller.headers, listed.id)
    expect(res.statusCode).toBe(409)
    expect(res.json().message).toContain('снимите её с продажи')
    expect((await testPrisma.itemInstance.findUniqueOrThrow({ where: { id: listed.id } })).status).toBe('ON_MARKET')
    const ring = await testPrisma.itemTemplate.create({ data: { code: uid('ring'), name: 'Кольцо', type: 'ACCESSORY', armorSlot: 'RING', isEquippable: true, weight: 0.1, durabilityMax: 100, priceBase: 500 } })
    const onSale = await testPrisma.itemInstance.create({ data: { templateId: ring.id, ownerId: seller.character.id, quality: 'COMMON', durabilityCurrent: 100, durabilityMax: 100, weight: 0.1, sourceType: 'GOVERNMENT', status: 'ON_MARKET' } })
    const equip = await app.inject({ method: 'POST', url: '/api/inventory/equip', headers: seller.headers, payload: { itemInstanceId: onSale.id } })
    expect(equip.statusCode).toBe(409)
  })
})
