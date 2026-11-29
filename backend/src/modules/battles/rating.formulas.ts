// №114 (Amadeus 14.11): опыт зависит от того, насколько ты сильнее цели.
//
// Рейтинг в очках (Дима 29.11: «1 стат (5 оберега) это 0.3 рейта. И сюда
// всё считаться должно. Упивы, шмот, улучшение шмота»). Очко — то же, что
// очко вещи: 1 стат, 5% оберега или мастерства, очко урона оружия
// (damagePerPoint единиц к мин. или макс.), очко брони (armorPerPoint).
// Раньше у статов были веса 1–2, урон оружия шёл ×2, а оберег — ×1, и при
// похожем шмоте рейтинг различался втрое.
import { BalanceConfig } from '../../config/balance.config'
import type { calcEquippedItemRating } from '../stats/stats.formulas'
import { applyUpgradeModifiers, type UpgradeKind } from '../upgrades/upgrades.formulas'
import { CHARM_KEYS, GEAR_STAT_KEYS, MASTERY_KEYS, gearOf, withGearStats } from '../items/gear-bonuses'
import { buffTotals, liveEffects, parseActiveEffects } from '../items/item-effects'
import { withPetBonus } from '../city/city.config'
import type { DogRow } from '../city/dogs'

type Stats = { str: number; agi: number; rea: number; acc: number; end: number; luck: number; agr: number; aluck?: number }
type Equipped = Parameters<typeof gearOf>[0][number] & Parameters<typeof calcEquippedItemRating>[0]

/** Что ещё сидит на персонаже, кроме статов и вещей: собака, выпитое и съеденное. */
export interface RatingExtras {
  pets?: readonly DogRow[]
  activeEffects?: unknown
  barBuffAccuracy?: number
  barBuffDamage?: number
  barBuffExpiresAt?: Date | null
}

/** Поля персонажа для RatingExtras — выбирать вместе с ним. */
export const RATING_EXTRAS_SELECT = {
  pets: true, activeEffects: true, barBuffAccuracy: true, barBuffDamage: true, barBuffExpiresAt: true,
} as const

/** Рейтинг за одно очко (Дима 29.11: 0,3). */
export const ratingPerPoint = () => (BalanceConfig as { rating?: { perPoint?: number } }).rating?.perPoint ?? 0.3

/** Оружие и броня вещи в очках: урон по damagePerPoint, броня по armorPerPoint. */
export function itemPoints(item: Equipped): number {
  const type = item.template.type
  if (type !== 'WEAPON' && type !== 'ARMOR' && type !== 'SHIELD') return 0
  const eff = applyUpgradeModifiers(item.template, (item.upgradeModifiersJson ?? {}) as Partial<Record<UpgradeKind, number>>, item.statAllocation, item.socketsJson)
  if (type === 'WEAPON') return (eff.minDamage + eff.maxDamage) / (BalanceConfig.economy.namedItems.damagePerPoint || 5)
  return eff.armor / (BalanceConfig.strike.armorPerPoint || 5)
}

/** Сколько всего очков на персонаже. */
export function ratingPoints(stats: Stats, equipped: Equipped[], extras: RatingExtras = {}, now = new Date()): number {
  const gear = gearOf(equipped)
  const per = BalanceConfig.economy.namedItems.percentPerPoint / 100
  const buffs = buffTotals(liveEffects(parseActiveEffects(extras.activeEffects), now))
  const withAll = withGearStats(withPetBonus({ ...stats }, extras.pets as DogRow[] | undefined, now), gear)
  // Меткость в бою не участвует (Дима 14.11) — в рейтинг не идёт.
  const statPoints = GEAR_STAT_KEYS.reduce((sum, key) => sum + (Number(withAll[key]) || 0), 0) + buffs.agi + buffs.end
  const charms = CHARM_KEYS.reduce((sum, key) => sum + gear[key] + gear.minus[key], 0)
  const mastery = MASTERY_KEYS.reduce((sum, key) => sum + (gear.mastery[key] ?? 0) + (gear.minusMastery[key] ?? 0), 0)
  const bar = extras.barBuffExpiresAt && extras.barBuffExpiresAt > now ? Math.abs(extras.barBuffAccuracy ?? 0) + Math.abs(extras.barBuffDamage ?? 0) : 0
  const percentBuffs = buffs.armor + buffs.damage + buffs.accuracy + buffs.resist + buffs.crit + buffs.nextHit + buffs.reflect + bar
  const hpPoints = gear.hp / (BalanceConfig.character.hpPerGearEnd || 5)
  const items = equipped.reduce((sum, item) => sum + itemPoints(item), 0)
  return statPoints + (charms + mastery + percentBuffs) / per + items + hpPoints
}

/** Один рейтинг на всю игру (№189): профиль, досье в бою, стороны хаотичного боя и опыт. */
export function combatRating(stats: Stats, equipped: Equipped[], extras: RatingExtras = {}, now = new Date()): number {
  return Math.round(ratingPoints(stats, equipped, extras, now) * ratingPerPoint() * 10) / 10
}
