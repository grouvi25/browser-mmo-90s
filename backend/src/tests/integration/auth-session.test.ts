/**
 * Вход не должен слетать на ровном месте (01.12: «разлогинивает часто»).
 * - токен и сессия живут 30 дней;
 * - 401 (клиент стирает вход) — только за плохой токен или отозванную сессию;
 * - сбой Redis или базы при проверке — 503: игрок остаётся в игре.
 */
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import type { FastifyInstance } from 'fastify'
import { buildApp } from '../../app'
import { getRedis, SessionRedis } from '../../shared/db/redis'
import { AuthService } from '../../modules/auth/auth.service'
import { cleanDatabase, testPrisma, uid } from './helpers'

const DAY = 24 * 60 * 60

describe('сессия игрока', () => {
  let app: FastifyInstance

  beforeAll(async () => {
    await testPrisma.$connect()
    app = await buildApp()
    await app.ready()
  })

  beforeEach(async () => {
    await cleanDatabase()
    vi.restoreAllMocks()
  })

  afterAll(async () => {
    vi.restoreAllMocks()
    await app.close()
    await testPrisma.$disconnect()
  })

  async function signIn() {
    const login = uid('sess')
    await AuthService.register({ acceptPolicy: true, acceptPd: true, login, email: `${login}@test.com`, password: 'password123' })
    const res = await app.inject({ method: 'POST', url: '/api/auth/login', payload: { login, password: 'password123' } })
    expect(res.statusCode).toBe(200)
    return res.json<{ token: string }>().token
  }

  const me = (token: string) => app.inject({ method: 'GET', url: '/api/characters/me', headers: { authorization: `Bearer ${token}` } })

  it('токен и сессия живут 30 дней', async () => {
    const token = await signIn()
    const payload = app.jwt.decode<{ iat: number; exp: number; jti: string }>(token)!
    expect(payload.exp - payload.iat).toBe(30 * DAY)
    const ttl = await getRedis().ttl(`session:${payload.jti}`)
    expect(ttl).toBeGreaterThan(29 * DAY)
  })

  it('плохой токен — 401, живой — пускает', async () => {
    const token = await signIn()
    // Персонажа нет — 404 CHAR_001, но это уже после проверки входа.
    expect((await me(token)).statusCode).not.toBe(401)
    expect((await me(token + 'x')).statusCode).toBe(401)
  })

  it('сбой Redis при проверке входа — 503, а не 401: игрока не выкидывает', async () => {
    const token = await signIn()
    vi.spyOn(SessionRedis, 'get').mockRejectedValueOnce(new Error('redis down'))
    const res = await me(token)
    expect(res.statusCode).toBe(503)
    // Связь вернулась — тот же вход работает дальше.
    expect((await me(token)).statusCode).not.toBe(401)
  })

  it('отозванная сессия — 401, как и раньше', async () => {
    const token = await signIn()
    const { jti } = app.jwt.decode<{ jti: string }>(token)!
    await SessionRedis.revoke(jti)
    expect((await me(token)).statusCode).toBe(401)
  })
})
