// =============================================================
// Рассылка игрокам и отказ от неё (Дима 27.12: «письмо для рассылки на почты»).
//
// Рекламные письма уходят только тем, кто сам отметил галочку при регистрации
// (users.marketing_consent_at): так обещано в политике и так требует закон
// о рекламе. В каждом письме ссылка «Отписаться», она работает без входа.
// =============================================================
import { createHmac, timingSafeEqual } from 'node:crypto'
import { env } from '../../config/env'
import { prisma } from '../../shared/db/prisma'
import { getRedis } from '../../shared/db/redis'
import { sendMail } from '../../shared/mail/mailer'
import { LEGAL_EDITIONS } from '../auth/consents'

/** Подпись ссылки: чужую отписку не подделать, а почты в адресе нет. */
export function unsubscribeKey(userId: string): string {
  return createHmac('sha256', env.JWT_SECRET).update(`mail-unsubscribe:${userId}`).digest('hex').slice(0, 32)
}

export function validUnsubscribe(userId: unknown, key: unknown): userId is string {
  if (typeof userId !== 'string' || typeof key !== 'string') return false
  const good = Buffer.from(unsubscribeKey(userId)), given = Buffer.from(key)
  return good.length === given.length && timingSafeEqual(good, given)
}

const site = () => env.APP_URL.replace(/\/+$/, '')
export const unsubscribeUrl = (userId: string) => `${site()}/api/mail/unsubscribe?u=${userId}&k=${unsubscribeKey(userId)}`

/** Снять согласие и записать отказ в журнал. Второй раз ничего не меняет. */
export async function unsubscribe(userId: string, ip?: string, userAgent?: string): Promise<void> {
  const off = await prisma.user.updateMany({ where: { id: userId, marketingConsentAt: { not: null } }, data: { marketingConsentAt: null } })
  if (!off.count) return
  await prisma.consentLog.create({ data: {
    userId, kind: 'MARKETING_OFF', document: 'rassylka', edition: LEGAL_EDITIONS.rassylka,
    statement: 'Отказ от рассылки по ссылке в письме', ip, userAgent: userAgent?.slice(0, 500),
  } })
}

type Letter = (input: { who: string; site: string; unsubscribe: string }) => { subject: string; text: string; html: string }
type Report = { recipients: number; already: number; sent: number; left: number; errors: string[] }

/** Кому можно писать: согласие есть, аккаунт не заблокирован. */
export async function recipients() {
  return prisma.user.findMany({
    where: { marketingConsentAt: { not: null }, status: { in: ['ACTIVE', 'MUTED'] }, email: { contains: '@' } },
    select: { id: true, email: true, login: true, character: { select: { nickname: true } } },
    orderBy: { registeredAt: 'asc' },
  })
}

const sentKey = (campaign: string) => `mailing:${campaign}:sent`

/**
 * Разослать письмо. Кому уже ушло, помним: повторный запуск продолжает с того
 * же места и дважды никому не пишет. limit — сколько писем за запуск (у почты
 * есть суточный предел). Три отказа подряд — останавливаемся.
 * Запасную почту рассылка не трогает: она для кодов входа и сброса пароля.
 */
export async function sendCampaign(campaign: string, letter: Letter, options: { limit: number; dry: boolean; pauseMs?: number }): Promise<Report> {
  const redis = getRedis()
  const all = await recipients()
  const done = new Set(await redis.smembers(sentKey(campaign)))
  const waiting = all.filter(u => !done.has(u.id))
  const report: Report = { recipients: all.length, already: all.length - waiting.length, sent: 0, left: waiting.length, errors: [] }
  if (options.dry) return report
  let failed = 0
  for (const user of waiting.slice(0, options.limit)) {
    // Метку ставим до отправки: оборвётся посередине — лучше одно письмо не дойдёт, чем придёт дважды.
    if (!await redis.sadd(sentKey(campaign), user.id)) continue
    // Мог отписаться, пока идёт рассылка.
    const still = await prisma.user.count({ where: { id: user.id, marketingConsentAt: { not: null } } })
    if (!still) continue
    const url = unsubscribeUrl(user.id)
    const result = await sendMail({
      to: user.email,
      ...letter({ who: user.character?.nickname ?? user.login, site: site(), unsubscribe: url }),
      headers: { 'List-Unsubscribe': `<${url}>`, 'List-Unsubscribe-Post': 'List-Unsubscribe=One-Click' },
    }, { reserve: false })
    if (result.ok) {
      report.sent += 1
      failed = 0
    } else {
      await redis.srem(sentKey(campaign), user.id)
      report.errors.push(result.error ?? 'неизвестная ошибка')
      failed += 1
      if (failed >= 3) break
    }
    await new Promise(resolve => setTimeout(resolve, options.pauseMs ?? 700))
  }
  report.left = waiting.length - report.sent
  return report
}
