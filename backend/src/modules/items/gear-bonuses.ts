// =============================================================
// Что надетое добавляет персонажу (правка заказчика 26.10):
//   • характеристики — сила, выносливость, фарт (удача), ловкость,
//     меткость (точность), агрессия;
//   • обереги в процентах — уворота, удачи, крита, ответа. Они бывают и в
//     плюс, и в минус;
//   • здоровье.
//
// Плюс и минус оберега — по правилу «5 королей» и «Апехи» (их библиотека:
// «баланс оберегов между двумя персонажами складывается из положительного
// оберега одного персонажа и отрицательного оберега второго»; «отрицательные
// обереги работают на понижение соответствующего оберега у противника»).
// Плюс на вещи — свой оберег. Минус — не уменьшает свой, а срезает тот же
// оберег у противника: так обереги противника перестают действовать.
// В бою оберег = свой плюс − минус противника, не ниже нуля.
//
// Обереги в движке боя уже были (как в «Апехе»), но считались кусками:
// уворот и ответ — только с оружия, удача и крит — только с брони, и амулет
// с оберегом ничего не давал. Теперь — сумма по всему надетому.
//
// Правка 31.10 (образец заказчика — «Примерочная» клана «Инквизиция»): на
// одной вещи оберег бывает сразу и в плюс, и в минус, поэтому минус-обереги
// получили своё место, а рядом — мастерства и минус-мастерства. Всего
// 23 параметра: 7 статов и по 4 в каждой из четырёх групп. Мастерства:
//   • кулачный бой — прибавка к урону рукопашной и голыми руками;
//   • исп. оружия — прибавка к урону любым другим оружием;
//   • защита — насколько меньше урона проходит по вам;
//   • меткость — прибавка к точности.
// Минус-мастерство срезает то же мастерство у противника, как минус-оберег.
// =============================================================
import type { Prisma } from '@prisma/client'
import { BalanceConfig } from '../../config/balance.config'
import { calcHpMax } from '../stats/stats.formulas'
import { roundHp } from '../battles/combat-hp'
import { socketAllocation } from '../upgrades/upgrades.stones'

// Без меткости (Дима 14.11): стат в бою не участвует, очки в него не вкладываются.
export const GEAR_STAT_KEYS = ['str', 'end', 'luck', 'agi', 'agr', 'rea', 'aluck'] as const
export type GearStatKey = typeof GEAR_STAT_KEYS[number]
export type GearStats = Record<GearStatKey, number>

/** Предел одной прибавки к характеристике с одной вещи. */
export const GEAR_STAT_LIMIT = 50

export type CharmKey = 'antiDodge' | 'antiLuck' | 'antiCrit' | 'antiCounter'
export const CHARM_KEYS: CharmKey[] = ['antiDodge', 'antiLuck', 'antiCrit', 'antiCounter']

export type MasteryKey = 'fist' | 'defense' | 'weapon' | 'accuracy'
export const MASTERY_KEYS: MasteryKey[] = ['fist', 'defense', 'weapon', 'accuracy']

/** Потолки в бою: урон мастерством не больше чем вдвое, защита — не больше половины. */
export const MASTERY_DAMAGE_CAP = 1
export const MASTERY_DEFENSE_CAP = 0.5

/** Что записано на вещи сверх базовых колонок. Проценты: 5 = 5%. */
export interface ItemBonuses {
  stats: Partial<GearStats>
  mastery: Partial<Record<MasteryKey, number>>
  minusMastery: Partial<Record<MasteryKey, number>>
  charms: Partial<Record<CharmKey, number>>
  minusCharms: Partial<Record<CharmKey, number>>
}

