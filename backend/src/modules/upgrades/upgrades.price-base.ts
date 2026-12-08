import type { ItemType, Prisma } from '@prisma/client'
import { prisma } from '../../shared/db/prisma'

/**
 * От какой рублёвой цены считать улучшение в Кузнице (№225).
 *
 * Вещи ЦУМа и Берёзки продаются за доллары, рублёвая priceBase у них условная
 * (99 999 ₽), и улучшение Биты 1-го уровня стоило 15 000, 40 000, 70 000 ₽.
 * Для вещи с долларовой витрины цену берём у такой же вещи госмагазина: тот же
 * тип, вид оружия или слот, ближайший уровень не выше её уровня. Аналога нет —
 * считаем, как раньше, от priceBase.
 */
export type UpgradeBaseTemplate = {
  id: string
  type: string
  weaponType: string | null
  armorSlot: string | null
  levelReq: number
  priceBase: number
}

export type GovernmentOffer = {
  price: number
  template: { type: string; weaponType: string | null; armorSlot: string | null; levelReq: number }
}

function sameKind(item: UpgradeBaseTemplate, offer: GovernmentOffer['template']): boolean {
  if (item.type !== offer.type) return false
  if (item.type === 'WEAPON') return item.weaponType === offer.weaponType
  return item.armorSlot === offer.armorSlot
}

/** Цена госаналога: того же вида, уровень не выше вещи (самый близкий); если все выше, самый низкий. */
export function governmentAnalogPrice(item: UpgradeBaseTemplate, offers: GovernmentOffer[]): number | null {
  const kind = offers.filter(offer => offer.price > 0 && sameKind(item, offer.template))
  if (kind.length === 0) return null
  const notAbove = kind.filter(offer => offer.template.levelReq <= item.levelReq)
  const pool = notAbove.length > 0 ? notAbove : kind
  const level = notAbove.length > 0
    ? Math.max(...pool.map(offer => offer.template.levelReq))
    : Math.min(...pool.map(offer => offer.template.levelReq))
  return Math.max(...pool.filter(offer => offer.template.levelReq === level).map(offer => offer.price))
}

type Db = Prisma.TransactionClient | typeof prisma

export async function upgradePriceBase(db: Db, template: UpgradeBaseTemplate): Promise<number> {
  const forDollars = await db.dollarShopItem.count({ where: { templateId: template.id } })
  if (forDollars === 0) return template.priceBase
  const rows = await db.governmentShopItem.findMany({
    where: { isAvailable: true, template: { type: template.type as ItemType, isActive: true } },
    select: { overridePrice: true, template: { select: { type: true, weaponType: true, armorSlot: true, levelReq: true, priceBase: true } } },
  })
  const offers = rows.map(row => ({ price: row.overridePrice ?? row.template.priceBase, template: row.template }))
  return governmentAnalogPrice(template, offers) ?? template.priceBase
}
