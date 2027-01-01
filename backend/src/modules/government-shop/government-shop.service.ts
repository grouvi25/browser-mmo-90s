import { isFieldTool, mainToolOf } from '../work/tool-substitutes'
import { prisma } from '../../shared/db/prisma'
import type { ItemTemplate, GovernmentShopItem } from '@prisma/client'
import { AppError } from '../../shared/errors/app-error'
import { ErrorCode } from '../../shared/errors/error-codes'
import { withTransaction } from '../../shared/db/transaction'
import { withIdempotency } from '../../shared/db/idempotency'
import { audit } from '../../shared/logger/audit-logger'
import { BalanceConfig } from '../../config/balance.config'
import { getEconomicLevelFromExp } from '../stats/stats.formulas'
import { EconomyService } from '../economy/economy.service'
import { assertPermanent } from '../items/temporary'
import { PROFESSION_NAMES, type ProfessionCode } from '../professions/professions'

export type ShopItemWithTemplate = GovernmentShopItem & {
  template: ItemTemplate
  /** Инструмент: профессии, на смены которых он подходит. */
  fits?: { code: string; name: string }[]
}

/** Сколько государство платит за вещь: половина базовой цены. Её же показывает склад (№132). */
/**
 * Сколько государство платит за вещь. Инструмент или лицензия на N применений
 * (№275, 14.12: «лицензии на 1 использование в госскупку продаются как целые
 * за 1500 рублей») стоят пропорционально тому, сколько применений осталось.
 */
export function governmentBuyPrice(priceBase: number, uses?: { usesLeft: number | null; usesMax: number | null } | null): number {
  const full = priceBase * BalanceConfig.shop.sellBackMultiplier
  const max = uses?.usesMax ?? 0
  if (max > 0 && uses?.usesLeft != null) return Math.floor(full * Math.min(1, Math.max(0, uses.usesLeft) / max))
  return Math.floor(full)
}

