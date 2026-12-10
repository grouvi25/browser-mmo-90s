/**
 * Задача 159 (обещано Amadeus в №228): в пригороде переодеваются на месте.
 * Игрок остаётся на карте, здоровье от смены вещей не растёт, в бою нельзя.
 */
import { randomUUID } from 'crypto'
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import type { FastifyInstance } from 'fastify'
import { buildApp } from '../../app'
import { OutskirtsService } from '../../modules/outskirts/outskirts.service'
import { ChatRedis, getRedis } from '../../shared/db/redis'
import { storeSession } from '../../shared/security/jwt'
import { cleanDatabase, testPrisma, uid } from './helpers'

let app: FastifyInstance
beforeAll(async () => { app = await buildApp(); await app.ready() })
afterAll(async () => { await app.close(); await testPrisma.$disconnect() })
beforeEach(async () => { await cleanDatabase(); await getRedis().flushdb() })

async function walker() {
  const login = uid('osg')
  const user = await testPrisma.user.create({ data: { login, email: `${login}@test.local`, passwordHash: 'x' } })
  const character = await testPrisma.character.create({
    data: { userId: user.id, nickname: login.slice(0, 20), archetype: 'WORKER', hpCurrent: 40, hpMax: 100, battleLevel: 5, stats: { create: { str: 5, end: 5 } } },
  })
  await ChatRedis.presenceTouch(character.id)
  const jti = randomUUID(); await storeSession(jti, user.id)
  return { user, character, headers: { authorization: `Bearer ${app.jwt.sign({ sub: user.id, jti })}` } }
}

describe('пригород: переодеться на месте', () => {
  it('надеть и снять можно на карте, в бою нельзя', async () => {
    const p = await walker()
    const template = await testPrisma.itemTemplate.create({ data: { code: uid('vest'), name: 'Жилет', type: 'ARMOR', armorSlot: 'CHEST', weight: 1, durabilityMax: 100, priceBase: 100, isEquippable: true } })
    const vest = await testPrisma.itemInstance.create({ data: { templateId: template.id, ownerId: p.character.id, durabilityCurrent: 100, durabilityMax: 100, weight: 1, sourceType: 'GOVERNMENT' } })
    const send = async (action: 'equip' | 'unequip') => (await app.inject({ method: 'POST', url: `/api/inventory/${action}`, headers: p.headers, payload: { itemInstanceId: vest.id } })).statusCode
    const worn = async () => (await testPrisma.itemInstance.findUniqueOrThrow({ where: { id: vest.id } })).isEquipped

    await OutskirtsService.join(p.user.id)
    expect(await send('equip')).toBe(200)
    expect(await worn()).toBe(true)
    expect(await send('unequip')).toBe(200)
    expect(await send('equip')).toBe(200)
    expect(await getRedis().hexists('outskirts:players', p.character.id)).toBe(1)
    expect((await testPrisma.character.findUniqueOrThrow({ where: { id: p.character.id } })).hpCurrent).toBe(40)

    await testPrisma.character.update({ where: { id: p.character.id }, data: { status: 'IN_BATTLE' } })
    expect(await send('unequip')).toBe(409)
    expect(await worn()).toBe(true)
  })
})