export interface GearBonuses {
  stats: GearStats
  /** Минус-обереги: на сколько срезать тот же оберег у противника (доли, ≥ 0). */
  minus: Record<CharmKey, number>
  /** Мастерства (доли, ≥ 0). */
  mastery: Record<MasteryKey, number>
  /** Минус-мастерства: на сколько срезать то же мастерство у противника. */
  minusMastery: Record<MasteryKey, number>
  /** Оберег уворота: срезает уворот противника. */
  antiDodge: number
  /** Оберег удачи: срезает удачу (удачный удар) противника. */
  antiLuck: number
  /** Оберег крита: срезает крит противника. */
  antiCrit: number
  /** Оберег ответа: срезает ответку противника. */
  antiCounter: number
  /** Прибавка к здоровью. */
  hp: number
  /**
   * №273: очки «Самой вещи» не из своего гнезда. Меткость, крит и урон (единицами)
   * с одежды и колец прибавляются к удару любой рукой; антикрит с оружия и щита
   * уже сложен в antiCrit. Свои очки оружия и брони считаются там же, где раньше.
   */
  points?: { accuracy: number; crit: number; minDamage: number; maxDamage: number }
}

type TemplateLike = {
  type?: string
  /** Очки вещи с фиксированной раскладкой. */
  statAllocation?: unknown
  statBonuses?: unknown
  extraBonuses?: unknown
  antiDodge?: number | null
  antiLuck?: number | null
  antiCrit?: number | null
  antiCounter?: number | null
  hpBonus?: number | null
}
type ItemLike = {
  id: string
  durabilityCurrent?: number
  bonuses?: unknown
  template: TemplateLike
  /** Effective values supplied by profile/UI calculations (e.g. armor upgrades). */
  effective?: { antiCrit?: number | null }
  /** Очки, расставленные игроком (№273: работают с любой вещи). */
  statAllocation?: unknown
  /** Камни в гнёздах (№290). */
  socketsJson?: unknown
} | null | undefined

const zeroStats = (): GearStats => ({ str: 0, end: 0, luck: 0, agi: 0, agr: 0, rea: 0, aluck: 0 })
const zeroCharms = (): Record<CharmKey, number> => ({ antiDodge: 0, antiLuck: 0, antiCrit: 0, antiCounter: 0 })
const zeroMastery = (): Record<MasteryKey, number> => ({ fist: 0, defense: 0, weapon: 0, accuracy: 0 })

export const EMPTY_GEAR: GearBonuses = Object.freeze({ stats: Object.freeze(zeroStats()), minus: Object.freeze(zeroCharms()), mastery: Object.freeze(zeroMastery()), minusMastery: Object.freeze(zeroMastery()), antiDodge: 0, antiLuck: 0, antiCrit: 0, antiCounter: 0, hp: 0 }) as GearBonuses

/** Оберег в бою: свой плюс минус минус-оберег противника, не ниже нуля. */
export function charmBalance(own: number, opponentMinus: number): number {
  return Math.max(0, own - opponentMinus)
}

/** Мастерство в бою: своё минус минус-мастерство противника, не ниже нуля. */
export function masteryBalance(own: GearBonuses, opponent: GearBonuses, key: MasteryKey): number {
  return charmBalance(own.mastery[key], opponent.minusMastery[key])
}

/** Проценты из базы: только известные ключи, положительные, не больше 100. */
function readPercents<K extends string>(value: unknown, keys: readonly K[], cap: number): Partial<Record<K, number>> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return {}
  const source = value as Record<string, unknown>
  return Object.fromEntries(keys.flatMap(key => {
    const amount = Number(source[key])
    return Number.isFinite(amount) && amount > 0 ? [[key, Math.min(cap, amount)]] : []
  })) as Partial<Record<K, number>>
}

/**
 * Добавки вещи из JSON: всё лишнее и битое отбрасывается. Шаблон из админки
 * держится в пределах, а у вещи игрока их нет (заказчик 31.10): «минус 3000»
 * против «оберега 3500» — обычный расклад, считается только бюджет вещи.
 */
export function readItemBonuses(value: unknown, player = false): ItemBonuses {
  const source = (value && typeof value === 'object' && !Array.isArray(value) ? value : {}) as Record<string, unknown>
  const cap = player ? Infinity : 100
  return {
    stats: normalizeStatBonuses(source.stats, player ? Infinity : GEAR_STAT_LIMIT),
    mastery: readPercents(source.mastery, MASTERY_KEYS, cap),
    minusMastery: readPercents(source.minusMastery, MASTERY_KEYS, cap),
    charms: readPercents(source.charms, CHARM_KEYS, cap),
    minusCharms: readPercents(source.minusCharms, CHARM_KEYS, cap),
  }
}

