// =============================================================
// Скупка на рынке (Дима 23.11, просьба 27.11).
//
// Покупатель ставит заявку: ресурс, цена за штуку, сколько нужно. Деньги за
// всё количество сразу уходят в резерв, поэтому продавец получает оплату
// мгновенно и без риска, что у покупателя кончились деньги. Сдавать можно
// частями, несколько продавцов на одну заявку. Снял заявку или вышел срок —
// остаток резерва возвращается покупателю.
//
// Правила те же, что у объявлений с ресурсами: только торгуемое сырьё, рубли,
// пределы цены крафтового сырья, налог с продажи на продавце, суточный предел
// между двумя аккаунтами, доля Рынка клану-владельцу района.
// =============================================================
import type { Prisma } from '@prisma/client'
import { prisma } from '../../shared/db/prisma'
import { withIdempotency } from '../../shared/db/idempotency'
import { withTransaction } from '../../shared/db/transaction'
import { AppError } from '../../shared/errors/app-error'
import { ErrorCode } from '../../shared/errors/error-codes'
import { EconomyService } from '../economy/economy.service'
import { ResourcesService } from '../resources/resources.service'
import { availableResourceAmount } from '../resources/resources.formulas'
import { isBonusSuspended } from '../territories/territories.formulas'
import { checkPairFlow, pairFlowToday } from '../antiabuse/antiabuse.limits'
import { boundsError, craftPriceBounds } from './price-bounds'
import { calcMarketSellerEcoExp, calcSaleTax, marketListingExpiresAt } from './market.formulas'

/** Сколько заявок у одного покупателя одновременно. */
export const MAX_ACTIVE_BUY_ORDERS = 20
/** Предел суммы одной заявки, как у объявления. */
export const MAX_BUY_ORDER_TOTAL = 1_000_000

function conflict(message: string): never {
  throw new AppError(ErrorCode.MARKET_ALREADY_PROCESSED, message, 409)
}

async function refundReserve(tx: Prisma.TransactionClient, order: { id: string; buyerCharacterId: string }, amount: number) {
  if (amount <= 0) return
  await EconomyService.credit(tx, {
    characterId: order.buyerCharacterId, amount, reasonCode: 'MARKET_ORDER_REFUND', refType: 'market_buy_order', refId: order.id,
  })
}

/** Доля Рынка клану, как у обычной продажи (market.service creditMarketShare). */
async function creditMarketShare(tx: Prisma.TransactionClient, tax: number) {
  if (tax <= 0) return
  const market = await tx.territory.findUnique({
    where: { code: 'market' },
    select: { ownerClanId: true, status: true, bonusCode: true, bonusValue: true, upkeepDebt: true },
  })
  if (!market?.ownerClanId || market.status !== 'CONTROLLED' || market.bonusCode !== 'MARKET_SHARE' || isBonusSuspended(market.upkeepDebt)) return
  const share = Math.floor(tax * market.bonusValue)
  if (share <= 0) return
  const clan = await tx.clan.update({ where: { id: market.ownerClanId }, data: { treasury: { increment: share } } })
  await tx.clanTreasuryLog.create({ data: { clanId: clan.id, amount: share, balanceAfter: clan.treasury, reason: 'TERRITORY_MARKET_SHARE' } })
}

