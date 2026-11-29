/**
 * Чёрный список чата (Дима 30.11: «надо в ЧС добавлять, чтобы в ЛС не могли
 * писать»). Кого игрок добавил, тот не пишет ему в личку; модератора ЧС не держит.
 */
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import { randomUUID } from 'crypto'
import type { FastifyInstance } from 'fastify'
import { buildApp } from '../../app'
import { storeSession } from '../../shared/security/jwt'
import { getRedis } from '../../shared/db/redis'
import { FLOOD } from '../../modules/chat/chat.formulas'
import { cleanDatabase, testPrisma, uid } from './helpers'

let app: FastifyInstance
beforeAll(async () => { await testPrisma.$connect(); app = await buildApp(); await app.ready() })
beforeEach(async () => { await cleanDatabase(); await getRedis().flushdb() })
afterAll(async () => { await app.close(); await testPrisma.$disconnect() })

async function player(isModerator = false) {
  const login = uid('cb')
  const user = await testPrisma.user.create({ data: { login, email: `${login}@test.local`, passwordHash: 'x' } })
  const character = await testPrisma.character.create({ data: { userId: user.id, nickname: login.slice(0, 20), archetype: 'STREET', hpCurrent: 100, hpMax: 100, isModerator } })
  const jti = randomUUID()
  await storeSession(jti, user.id)
  return { character, headers: { authorization: `Bearer ${app.jwt.sign({ sub: user.id, jti })}` } }
}

describe('чёрный список чата', () => {
  it('добавленный не пишет в личку, остальным пишет; после снятия снова пишет', async () => {
    const a = await player(), b = await player(), c = await player()
    const pm = (from: typeof a, to: typeof a, body: string) => app.inject({ method: 'POST', url: '/api/chat/private', headers: from.headers, payload: { body, to: to.character.nickname } })

    const added = await app.inject({ method: 'POST', url: '/api/chat/blocks', headers: a.headers, payload: { nickname: b.character.nickname.toUpperCase() } })
    expect(added.statusCode).toBe(200)
    expect(added.json().items).toEqual([expect.objectContaining({ characterId: b.character.id, nickname: b.character.nickname })])

    const refused = await pm(b, a, 'привет')
    expect(refused.statusCode).toBe(403)
    expect(refused.json().message).toContain('не принимает от вас личные сообщения')
    expect(await testPrisma.chatMessage.count({ where: { authorId: b.character.id } })).toBe(0)

    expect((await pm(b, c, 'а тебе можно')).statusCode).toBe(201)
    // Сам владелец ЧС писать добавленному может.
    expect((await pm(a, b, 'я тебя добавил')).statusCode).toBe(201)

    const removed = await app.inject({ method: 'DELETE', url: `/api/chat/blocks/${b.character.id}`, headers: a.headers })
    expect(removed.json().items).toEqual([])
    await new Promise(resolve => setTimeout(resolve, FLOOD.minGapMs + 100)) // темп чата: не чаще раза в паузу
    expect((await pm(b, a, 'теперь можно')).statusCode).toBe(201)
  })

  it('модератора ЧС не останавливает, себя добавить нельзя', async () => {
    const a = await player(), mod = await player(true)
    await app.inject({ method: 'POST', url: '/api/chat/blocks', headers: a.headers, payload: { nickname: mod.character.nickname } })
    const res = await app.inject({ method: 'POST', url: '/api/chat/private', headers: mod.headers, payload: { body: 'поддержка на связи', to: a.character.nickname } })
    expect(res.statusCode).toBe(201)
    expect((await app.inject({ method: 'POST', url: '/api/chat/blocks', headers: a.headers, payload: { nickname: a.character.nickname } })).statusCode).toBe(422)
    expect((await app.inject({ method: 'GET', url: '/api/chat/blocks', headers: a.headers })).json().items).toHaveLength(1)
  })
})