/** Прибавки вещи к характеристикам из базы: только известные ключи, целые, в пределах. */
export function normalizeStatBonuses(value: unknown, limit = GEAR_STAT_LIMIT): Partial<GearStats> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return {}
  const source = value as Record<string, unknown>
  return Object.fromEntries(GEAR_STAT_KEYS.flatMap(key => {
    const amount = source[key]
    if (!Number.isInteger(amount) || amount === 0) return []
    return [[key, Math.max(-limit, Math.min(limit, Number(amount)))]]
  })) as Partial<GearStats>
}

/**
 * Сумма по надетому. Расходники не в счёт (их hpBonus — лечение, а не
 * здоровье); сломанная вещь ничего не даёт; одна и та же вещь, переданная
 * дважды (оружие в обеих руках списком), считается один раз.
 */
/** Сколько здоровья вернёт расходник: процент от максимума важнее старого числа в единицах. */
export function healAmount(template: { healPercent?: number | null; hpBonus?: number | null }, hpMax: number): number {
  // Лечение шагом 5, как урон и здоровье (28.11).
  return roundHp((template.healPercent ?? 0) > 0 ? hpMax * (template.healPercent ?? 0) / 100 : template.hpBonus ?? 0)
}

/**
 * №273: очки вещи, которые работают не в её гнезде. Цена очка та же, что у оружия
 * и брони (applyUpgradeModifiers): меткость +1%, крит и антикрит +0,5%, урон
 * namedItems.damagePerPoint единиц. Броня с любой вещи уже идёт по зонам
 * (armorListFromEquipped), антикрит одежды и колец считает защита сама.
 */
function addItemPoints(gear: GearBonuses, item: NonNullable<ItemLike>) {
  // №290: камни в гнёздах кладут очки туда же, куда раскладка.
  const own = [item.template.statAllocation, item.statAllocation, socketAllocation(item.socketsJson)]
  const sum = (key: string) => own.reduce<number>((total, value) => {
    const amount = value && typeof value === 'object' && !Array.isArray(value) ? (value as Record<string, unknown>)[key] : 0
    return total + (Number.isInteger(amount) && Number(amount) > 0 ? Number(amount) : 0)
  }, 0)
  const type = item.template.type
  if ((type === 'ARMOR' || type === 'ACCESSORY') && gear.points) {
    const perPoint = BalanceConfig.economy.namedItems.damagePerPoint
    gear.points.accuracy += 0.01 * sum('ACCURACY')
    gear.points.crit += 0.005 * sum('CRIT')
    gear.points.minDamage += perPoint * sum('MIN_DAMAGE')
    gear.points.maxDamage += perPoint * sum('MAX_DAMAGE')
  }
  // Если вызывающий передал effective, антикрит вещи в нём уже есть.
  if ((type === 'WEAPON' || type === 'SHIELD') && item.effective?.antiCrit == null) gear.antiCrit += 0.005 * sum('ANTI_CRIT')
}