export const BuyOrdersService = {
  /** Заявки всех игроков (активные), свои — с любым статусом за последние сутки. */
  async board(viewerId: string, resourceTemplateId?: string) {
    await runBuyOrderExpire(viewerId)
    const now = new Date()
    const since = new Date(now.getTime() - 24 * 60 * 60 * 1000)
    const [active, mine, resources, stacks] = await Promise.all([
      prisma.marketBuyOrder.findMany({
        where: { status: 'ACTIVE', expiresAt: { gt: now }, ...(resourceTemplateId ? { resourceTemplateId } : {}) },
        orderBy: [{ unitPrice: 'desc' }, { createdAt: 'asc' }], take: 200,
      }),
      prisma.marketBuyOrder.findMany({
        where: { buyerCharacterId: viewerId, OR: [{ status: 'ACTIVE' }, { closedAt: { gte: since } }] },
        orderBy: { createdAt: 'desc' }, take: 50,
      }),
      prisma.resourceTemplate.findMany({
        where: { isTradable: true, isActive: true }, select: { id: true, code: true, name: true, tier: true },
        orderBy: [{ tier: 'asc' }, { name: 'asc' }],
      }),
      prisma.resourceStack.findMany({ where: { characterId: viewerId }, select: { resourceTemplateId: true, amount: true, reservedAmount: true } }),
    ])
    const names = new Map((await prisma.character.findMany({
      where: { id: { in: [...new Set(active.map(o => o.buyerCharacterId))] } }, select: { id: true, nickname: true },
    })).map(c => [c.id, c.nickname]))
    const byResource = new Map(resources.map(r => [r.id, r]))
    const own = new Map(stacks.map(s => [s.resourceTemplateId, availableResourceAmount(s.amount, s.reservedAmount)]))
    const view = (o: (typeof active)[number]) => ({
      id: o.id, status: o.status, unitPrice: o.unitPrice, amountTotal: o.amountTotal, amountFilled: o.amountFilled,
      remaining: o.amountTotal - o.amountFilled, revision: o.revision, expiresAt: o.expiresAt, createdAt: o.createdAt,
      resource: byResource.get(o.resourceTemplateId) ?? null,
      buyerNickname: names.get(o.buyerCharacterId) ?? null,
      mine: o.buyerCharacterId === viewerId,
      canSell: o.buyerCharacterId === viewerId ? 0 : Math.min(o.amountTotal - o.amountFilled, own.get(o.resourceTemplateId) ?? 0),
    })
    return { orders: active.map(view), mine: mine.map(view), resources }
  },

  async create(buyerId: string, input: { resourceTemplateId: string; unitPrice: number; amount: number }, key: string) {
    return withIdempotency({ characterId: buyerId, scope: 'market.orders.create', key, execute: async tx => {
      const { resourceTemplateId, unitPrice, amount } = input
      const total = unitPrice * amount
      if (total > MAX_BUY_ORDER_TOTAL) throw new AppError(ErrorCode.VALIDATION_ERROR, 'Сумма заявки больше 1 000 000 ₽', 422)
      const resource = await tx.resourceTemplate.findUnique({ where: { id: resourceTemplateId } })
      if (!resource?.isTradable || !resource.isActive) throw new AppError(ErrorCode.MARKET_RESOURCE_INVALID, 'Этот ресурс не скупают', 409)
      const bounds = await craftPriceBounds(tx, resourceTemplateId)
      const outOfBounds = bounds && boundsError(resource.name, bounds, unitPrice)
      if (outOfBounds) throw new AppError(ErrorCode.VALIDATION_ERROR, outOfBounds, 422, bounds)
      const open = await tx.marketBuyOrder.count({ where: { buyerCharacterId: buyerId, status: 'ACTIVE' } })
      if (open >= MAX_ACTIVE_BUY_ORDERS) throw new AppError(ErrorCode.MARKET_LIMIT, `Не больше ${MAX_ACTIVE_BUY_ORDERS} заявок одновременно`, 409)
      const order = await tx.marketBuyOrder.create({ data: {
        buyerCharacterId: buyerId, resourceTemplateId, unitPrice, amountTotal: amount, reservedMoney: total,
        expiresAt: marketListingExpiresAt(),
      } })
      const newBalance = await EconomyService.debit(tx, {
        characterId: buyerId, amount: total, reasonCode: 'MARKET_ORDER_RESERVE', refType: 'market_buy_order', refId: order.id, note: `Скупка: ${resource.name} ×${amount}`,
      })
      return { order, newBalance }
    } })
  },

  /** Сдать ресурс по заявке. revision — какую заявку видел продавец. */
  async fill(sellerId: string, orderId: string, input: { amount: number; revision: number }, key: string) {
    return withIdempotency({ characterId: sellerId, scope: 'market.orders.fill', key, execute: async tx => {
      const now = new Date()
      const order = await tx.marketBuyOrder.findUnique({ where: { id: orderId } })
      if (!order || order.status !== 'ACTIVE' || order.expiresAt <= now) throw new AppError(ErrorCode.MARKET_UNAVAILABLE, 'Заявка уже закрыта', 409)
      if (order.buyerCharacterId === sellerId) throw new AppError(ErrorCode.MARKET_OWN_LISTING, 'Своей заявке сдавать нельзя', 403)
      if (order.revision !== input.revision) conflict('Заявка изменилась. Проверьте остаток ещё раз')
      const remaining = order.amountTotal - order.amountFilled
      const amount = input.amount
      if (amount < 1 || amount > remaining) throw new AppError(ErrorCode.VALIDATION_ERROR, `Сдать можно от 1 до ${remaining} шт.`, 422)
      const stack = await tx.resourceStack.findUnique({
        where: { characterId_resourceTemplateId: { characterId: sellerId, resourceTemplateId: order.resourceTemplateId } },
      })
      const available = stack ? availableResourceAmount(stack.amount, stack.reservedAmount) : 0
      if (available < amount) throw new AppError(ErrorCode.RES_INSUFFICIENT, `На складе свободно ${available} шт.`, 409)

      const gross = order.unitPrice * amount
      const verdict = checkPairFlow(await pairFlowToday(tx, order.buyerCharacterId, sellerId, now), gross, false)
      if (!verdict.allowed) throw new AppError(ErrorCode.MARKET_PAIR_LIMIT, `Суточный предел между двумя аккаунтами: ${verdict.moneyCap} ₽`, 409, { money: verdict.money })

      const done = amount === remaining
      const changed = await tx.marketBuyOrder.updateMany({
        where: { id: orderId, status: 'ACTIVE', revision: order.revision, expiresAt: { gt: now } },
        data: {
          amountFilled: { increment: amount }, reservedMoney: { decrement: gross }, revision: { increment: 1 },
          ...(done ? { status: 'FILLED', closedAt: now } : {}),
        },
      })
      if (changed.count !== 1) conflict('Заявку только что изменили. Проверьте остаток ещё раз')

      const tax = calcSaleTax(gross)
      const payout = gross - tax
      const fill = await tx.marketBuyFill.create({ data: {
        orderId, sellerCharacterId: sellerId, buyerCharacterId: order.buyerCharacterId, amount, gross, tax, payout,
      } })
      const reference = { refType: 'market_buy_fill', refId: fill.id }
      await ResourcesService.consume(tx, { characterId: sellerId, resourceTemplateId: order.resourceTemplateId, amount, reasonCode: 'MARKET_SELL', ...reference })
      await ResourcesService.add(tx, { characterId: order.buyerCharacterId, resourceTemplateId: order.resourceTemplateId, amount, reasonCode: 'MARKET_BUY', ...reference })
      // Деньги уже в резерве: продавцу приходят из него, у покупателя второй раз не списываем.
      let sellerBalance = await EconomyService.credit(tx, { characterId: sellerId, amount: gross, reasonCode: 'MARKET_SELL', ...reference })
      if (tax > 0) sellerBalance = await EconomyService.debit(tx, { characterId: sellerId, amount: tax, reasonCode: 'MARKET_SELL_TAX', ...reference })
      const ecoExp = calcMarketSellerEcoExp(gross)
      if (ecoExp > 0) await EconomyService.grantEconomicExp(tx, sellerId, ecoExp)
      await creditMarketShare(tx, tax)

      const [resource, seller] = await Promise.all([
        tx.resourceTemplate.findUniqueOrThrow({ where: { id: order.resourceTemplateId }, select: { name: true } }),
        tx.character.findUniqueOrThrow({ where: { id: sellerId }, select: { nickname: true } }),
      ])
      await tx.gameNotice.create({ data: {
        characterId: order.buyerCharacterId,
        text: (`Скупка: ${seller.nickname} сдал(а) вам «${resource.name}» ×${amount} по ${order.unitPrice.toLocaleString('ru-RU')} ₽.`
          + (done ? ' Заявка выполнена.' : ` Осталось собрать ${remaining - amount} шт.`)).slice(0, 300),
      } })
      return { orderId, fillId: fill.id, amount, gross, tax, payout, sellerBalance, remaining: remaining - amount, status: done ? 'FILLED' : 'ACTIVE', what: resource.name }
    } })
  },

  async cancel(buyerId: string, orderId: string) {
    return withTransaction(async tx => {
      const order = await tx.marketBuyOrder.findUnique({ where: { id: orderId } })
      if (!order || order.buyerCharacterId !== buyerId) throw new AppError(ErrorCode.MARKET_NOT_OWNER, 'Заявка не найдена', 404)
      const changed = await tx.marketBuyOrder.updateMany({
        where: { id: orderId, status: 'ACTIVE', revision: order.revision },
        data: { status: 'CANCELLED', reservedMoney: 0, revision: { increment: 1 }, closedAt: new Date() },
      })
      if (changed.count !== 1) conflict('Заявка уже закрыта')
      await refundReserve(tx, order, order.reservedMoney)
      return { orderId, status: 'CANCELLED', refunded: order.reservedMoney }
    })
  },
}

