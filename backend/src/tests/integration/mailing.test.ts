/**
 * Рассылка (Дима 27.12): письмо только согласившимся и по одному разу, отписка
 * по ссылке без входа, открытие ссылки само никого не отписывает.
 */
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import type { FastifyInstance } from 'fastify'

const box: Array<{ to: string; html?: string; headers?: Record<string, string> }> = []
let broken = false
vi.mock('../../shared/mail/mailer', () => ({
  mailConfigured: () => true,
  sendMail: async (message: { to: string }) => {
    if (broken) return { ok: false, error: 'предел' }
    box.push(message)
    return { ok: true }
  },
}))

import { buildApp } from '../../app'
import { mapLetter } from '../../modules/mailing/map-letter'
import { sendCampaign, unsubscribeUrl } from '../../modules/mailing/mailing.service'
import { getRedis } from '../../shared/db/redis'
import { cleanDatabase, testPrisma, uid } from './helpers'

const CAMPAIGN = 'проверка'
const send = (limit = 10) => sendCampaign(CAMPAIGN, mapLetter, { limit, dry: false, pauseMs: 0 })
async function user(consent: boolean, status: 'ACTIVE' | 'BANNED' = 'ACTIVE') {
  const login = uid('ml')
  return testPrisma.user.create({ data: { login, email: `${login}@test.local`, passwordHash: 'x', status, marketingConsentAt: consent ? new Date() : null } })
}
const pathOf = (id: string) => { const u = new URL(unsubscribeUrl(id)); return u.pathname + u.search }

describe('рассылка', () => {
  let app: FastifyInstance
  beforeAll(async () => { app = await buildApp() })
  beforeEach(async () => { await cleanDatabase(); await getRedis().del(`mailing:${CAMPAIGN}:sent`); box.length = 0; broken = false })
  afterAll(async () => { await getRedis().del(`mailing:${CAMPAIGN}:sent`); await app.close(); await testPrisma.$disconnect() })

  it('пишем только тем, кто согласился и не заблокирован, каждому один раз', async () => {
    const yes = await user(true), second = await user(true)
    await user(false)
    await user(true, 'BANNED')
    expect(await sendCampaign(CAMPAIGN, mapLetter, { limit: 0, dry: true })).toMatchObject({ recipients: 2, sent: 0, left: 2 })
    expect(box).toHaveLength(0)
    expect(await send(1)).toMatchObject({ sent: 1, left: 1 })
    expect(await send()).toMatchObject({ already: 1, sent: 1, left: 0 })
    expect(await send()).toMatchObject({ already: 2, sent: 0 })
    expect(box.map(m => m.to).sort()).toEqual([yes.email, second.email].sort())
    const mine = box.find(m => m.to === yes.email)!
    expect(mine.html).toContain(unsubscribeUrl(yes.id).replace(/&/g, '&amp;'))
    expect(mine.headers?.['List-Unsubscribe']).toBe(`<${unsubscribeUrl(yes.id)}>`)
    expect(mine.html).not.toContain(yes.email)
    // Дима 27.12: Пригород, свалка, билетик и бонус за слово. Текстовая версия говорит то же самое.
    for (const part of ['50 игровых долларов', '«Бонус»', 'Пригород', 'Свалка', 'Билетик дня']) expect(mine.html).toContain(part)
    const letter = mapLetter({ who: '<b>Ник', site: 'https://x.test', unsubscribe: 'https://x.test/u?a=1&b=2' })
    expect(letter.html).toContain('&lt;b&gt;Ник')
    expect(letter.text).toContain('«Бонус»')
    expect(letter.html + letter.text).not.toMatch(/undefined|NaN|Infinity/)
  })

  it('почта отказала — письмо остаётся в очереди, после трёх отказов подряд стоп', async () => {
    for (let i = 0; i < 5; i++) await user(true)
    broken = true
    const report = await send()
    expect(report.errors).toHaveLength(3)
    expect(report.left).toBe(5)
    broken = false
    expect(await send()).toMatchObject({ sent: 5, left: 0 })
  })

  it('отписка: открыть ссылку мало, кнопка снимает согласие и пишет в журнал', async () => {
    const u = await user(true)
    const consent = async () => (await testPrisma.user.findUniqueOrThrow({ where: { id: u.id } })).marketingConsentAt
    const open = await app.inject({ method: 'GET', url: pathOf(u.id) })
    expect(open.statusCode).toBe(200)
    expect(open.headers['content-type']).toContain('text/html')
    expect(await consent()).not.toBeNull()
    const post = () => app.inject({ method: 'POST', url: pathOf(u.id), headers: { 'content-type': 'application/x-www-form-urlencoded' }, payload: 'List-Unsubscribe=One-Click' })
    expect((await post()).statusCode).toBe(200)
    expect((await post()).statusCode).toBe(200)
    expect(await consent()).toBeNull()
    expect(await testPrisma.consentLog.count({ where: { userId: u.id, kind: 'MARKETING_OFF' } })).toBe(1)
    expect(await send()).toMatchObject({ recipients: 0, sent: 0 })
  })

  it('чужая или битая ссылка никого не отписывает', async () => {
    const u = await user(true), other = await user(true)
    const key = new URL(unsubscribeUrl(other.id)).searchParams.get('k')
    for (const query of [`u=${u.id}&k=${key}`, `u=${u.id}`, '']) {
      expect((await app.inject({ method: 'POST', url: `/api/mail/unsubscribe?${query}`, headers: { 'content-type': 'application/x-www-form-urlencoded' }, payload: '' })).statusCode).toBe(400)
    }
    expect(await testPrisma.user.count({ where: { marketingConsentAt: { not: null } } })).toBe(2)
  })
})