export function gearOf(items: ItemLike[]): GearBonuses {
  const gear: GearBonuses = { stats: zeroStats(), minus: zeroCharms(), mastery: zeroMastery(), minusMastery: zeroMastery(), antiDodge: 0, antiLuck: 0, antiCrit: 0, antiCounter: 0, hp: 0,
    points: { accuracy: 0, crit: 0, minDamage: 0, maxDamage: 0 } }
  // У шаблона в процентах записано прямо, у вещи игрока — очки.
  const add = (bonuses: ItemBonuses, percentPerPoint = 1) => {
    const share = (amount = 0) => amount * percentPerPoint / 100
    for (const [key, amount] of Object.entries(bonuses.stats) as [GearStatKey, number][]) gear.stats[key] += amount
    for (const key of CHARM_KEYS) {
      gear[key] += share(bonuses.charms[key])
      gear.minus[key] += share(bonuses.minusCharms[key])
    }
    for (const key of MASTERY_KEYS) {
      gear.mastery[key] += share(bonuses.mastery[key])
      gear.minusMastery[key] += share(bonuses.minusMastery[key])
    }
  }
  const seen = new Set<string>()
  for (const item of items) {
    if (!item || seen.has(item.id)) continue
    seen.add(item.id)
    const t = item.template
    if (t.type === 'CONSUMABLE' || t.type === 'TOOL' || t.type === 'RESOURCE') continue
    if (item.durabilityCurrent !== undefined && item.durabilityCurrent <= 0) continue
    for (const [key, amount] of Object.entries(normalizeStatBonuses(t.statBonuses)) as [GearStatKey, number][]) {
      gear.stats[key] += amount
    }
    // Улучшение анти-крита уже учтено в effective, если вызывающая сторона
    // передала рассчитанные характеристики предмета.
    const antiCrit = item.effective?.antiCrit ?? t.antiCrit ?? 0
    for (const key of CHARM_KEYS) {
      const value = key === 'antiCrit' ? antiCrit : t[key] ?? 0
      if (value > 0) gear[key] += value
      else if (value < 0) gear.minus[key] += -value
    }
    gear.hp += t.hpBonus ?? 0
    addItemPoints(gear, item)
    add(readItemBonuses(t.extraBonuses))
    add(readItemBonuses(item.bonuses, true), BalanceConfig.economy.namedItems.percentPerPoint)
  }
  return gear
}

/** Характеристики персонажа с прибавками от надетого; ниже нуля не уходят. */
export function withGearStats<T extends Partial<Record<GearStatKey, number>>>(stats: T, gear: GearBonuses): T {
  const out = { ...stats }
  for (const key of GEAR_STAT_KEYS) {
    if (typeof out[key] === 'number') (out as Record<string, number>)[key] = Math.max(0, (out[key] as number) + gear.stats[key])
  }
  return out
}

/** Здоровье с надетым: выносливость с вещи стоит своё (заказчик 31.10), в минус ниже нуля не уводит. */
export function hpWithGear(baseEnd: number, battleLevel: number, gear: GearBonuses): number {
  const fromGear = Math.max(0, baseEnd + gear.stats.end) - baseEnd
  // Выносливость с вещи — в ту же формулу: шаг 5 применяется один раз.
  return calcHpMax(baseEnd, battleLevel, gear.hp + fromGear * BalanceConfig.character.hpPerGearEnd)
}

/** Прибавки от всего, что сейчас надето на персонажа. */
export async function gearFor(tx: Prisma.TransactionClient, characterId: string): Promise<GearBonuses> {
  const equipped = await tx.itemInstance.findMany({
    where: { ownerId: characterId, isEquipped: true, status: { notIn: ['BROKEN', 'DELETED', 'CONSUMED'] } },
    select: { id: true, durabilityCurrent: true, bonuses: true, template: { select: { type: true, statBonuses: true, extraBonuses: true, antiDodge: true, antiLuck: true, antiCrit: true, antiCounter: true, hpBonus: true } } },
  })
  return gearOf(equipped)
}

/**
 * Пересчитать здоровье персонажа под надетое: выносливость и здоровье
 * с вещей поднимают максимум. Текущее здоровье не растёт само (лечится со
 * временем), но и не превышает новый максимум.
 */
export async function syncHpWithGear(tx: Prisma.TransactionClient, characterId: string): Promise<{ hpMax: number; hpCurrent: number } | null> {
  const char = await tx.character.findUnique({
    where: { id: characterId },
    select: { battleLevel: true, hpCurrent: true, hpMax: true, stats: { select: { end: true } } },
  })
  if (!char?.stats) return null
  const gear = await gearFor(tx, characterId)
  const hpMax = hpWithGear(char.stats.end, char.battleLevel, gear)
  const hpCurrent = Math.min(char.hpCurrent, hpMax)
  if (hpMax !== char.hpMax || hpCurrent !== char.hpCurrent) {
    await tx.character.update({ where: { id: characterId }, data: { hpMax, hpCurrent } })
  }
  return { hpMax, hpCurrent }
}