/** Закрыть истёкшие заявки и вернуть остаток резерва. buyerCharacterId — только свои. */
export async function runBuyOrderExpire(buyerCharacterId?: string): Promise<number> {
  const now = new Date()
  const due = await prisma.marketBuyOrder.findMany({
    where: { status: 'ACTIVE', expiresAt: { lte: now }, ...(buyerCharacterId ? { buyerCharacterId } : {}) }, select: { id: true }, take: 200,
  })
  let count = 0
  for (const { id } of due) {
    const done = await withTransaction(async tx => {
      const order = await tx.marketBuyOrder.findUnique({ where: { id } })
      if (!order || order.status !== 'ACTIVE' || order.expiresAt > now) return false
      const changed = await tx.marketBuyOrder.updateMany({
        where: { id, status: 'ACTIVE', revision: order.revision },
        data: { status: 'EXPIRED', reservedMoney: 0, revision: { increment: 1 }, closedAt: now },
      })
      if (changed.count !== 1) return false
      await refundReserve(tx, order, order.reservedMoney)
      if (order.reservedMoney > 0) {
        // Обращение №223: заявок бывает несколько, без названия не понять, какая закрылась.
        const resource = await tx.resourceTemplate.findUnique({ where: { id: order.resourceTemplateId }, select: { name: true } })
        await tx.gameNotice.create({ data: {
          characterId: order.buyerCharacterId,
          text: `Срок заявки скупки «${resource?.name ?? 'ресурс'}» вышел: собрано ${order.amountFilled} из ${order.amountTotal} шт., ${order.reservedMoney.toLocaleString('ru-RU')} ₽ вернулись вам.`,
        } })
      }
      return true
    })
    if (done) count++
  }
  return count
}
