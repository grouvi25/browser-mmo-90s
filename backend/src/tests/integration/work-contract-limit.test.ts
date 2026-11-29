/**
 * Договор подряда (Дима, №193, 28.11): «3 договора можно использовать максимум
 * на персонажа, если больше — программно запретить». За рабочие сутки
 * применяются до трёх, четвёртый остаётся у игрока, а смен прибавилось три.
 */
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import { randomUUID } from 'crypto'
import type { FastifyInstance } from 'fastify'
import { buildApp } from '../../app'
import { storeSession } from '../../shared/security/jwt'
import { extraShiftsNow, parseActiveEffects } from '../../modules/items/item-effects'
import { cleanDatabase, testPrisma, uid } from './helpers'

let app: FastifyInstance
beforeAll(async () => { await testPrisma.$connect(); app = await buildApp(); await app.ready() })
beforeEach(async () => cleanDatabase())
afterAll(async () => { await app.close(); await testPrisma.$disconnect() })

describe('договор подряда: до трёх в сутки', () => {
  it('три применяются и складываются, четвёртый остаётся в сумке', async () => {
    const login = uid('contract')
    const user = await testPrisma.user.create({ data: { login, email: `${login}@test.local`, passwordHash: 'x' } })
    const character = await testPrisma.character.create({ data: { userId: user.id, nickname: login.slice(0, 20), archetype: 'STREET', hpCurrent: 100, hpMax: 100 } })
    await testPrisma.characterStats.create({ data: { characterId: character.id } })
    const jti = randomUUID()
    await storeSession(jti, user.id)
    const headers = { authorization: `Bearer ${app.jwt.sign({ sub: user.id, jti })}` }
    const template = await testPrisma.itemTemplate.create({
      data: { code: uid('tb_item_d01'), name: 'Договор подряда', type: 'CONSUMABLE', sourceType: 'CRAFTED', useEffect: { extraShifts: 1 } },
    })
    const contracts = await Promise.all(Array.from({ length: 4 }, () => testPrisma.itemInstance.create({
      data: { templateId: template.id, ownerId: character.id, quality: 'COMMON', durabilityCurrent: 1, durabilityMax: 1, weight: 0.1, sourceType: 'CRAFTED' },
    })))
    const use = (id: string) => app.inject({ method: 'POST', url: '/api/inventory/use-item', headers, payload: { itemInstanceId: id } })

    for (const contract of contracts.slice(0, 3)) expect((await use(contract.id)).statusCode).toBe(200)
    const fourth = await use(contracts[3].id)
    expect(fourth.statusCode).toBe(409)
    expect(fourth.json().message).toMatch(/не больше 3 договоров/)
    expect((await testPrisma.itemInstance.findUniqueOrThrow({ where: { id: contracts[3].id } })).status).not.toBe('DELETED')
    const after = await testPrisma.character.findUniqueOrThrow({ where: { id: character.id } })
    expect(extraShiftsNow(parseActiveEffects(after.activeEffects), new Date())).toBe(3)
  })
})
