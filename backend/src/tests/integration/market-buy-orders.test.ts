import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import { cleanDatabase, testPrisma, uid } from './helpers'
import { BuyOrdersService, MAX_ACTIVE_BUY_ORDERS } from '../../modules/market/buy-orders'
import { runMarketExpire } from '../../workers/market-expire.worker'
import { pairFlowToday } from '../../modules/antiabuse/antiabuse.limits'
import { moneyLog } from '../../modules/economy/money-log'

// Скупка (Дима 23.11, 27.11): заявка покупателя, деньги в резерве, сдача частями.
async function character(money = 5000) {
  const login = uid('buyord')
  const user = await testPrisma.user.create({ data: { login, email: `${login}@test.local`, passwordHash: 'x' } })
  return testPrisma.character.create({ data: { userId: user.id, nickname: login, archetype: 'WORKER', hpCurrent: 80, hpMax: 80, money } })
}
async function resource() {
  return testPrisma.resourceTemplate.create({ data: { code: uid('buyres'), name: 'Металлолом', category: 'PRIMARY', tier: 1, basePrice: 0, weight: 0.5 } })
}
async function stock(characterId: string, resourceTemplateId: string, amount: number, reservedAmount = 0) {
  await testPrisma.resourceStack.upsert({
    where: { characterId_resourceTemplateId: { characterId, resourceTemplateId } },
    update: { amount, reservedAmount }, create: { characterId, resourceTemplateId, amount, reservedAmount },
  })
}
const money = async (id: string) => (await testPrisma.character.findUniqueOrThrow({ where: { id } })).money
const amountOf = async (characterId: string, resourceTemplateId: string) =>
  (await testPrisma.resourceStack.findUnique({ where: { characterId_resourceTemplateId: { characterId, resourceTemplateId } } }))?.amount ?? 0

