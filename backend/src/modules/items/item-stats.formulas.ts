import { BalanceConfig } from '../../config/balance.config'
import type { ItemBonuses } from './gear-bonuses'

// MIN_DAMAGE и MAX_DAMAGE (обращение №89, 13.11): очко добавляет единицы
// урона к нижней или верхней границе, а не проценты, как DAMAGE.
export const ITEM_STAT_KEYS = ['DAMAGE', 'MIN_DAMAGE', 'MAX_DAMAGE', 'ACCURACY', 'CRIT', 'ARMOR', 'DURABILITY', 'ANTI_CRIT'] as const
export type ItemStatKey = typeof ITEM_STAT_KEYS[number]
export type ItemStatAllocation = Partial<Record<ItemStatKey, number>>
// Прочности среди очков вещи нет (правка заказчика 28.10: «прочность из доп
// характеристик убрать вообще, на всех вещах стандартно 100»). Ключ остался
// в ITEM_STAT_KEYS, чтобы старые записи читались, но вложить в него нельзя.
/** Сколько очков на вещи: её бюджет, очки за уровни именной вещи и за улучшения крафтовой. */
export function itemBudget(template: { statBudget: number }, namedLevel: number, extraPoints = 0): number {
  return template.statBudget + namedLevel * BalanceConfig.economy.namedItems.pointsPerLevel + Math.max(0, extraPoints)
}
/**
 * Крафт (Дима 17.11): вещь из крафта — 40 очков. Шаблоны только для крафта получают их
 * в шаблоне (сид), а шаблоны, которые продаются ещё и в лавках NPC, держат свои очки:
 * скрафченный экземпляр добирает разницу на себе (extraPoints).
 */
export function craftBonusPoints(template: { type: string; allocationMode: string; statBudget: number }): number {
  if (template.allocationMode !== 'PLAYER' || !['WEAPON', 'ARMOR', 'ACCESSORY', 'SHIELD'].includes(template.type)) return 0
  return Math.max(0, BalanceConfig.economy.crafting.itemPoints - template.statBudget)
}
/** Цена добавок в очках. Минус на стате не возвращает очки: иначе ненужный
 *  стат превращался бы в бесплатные очки для нужного. */
export function bonusCost(bonuses: ItemBonuses): number {
  const sum = (values: Record<string, number | undefined>) => Object.values(values).reduce<number>((total, value) => total + Math.abs(value ?? 0), 0)
  return sum(bonuses.stats) + sum(bonuses.mastery) + sum(bonuses.minusMastery) + sum(bonuses.charms) + sum(bonuses.minusCharms)
}
/**
 * Очки «Самой вещи», доступные на любой вещи (№273, заказчик 13.12: «статы во всех
 * предметах должны распределяться на все, включая броню… на кольцах и так далее»).
 * С 15.11 так было только с бронёй. Урон с одежды и колец идёт единицами
 * (MIN/MAX_DAMAGE): у них нет своего урона, от которого считать проценты.
 */
export const ANY_ITEM_STATS: ItemStatKey[] = ['MIN_DAMAGE', 'MAX_DAMAGE', 'ACCURACY', 'CRIT', 'ARMOR', 'ANTI_CRIT']
export function allowedItemStats(itemType: string): ItemStatKey[] {
  if (itemType === 'WEAPON') return ['DAMAGE', ...ANY_ITEM_STATS]
  if (itemType === 'ARMOR' || itemType === 'SHIELD' || itemType === 'ACCESSORY') return [...ANY_ITEM_STATS]
  return []
}
/** Что из «Самой вещи» можно вписать в именную вещь: всё, кроме процентов урона (№89, №273). */
export function namedItemStats(itemType: string): ItemStatKey[] {
  return allowedItemStats(itemType).filter(key => key !== 'DAMAGE')
}
export function normalizeAllocation(value: unknown): ItemStatAllocation {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return {}
  const source = value as Record<string, unknown>
  return Object.fromEntries(ITEM_STAT_KEYS.flatMap(key => {
    const amount = source[key]
    return Number.isInteger(amount) && Number(amount) > 0 ? [[key, Number(amount)]] : []
  })) as ItemStatAllocation
}
export function allocatedPoints(value: unknown): number {
  return Object.values(normalizeAllocation(value)).reduce((sum, amount) => sum + (amount ?? 0), 0)
}
export function mergeAllocations(...values: unknown[]): ItemStatAllocation {
  const result: ItemStatAllocation = {}
  for (const value of values) for (const [key, amount] of Object.entries(normalizeAllocation(value)) as [ItemStatKey, number][]) result[key] = (result[key] ?? 0) + amount
  return result
}