export const GovernmentShopService = {
  async listItems(): Promise<ShopItemWithTemplate[]> {
    const items = await prisma.governmentShopItem.findMany({
      where: { isAvailable: true, template: { isActive: true } },
      include: { template: true },
      orderBy: { sortOrder: 'asc' },
    })
    const tools = items.filter(item => item.template.type === 'TOOL')
    if (tools.length === 0) return items
    // Считается по объектам и рецептам, а не списком в коде: новый объект или
    // инструмент сам попадает на витрину (заказчик 04.11: инструмент подписан
    // и разделён по профессиям).
    const [objects, recipes] = await Promise.all([
      prisma.productionObject.findMany({
        where: { isActive: true, status: 'ACTIVE', equipment: { is: { isActive: true } } },
        select: { requiredProfessionCode: true, equipment: { select: { requiredToolTier: true } } },
      }),
      prisma.productionRecipe.findMany({
        where: { requiredToolCode: { in: tools.map(item => mainToolOf(item.template.code)) } },
        select: { requiredToolCode: true, requiredProfessionCode: true },
      }),
    ])
    return items.map(item => {
      if (item.template.type !== 'TOOL') return item
      const tier = item.template.toolTier ?? 0
      const main = mainToolOf(item.template.code)
      const own = recipes.filter(recipe => recipe.requiredToolCode === main).map(recipe => recipe.requiredProfessionCode)
      // Инструмент под свои рецепты (лицензия, набор) на общее оборудование не берётся — и не подписывается им.
      // Инструмент пригорода — для добычи, не для смен (Дима 09.12).
      const codes = new Set<string>(isFieldTool(item.template.code) ? [] : own.length || main !== item.template.code ? own : [
        ...objects.filter(object => (object.equipment?.requiredToolTier ?? 1) <= tier).map(object => object.requiredProfessionCode),
      ])
      const fits = [...codes]
        .map(code => ({ code, name: PROFESSION_NAMES[code as ProfessionCode] ?? code }))
        .sort((a, b) => a.name.localeCompare(b.name, 'ru'))
      return { ...item, fits }
    })
  },

  async buy(characterId: string, templateId: string, key: string) {
    // Идемпотентность: покупка создаёт вещь и списывает деньги, клеймить
    // нечего. Без ключа сетевой повтор удавшегося запроса создавал вторую
    // вещь и списывал второй раз — как и на всех прочих платных путях,
    // теперь повтор с тем же ключом возвращает первый результат.
    return withIdempotency({ characterId, scope: 'government-shop.buy', key, execute: async (tx) => {
      // Load shop entry
      const shopEntry = await tx.governmentShopItem.findFirst({
        where: { templateId, isAvailable: true },
        include: { template: true },
      })
      if (!shopEntry || !shopEntry.template.isActive) {
        throw new AppError(ErrorCode.ITEM_NOT_AVAILABLE, 'Item is not available in shop', 404)
      }

      const price = shopEntry.overridePrice ?? shopEntry.template.priceBase

      // Load character
      const char = await tx.character.findUnique({ where: { id: characterId } })
      if (!char) throw AppError.notFound('Character', characterId)

      if (char.money < price) {
        throw AppError.insufficientFunds(char.money, price)
      }

      const newBalance = await EconomyService.debit(tx, {
        characterId, amount: price, reasonCode: 'SHOP_PURCHASE', refType: 'shop', refId: shopEntry.id,
      })

      // Create item instance
      const t = shopEntry.template
      const item = await tx.itemInstance.create({
        data: {
          templateId,
          ownerId: characterId,
          quality: t.qualityBase,
          durabilityCurrent: t.durabilityMax,
          durabilityMax: t.durabilityMax,
          weight: t.weight,
          sourceType: 'GOVERNMENT',
          // Вещь с распределением «игрок сам» приходит со свободными очками,
          // как из частной лавки: иначе бюджет статов пропадал бы.
          freePoints: t.allocationMode === 'PLAYER' ? t.statBudget : 0,
          usesLeft: t.type === 'TOOL' ? t.usesMax : null,
        },
      })

      // Log item
      await tx.itemLog.create({
        data: {
          itemId: item.id,
          characterId,
          actionCode: 'CREATED_FROM_SHOP',
          details: { templateId, price, templateName: t.name },
        },
      })

      audit('item.purchased', { characterId, itemId: item.id, templateId, price })
      return { item, newBalance, price, itemName: t.name }
    } })
  },

  async sell(characterId: string, itemInstanceId: string) {
    return withTransaction(async (tx) => {
      const item = await tx.itemInstance.findUnique({
        where: { id: itemInstanceId },
        include: { template: true },
      })
      if (!item) throw AppError.notFound('Item', itemInstanceId)
      if (item.ownerId !== characterId) {
        throw new AppError(ErrorCode.ITEM_NOT_OWNED, 'You do not own this item', 403)
      }
      if (item.isEquipped) {
        throw new AppError(ErrorCode.ITEM_ALREADY_EQUIPPED, 'Unequip item before selling', 400)
      }
      if (item.helperId) throw new AppError(ErrorCode.CONFLICT, 'Вещь надета на помощника: сначала снимите её', 409)
      assertPermanent(item, 'sell')
      if (!item.template.isSellable) {
        throw new AppError(ErrorCode.ITEM_NOT_SELLABLE, 'This item cannot be sold', 400)
      }

      // Помечаем проданным ПЕРЕД начислением денег и атомарно — по статусу.
      // Раньше проверки статуса не было вовсе: findUnique возвращает вещь
      // и после DELETED (ownerId не очищается), поэтому повтор запроса или
      // дабл-клик начислял деньги ещё раз за ту же вещь. Клейм по
      // { status: NORMAL|BROKEN } закрывает и повтор, и гонку: второй заход
      // не находит строку и падает до кредита.
      const claimed = await tx.itemInstance.updateMany({
        where: { id: itemInstanceId, ownerId: characterId, isEquipped: false, status: { in: ['NORMAL', 'BROKEN'] } },
        data: { status: 'DELETED', isEquipped: false },
      })
      if (claimed.count !== 1) {
        throw new AppError(ErrorCode.ITEM_NOT_SELLABLE, 'Item is no longer available to sell', 409)
      }

      const sellPrice = governmentBuyPrice(item.template.priceBase, { usesLeft: item.usesLeft, usesMax: item.template.usesMax })

      const char = await tx.character.findUnique({ where: { id: characterId } })
      if (!char) throw AppError.notFound('Character', characterId)
      const newBalance = await EconomyService.credit(tx, {
        characterId, amount: sellPrice, reasonCode: 'SHOP_SELL', refType: 'item', refId: itemInstanceId,
      })

      // Экономический опыт — 2% полученной суммы, как у любой продажи
      // (книга «Ревизия 2»). Раньше считался от цены вещи по своим ставкам.
      const ecoExpGain = Math.floor(sellPrice * BalanceConfig.economicExp.turnoverRate)

      const newEcoExp = char.economicExp + ecoExpGain
      const newEcoLevel = getEconomicLevelFromExp(newEcoExp)

      await EconomyService.grantEconomicExp(tx, characterId, ecoExpGain)
      // Статус уже переведён в DELETED атомарным клеймом выше.

      await tx.itemLog.create({
        data: {
          itemId: itemInstanceId,
          characterId,
          actionCode: 'SOLD_TO_SHOP',
          details: { sellPrice, ecoExpGain },
        },
      })

      audit('item.sold', { characterId, itemId: itemInstanceId, sellPrice, ecoExpGain })
      return { sellPrice, newBalance, ecoExpGain, newEcoLevel }
    })
  },

  // Выбросить предмет (без денег)
  async discard(characterId: string, itemInstanceId: string) {
    const item = await prisma.itemInstance.findUnique({
      where: { id: itemInstanceId },
      include: { template: true },
    })
    if (!item) throw AppError.notFound('Item', itemInstanceId)
    if (item.ownerId !== characterId) {
      throw new AppError(ErrorCode.ITEM_NOT_OWNED, 'You do not own this item', 403)
    }
    if (item.isEquipped) {
      throw new AppError(ErrorCode.ITEM_ALREADY_EQUIPPED, 'Unequip item before discarding', 400)
    }
    if (item.helperId) throw new AppError(ErrorCode.CONFLICT, 'Вещь надета на помощника: сначала снимите её', 409)
    await prisma.itemInstance.update({
      where: { id: itemInstanceId },
      data: { status: 'DELETED' },
    })
    audit('item.discarded', { characterId, itemId: itemInstanceId })
    return { success: true }
  },
}