describe('Скупка на рынке', () => {
  beforeAll(() => testPrisma.$connect())
  beforeEach(() => cleanDatabase())
  afterAll(() => testPrisma.$disconnect())

  it('деньги в резерве, сдача частями двумя продавцами, налог с продавца', async () => {
    const buyer = await character(5000)
    const [first, second] = [await character(0), await character(0)]
    const res = await resource()
    await stock(first.id, res.id, 30)
    await stock(second.id, res.id, 100)

    const { order, newBalance } = await BuyOrdersService.create(buyer.id, { resourceTemplateId: res.id, unitPrice: 40, amount: 50 }, uid('k'))
    expect(newBalance).toBe(3000)
    expect(order).toMatchObject({ reservedMoney: 2000, amountFilled: 0, status: 'ACTIVE' })

    const key = uid('fill')
    const a = await BuyOrdersService.fill(first.id, order.id, { amount: 30, revision: 0 }, key)
    expect(a).toMatchObject({ amount: 30, gross: 1200, tax: 120, payout: 1080, remaining: 20, status: 'ACTIVE' })
    // Повтор того же запроса не сдаёт второй раз.
    expect(await BuyOrdersService.fill(first.id, order.id, { amount: 30, revision: 0 }, key)).toMatchObject({ replayed: true, fillId: a.fillId })
    expect(await money(first.id)).toBe(1080)
    expect(await amountOf(first.id, res.id)).toBe(0)

    // Старая ревизия — отказ, по свежей — до конца.
    await expect(BuyOrdersService.fill(second.id, order.id, { amount: 20, revision: 0 }, uid('fill'))).rejects.toMatchObject({ statusCode: 409 })
    await expect(BuyOrdersService.fill(second.id, order.id, { amount: 21, revision: 1 }, uid('fill'))).rejects.toMatchObject({ statusCode: 422 })
    const b = await BuyOrdersService.fill(second.id, order.id, { amount: 20, revision: 1 }, uid('fill'))
    expect(b).toMatchObject({ remaining: 0, status: 'FILLED', payout: 720 })

    expect(await amountOf(buyer.id, res.id)).toBe(50)
    expect(await amountOf(second.id, res.id)).toBe(80)
    expect(await money(buyer.id)).toBe(3000)
    expect(await testPrisma.marketBuyOrder.findUniqueOrThrow({ where: { id: order.id } })).toMatchObject({ status: 'FILLED', reservedMoney: 0, amountFilled: 50 })
    // Деньги не создаются и не теряются: 2000 от покупателя = выплаты + налог.
    const fills = await testPrisma.marketBuyFill.aggregate({ where: { orderId: order.id }, _sum: { gross: true, tax: true, payout: true } })
    expect(fills._sum).toEqual({ gross: 2000, tax: 200, payout: 1800 })
    expect(await pairFlowToday(testPrisma, buyer.id, first.id)).toEqual({ money: 1200, items: 0 })
    expect((await moneyLog(buyer.id)).items.some(row => row.label.includes('Скупка'))).toBe(true)
    // №133: в кошельке продавца видно, что ушло в скупку, у покупателя сырьё не названо дважды.
    const sold = (await moneyLog(first.id)).items.map(row => row.label)
    expect(sold).toContain('Продажа на рынке: Металлолом ×30')
    expect(sold).toContain('Налог с продажи на рынке: Металлолом ×30')
    expect((await moneyLog(buyer.id)).items.map(row => row.label)).toEqual(['Скупка: деньги заявки в резерве · Скупка: Металлолом ×50'])
    // Покупатель узнаёт о каждой сдаче.
    expect(await testPrisma.gameNotice.count({ where: { characterId: buyer.id, text: { startsWith: 'Скупка:' } } })).toBe(2)
  })

  it.each(['cancel', 'expire'] as const)('остаток резерва возвращается (%s)', async mode => {
    const buyer = await character(1000)
    const seller = await character(0)
    const res = await resource()
    await stock(seller.id, res.id, 4)
    const { order } = await BuyOrdersService.create(buyer.id, { resourceTemplateId: res.id, unitPrice: 25, amount: 10 }, uid('k'))
    await BuyOrdersService.fill(seller.id, order.id, { amount: 4, revision: 0 }, uid('fill'))
    expect(await money(buyer.id)).toBe(750)
    if (mode === 'cancel') {
      expect(await BuyOrdersService.cancel(buyer.id, order.id)).toMatchObject({ refunded: 150 })
      await expect(BuyOrdersService.cancel(buyer.id, order.id)).rejects.toMatchObject({ statusCode: 409 })
    } else {
      await testPrisma.marketBuyOrder.update({ where: { id: order.id }, data: { expiresAt: new Date(Date.now() - 1000) } })
      expect(await runMarketExpire()).toBe(1)
      expect(await runMarketExpire()).toBe(0)
      // №223: в уведомлении видно, какая именно заявка закрылась.
      expect(await testPrisma.gameNotice.findFirst({ where: { characterId: buyer.id, text: { startsWith: 'Срок заявки' } }, select: { text: true } }))
        .toEqual({ text: 'Срок заявки скупки «Металлолом» вышел: собрано 4 из 10 шт., 150 ₽ вернулись вам.' })
    }
    expect(await money(buyer.id)).toBe(900)
    expect((await moneyLog(buyer.id)).items[0].label).toBe('Скупка: возврат резерва: Металлолом')
    expect(await amountOf(buyer.id, res.id)).toBe(4)
    expect(await testPrisma.marketBuyOrder.findUniqueOrThrow({ where: { id: order.id } }))
      .toMatchObject({ status: mode === 'cancel' ? 'CANCELLED' : 'EXPIRED', reservedMoney: 0 })
    await expect(BuyOrdersService.fill(seller.id, order.id, { amount: 1, revision: 2 }, uid('fill'))).rejects.toMatchObject({ statusCode: 409 })
  })

  it('не берёт ресурс из резерва объявлений, не даёт сдать себе и без денег не ставит', async () => {
    const buyer = await character(100)
    const seller = await character(0)
    const res = await resource()
    await stock(seller.id, res.id, 10, 8)
    await expect(BuyOrdersService.create(buyer.id, { resourceTemplateId: res.id, unitPrice: 50, amount: 3 }, uid('k'))).rejects.toMatchObject({ statusCode: 400 })
    expect(await testPrisma.marketBuyOrder.count()).toBe(0)
    const { order } = await BuyOrdersService.create(buyer.id, { resourceTemplateId: res.id, unitPrice: 20, amount: 5 }, uid('k'))
    await expect(BuyOrdersService.fill(seller.id, order.id, { amount: 3, revision: 0 }, uid('fill'))).rejects.toMatchObject({ statusCode: 409 })
    await stock(buyer.id, res.id, 5)
    await expect(BuyOrdersService.fill(buyer.id, order.id, { amount: 1, revision: 0 }, uid('fill'))).rejects.toMatchObject({ statusCode: 403 })
    const board = await BuyOrdersService.board(seller.id)
    expect(board.orders).toHaveLength(1)
    expect(board.orders[0]).toMatchObject({ remaining: 5, canSell: 2, mine: false, resource: { name: 'Металлолом' } })
    expect((await BuyOrdersService.board(buyer.id)).mine[0]).toMatchObject({ mine: true, canSell: 0 })
  })

  it('две сдачи по одному остатку: проходит одна', async () => {
    const buyer = await character(1000)
    const [a, b] = [await character(0), await character(0)]
    const res = await resource()
    await stock(a.id, res.id, 10)
    await stock(b.id, res.id, 10)
    const { order } = await BuyOrdersService.create(buyer.id, { resourceTemplateId: res.id, unitPrice: 10, amount: 10 }, uid('k'))
    const results = await Promise.allSettled([
      BuyOrdersService.fill(a.id, order.id, { amount: 10, revision: 0 }, uid('fill')),
      BuyOrdersService.fill(b.id, order.id, { amount: 10, revision: 0 }, uid('fill')),
    ])
    expect(results.filter(r => r.status === 'fulfilled')).toHaveLength(1)
    expect(await amountOf(buyer.id, res.id)).toBe(10)
    expect((await amountOf(a.id, res.id)) + (await amountOf(b.id, res.id))).toBe(10)
    expect(await testPrisma.marketBuyFill.count()).toBe(1)
  })

  it('лимит заявок и пределы', async () => {
    const buyer = await character(1_000_000)
    const res = await resource()
    await expect(BuyOrdersService.create(buyer.id, { resourceTemplateId: res.id, unitPrice: 1000, amount: 1001 }, uid('k'))).rejects.toMatchObject({ statusCode: 422 })
    for (let i = 0; i < MAX_ACTIVE_BUY_ORDERS; i++) await BuyOrdersService.create(buyer.id, { resourceTemplateId: res.id, unitPrice: 1, amount: 1 }, uid('k'))
    await expect(BuyOrdersService.create(buyer.id, { resourceTemplateId: res.id, unitPrice: 1, amount: 1 }, uid('k'))).rejects.toMatchObject({ statusCode: 409 })
    await testPrisma.resourceTemplate.update({ where: { id: res.id }, data: { isTradable: false } })
    const other = await character(1000)
    await expect(BuyOrdersService.create(other.id, { resourceTemplateId: res.id, unitPrice: 1, amount: 1 }, uid('k'))).rejects.toMatchObject({ statusCode: 409 })
  })
})
