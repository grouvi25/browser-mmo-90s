// =============================================================
// Билетик дня (Caesar №215, 03.12): «игроки должны вознаграждаться за
// регулярное посещение — моментальный самостирающийся билетик, 1 без
// подписки, 2 с подпиской; призы с честным рандомом».
//
// День — московский. Приз выбирается по весам из BalanceConfig.dailyTicket
// криптографическим генератором, шансы видны игроку на экране. Строка
// билетика пишется в одной транзакции с начислением: уникальность
// (персонаж, день, номер) не даёт стереть один билетик дважды.
// =============================================================
import { randomInt } from 'node:crypto'
import type { Prisma } from '@prisma/client'
import { BalanceConfig } from '../../config/balance.config'
import { prisma } from '../../shared/db/prisma'
import { withIdempotency } from '../../shared/db/idempotency'
import { AppError } from '../../shared/errors/app-error'
import { ErrorCode } from '../../shared/errors/error-codes'
import { EconomyService } from '../economy/economy.service'
import { DollarsService } from '../dollars/dollars.service'
import { isPremiumActive } from '../premium/premium.service'

type Prize = (typeof BalanceConfig.dailyTicket.prizes)[number]
const MSK_OFFSET_MS = 3 * 3_600_000
const DAY_MS = 24 * 3_600_000

/** Московские сутки как дата (00:00 UTC той же календарной даты) — для колонки DATE. */
export function moscowDay(now = new Date()): Date {
  const shifted = new Date(now.getTime() + MSK_OFFSET_MS)
  return new Date(Date.UTC(shifted.getUTCFullYear(), shifted.getUTCMonth(), shifted.getUTCDate()))
}

/** Когда наступят следующие московские сутки. */
function nextMoscowDay(now = new Date()): Date {
  return new Date(moscowDay(now).getTime() + DAY_MS - MSK_OFFSET_MS)
}

function prizes(): Prize[] {
  return BalanceConfig.dailyTicket.prizes.filter(prize => prize.weight > 0 && prize.amount > 0)
}

/** Честный выбор по весам. pick — для тестов: число от 0 до суммы весов. */
export function drawPrize(pick?: number): Prize {
  const pool = prizes()
  const total = pool.reduce((sum, prize) => sum + prize.weight, 0)
  if (!pool.length || total <= 0) throw new AppError(ErrorCode.CONFLICT, 'Призы билетика не настроены', 409)
  // randomInt работает с целыми: веса в десятых долях, чтобы 0,5 тоже был весом.
  let point = pick ?? randomInt(0, Math.round(total * 10)) / 10
  for (const prize of pool) {
    if (point < prize.weight) return prize
    point -= prize.weight
  }
  return pool[pool.length - 1]
}

function allowance(character: { isPremium: boolean; premiumExpiresAt: Date | null }): number {
  const { perDay, perDayPremium } = BalanceConfig.dailyTicket
  return isPremiumActive(character) ? perDayPremium : perDay
}

async function grantPrize(tx: Prisma.TransactionClient, characterId: string, prize: Prize, ticketId: string) {
  if (prize.kind === 'RUB') {
    await EconomyService.credit(tx, { characterId, amount: prize.amount, reasonCode: 'DAILY_TICKET', refType: 'daily_ticket', refId: ticketId })
  } else if (prize.kind === 'USD') {
    await DollarsService.credit(tx, { characterId, amount: prize.amount, reason: 'DAILY_TICKET', refId: ticketId, note: 'Билетик дня' })
  } else {
    // Дни подписки прибавляются к остатку, как при продлении.
    const character = await tx.character.findUniqueOrThrow({ where: { id: characterId }, select: { premiumExpiresAt: true } })
    const from = character.premiumExpiresAt && character.premiumExpiresAt.getTime() > Date.now() ? character.premiumExpiresAt : new Date()
    await tx.character.update({
      where: { id: characterId },
      data: { isPremium: true, premiumExpiresAt: new Date(from.getTime() + prize.amount * DAY_MS) },
    })
  }
}

const view = (row: { slot: number; prizeKind: string; amount: number; createdAt: Date }) =>
  ({ slot: row.slot, kind: row.prizeKind, amount: row.amount, at: row.createdAt })

const days = (n: number) => n % 10 === 1 && n % 100 !== 11 ? 'день' : [2, 3, 4].includes(n % 10) && ![12, 13, 14].includes(n % 100) ? 'дня' : 'дней'

/** Строка для общего чата о выигрыше или null, если такой приз не объявляют. */
export function ticketAnnouncement(ticket: { kind: string; amount: number }): string | null {
  if (!(BalanceConfig.dailyTicket.announceKinds as string[]).includes(ticket.kind)) return null
  const prize = ticket.kind === 'USD' ? `${ticket.amount} $`
    : ticket.kind === 'SUB_DAYS' ? `${ticket.amount} ${days(ticket.amount)} подписки`
    : `${ticket.amount.toLocaleString('ru-RU')} ₽`
  return `🎟 Выпало в билетике дня: ${prize}!`
}

export const DailyTicketService = {
  /** Сколько билетиков сегодня, что уже выпало, шансы и когда новые. */
  async status(characterId: string) {
    const character = await prisma.character.findUniqueOrThrow({ where: { id: characterId }, select: { isPremium: true, premiumExpiresAt: true } })
    const rows = await prisma.dailyTicket.findMany({ where: { characterId, day: moscowDay() }, orderBy: { slot: 'asc' } })
    const pool = prizes()
    const total = pool.reduce((sum, prize) => sum + prize.weight, 0)
    const perDay = allowance(character)
    return {
      perDay,
      perDayPremium: BalanceConfig.dailyTicket.perDayPremium,
      premium: isPremiumActive(character),
      left: Math.max(0, perDay - rows.length),
      today: rows.map(view),
      nextAt: nextMoscowDay(),
      // Честный рандом на виду: шанс каждого приза в процентах.
      odds: pool.map(prize => ({ kind: prize.kind, amount: prize.amount, chance: Math.round((prize.weight / total) * 1000) / 10 })),
    }
  },

  /** Стереть билетик. Повтор с тем же ключом не даёт второго приза. */
  async scratch(characterId: string, key: string) {
    return withIdempotency({ characterId, scope: 'daily-ticket.scratch', key, execute: async tx => {
      const character = await tx.character.findUniqueOrThrow({ where: { id: characterId }, select: { isPremium: true, premiumExpiresAt: true } })
      const day = moscowDay()
      const used = await tx.dailyTicket.count({ where: { characterId, day } })
      if (used >= allowance(character)) {
        throw new AppError(ErrorCode.CONFLICT, 'Билетики на сегодня закончились. Новые — завтра', 409)
      }
      const prize = drawPrize()
      // Гонку двух вкладок ловит уникальный индекс (персонаж, день, номер).
      const ticket = await tx.dailyTicket.create({ data: { characterId, day, slot: used + 1, prizeKind: prize.kind, amount: prize.amount } })
      await grantPrize(tx, characterId, prize, ticket.id)
      return { ticket: view(ticket), left: Math.max(0, allowance(character) - used - 1) }
    } })
  },
}
