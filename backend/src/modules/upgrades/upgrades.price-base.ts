import type { ItemType, Prisma } from '@prisma/client'
import { prisma } from '../../shared/db/prisma'

/**
 * От какой рублёвой цены считать улучшение в Кузнице (№225).
 *
 * Вещи ЦУМа и Берёзки продаются за доллары, рублёвая priceBase у них условная
 * (99 999 ₽), и улучшение Биты 1-го уровня стоило 15 000, 40 000, 70 000 ₽.
 * Для вещи с долларовой витрины цену берём у такой же вещи госмагазина: тот же
 * тип, вид оружия или слот, ближайший уровень не выше её уровня; такой нет -
 * любая госвещь того же типа. Совсем нечего взять - считаем, как раньше, от priceBase.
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

/** Из подходящих госвещей: уровень не выше вещи (самый близкий); если все выше, самый низкий. */
function closestLevelPrice(item: UpgradeBaseTemplate, kind: GovernmentOffer[]): number | null {
  if (kind.length === 0) return null
  const notAbove = kind.filter(offer => offer.template.levelReq <= item.levelReq)
  const pool = notAbove.length > 0 ? notAbove : kind
  const level = notAbove.length > 0
    ? Math.max(...pool.map(offer => offer.template.levelReq))
    : Math.min(...pool.map(offer => offer.template.levelReq))
  return Math.max(...pool.filter(offer => offer.template.levelReq === level).map(offer => offer.price))
}

/**
 * Цена госаналога. Сначала та же вещь по виду (вид оружия или слот), иначе любая
 * госвещь того же типа: дубинок в госмагазине может не быть, а Бита есть.
 */
export function governmentAnalogPrice(item: UpgradeBaseTemplate, offers: GovernmentOffer[]): number | null {
  const priced = offers.filter(offer => offer.price > 0 && offer.template.type === item.type)
  return closestLevelPrice(item, priced.filter(offer => sameKind(item, offer.template))) ?? closestLevelPrice(item, priced)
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
