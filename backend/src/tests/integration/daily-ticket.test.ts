/**
 * Билетик дня (Caesar №215, 03.12): 1 в сутки без подписки, 2 с подпиской,
 * приз начисляется сразу, повтор запроса не даёт второго приза, сверх нормы — отказ.
 */
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import { randomUUID } from 'crypto'
import { BalanceConfig } from '../../config/balance.config'
import { DailyTicketService, ticketAnnouncement, drawPrize, moscowDay } from '../../modules/tickets/daily-ticket.service'
import { ChatService } from '../../modules/chat/chat.service'
import { cleanDatabase, testPrisma, uid } from './helpers'

async function player(premiumDays = 0) {
  const login = uid('ticket')
  const user = await testPrisma.user.create({ data: { login, email: `${login}@test.local`, passwordHash: 'x' } })
  return testPrisma.character.create({
    data: {
      userId: user.id, nickname: login, archetype: 'WORKER', hpCurrent: 80, hpMax: 80, money: 1000, dollars: 0,
      isPremium: premiumDays > 0, premiumExpiresAt: premiumDays > 0 ? new Date(Date.now() + premiumDays * 86_400_000) : null,
    },
  })
}

describe('билетик дня', () => {
  beforeAll(async () => testPrisma.$connect())
  beforeEach(async () => cleanDatabase())
  afterAll(async () => testPrisma.$disconnect())

  it('доллары и подписка — строкой в общий чат от победителя, рубли — нет (Дима 03.12)', async () => {
    expect(ticketAnnouncement({ kind: 'USD', amount: 20 })).toBe('🎟 Выпало в билетике дня: 20 $!')
    expect(ticketAnnouncement({ kind: 'SUB_DAYS', amount: 1 })).toBe('🎟 Выпало в билетике дня: 1 день подписки!')
    expect(ticketAnnouncement({ kind: 'SUB_DAYS', amount: 3 })).toBe('🎟 Выпало в билетике дня: 3 дня подписки!')
    expect(ticketAnnouncement({ kind: 'RUB', amount: 3000 })).toBeNull()
    const c = await player()
    const line = await ChatService.announce(c.id, ticketAnnouncement({ kind: 'USD', amount: 5 })!)
    expect(line).toMatchObject({ body: '🎟 Выпало в билетике дня: 5 $!' })
    expect(await testPrisma.chatMessage.count({ where: { channel: 'GLOBAL', authorId: c.id } })).toBe(1)
  })

  it('без подписки один билетик в день: приз начисляется, второй — отказ, повтор ключа не даёт второго приза', async () => {
    // Выпавшая подписка сразу даёт второй билетик: тест плавал (≈6% прогонов). Здесь без неё.
    const pool = BalanceConfig.dailyTicket.prizes
    BalanceConfig.dailyTicket.prizes = pool.filter(prize => prize.kind !== 'SUB_DAYS')
    try {
    const c = await player()
    expect(await DailyTicketService.status(c.id)).toMatchObject({ perDay: 1, left: 1, premium: false, today: [] })
    const key = randomUUID()
    const first = await DailyTicketService.scratch(c.id, key)
    expect(first).toMatchObject({ left: 0, ticket: { slot: 1 } })
    const replay = await DailyTicketService.scratch(c.id, key)
    expect(replay.replayed).toBe(true)
    await expect(DailyTicketService.scratch(c.id, randomUUID())).rejects.toMatchObject({ statusCode: 409 })
    expect(await testPrisma.dailyTicket.count({ where: { characterId: c.id } })).toBe(1)

    // Приз дошёл ровно один раз, в нужную валюту.
    const after = await testPrisma.character.findUniqueOrThrow({ where: { id: c.id } })
    const { kind, amount } = first.ticket
    if (kind === 'RUB') expect(after.money).toBe(1000 + amount)
    if (kind === 'USD') expect(after.dollars).toBe(amount)
    if (kind === 'SUB_DAYS') expect(after.isPremium).toBe(true)
    } finally {
      BalanceConfig.dailyTicket.prizes = pool
    }
  })

  it('с подпиской два билетика; вчерашние не считаются', async () => {
    const c = await player(5)
    const yesterday = new Date(moscowDay().getTime() - 86_400_000)
    await testPrisma.dailyTicket.create({ data: { characterId: c.id, day: yesterday, slot: 1, prizeKind: 'RUB', amount: 200 } })
    expect(await DailyTicketService.status(c.id)).toMatchObject({ perDay: 2, left: 2, premium: true })
    await DailyTicketService.scratch(c.id, randomUUID())
    await DailyTicketService.scratch(c.id, randomUUID())
    await expect(DailyTicketService.scratch(c.id, randomUUID())).rejects.toMatchObject({ statusCode: 409 })
    const status = await DailyTicketService.status(c.id)
    expect(status.left).toBe(0)
    expect(status.today.map(row => row.slot)).toEqual([1, 2])
  })

  it('выбор по весам честный: граница веса даёт следующий приз, шансы в сумме 100%', async () => {
    const pool = BalanceConfig.dailyTicket.prizes
    expect(drawPrize(0)).toEqual(pool[0])
    expect(drawPrize(pool[0].weight - 0.01)).toEqual(pool[0])
    expect(drawPrize(pool[0].weight)).toEqual(pool[1])
    const c = await player()
    const { odds } = await DailyTicketService.status(c.id)
    expect(Math.round(odds.reduce((sum, row) => sum + row.chance, 0))).toBe(100)
  })

  it('дни подписки прибавляются к остатку', async () => {
    const c = await player(2)
    const before = (await testPrisma.character.findUniqueOrThrow({ where: { id: c.id } })).premiumExpiresAt!
    const original = BalanceConfig.dailyTicket.prizes
    ;(BalanceConfig.dailyTicket as { prizes: typeof original }).prizes = [{ kind: 'SUB_DAYS', amount: 3, weight: 1 }]
    try {
      await DailyTicketService.scratch(c.id, randomUUID())
    } finally {
      ;(BalanceConfig.dailyTicket as { prizes: typeof original }).prizes = original
    }
    const after = (await testPrisma.character.findUniqueOrThrow({ where: { id: c.id } })).premiumExpiresAt!
    expect(after.getTime() - before.getTime()).toBe(3 * 86_400_000)
  })
})
