// Бот под силу игрока (задача 203, Дима 13.12): «сейчас у ботов характеристики
// 3–10, у игроков 13 ур. в разы больше». Шаблон бота в базе один на всех, а в
// бою он растягивается множителем: статы, броня, урон оружия и HP. Рейтинг бота
// (calcBotRating) от них линейный, поэтому множитель k даёт рейтинг ×k.
// Множитель живёт в состоянии боя (LiveParticipant.botScale), шаблон не меняется.

type Json = Record<string, unknown>

/** Ключи статов бота, которые растут с множителем. */
const SCALED_STATS = ['str', 'agi', 'rea', 'acc', 'end', 'luck', 'agr', 'aluck', 'armor', 'antiLuck', 'minDamage', 'maxDamage'] as const
/** Ключи оружия бота, которые растут с множителем. */
const SCALED_WEAPON = ['minDamage', 'maxDamage'] as const

/**
 * Во сколько раз усилить бота: до share рейтинга игрока, но не слабее шаблона
 * и не больше maxScale. Нет рейтинга у одного из них — бот как есть.
 */
export function botScaleFor(playerRating: number, botRating: number, share: number, maxScale: number): number {
  if (!(playerRating > 0) || !(botRating > 0) || !(share > 0)) return 1
  const k = (playerRating * share) / botRating
  return Math.round(Math.min(Math.max(1, maxScale), Math.max(1, k)) * 100) / 100
}

function scaleNumbers(source: Json, keys: readonly string[], k: number): Json {
  const out: Json = { ...source }
  for (const key of keys) {
    const value = source[key]
    if (typeof value === 'number' && Number.isFinite(value)) out[key] = Math.round(value * k)
  }
  return out
}

/** Шаблон бота, растянутый множителем k. При k = 1 (или без него) — как есть. */
export function scaleBot<T extends { stats: unknown; equipment: unknown; hpMax: number }>(bot: T, k?: number | null): T {
  if (!k || k === 1) return bot
  const stats = bot.stats && typeof bot.stats === 'object' && !Array.isArray(bot.stats) ? bot.stats as Json : {}
  const equipment = bot.equipment && typeof bot.equipment === 'object' && !Array.isArray(bot.equipment) ? bot.equipment as Json : {}
  const weapon = equipment.weapon && typeof equipment.weapon === 'object' && !Array.isArray(equipment.weapon) ? equipment.weapon as Json : null
  // Броня по зонам (botArmorOfZone): { HEAD: 4, CHEST: 6, … }.
  const armor = equipment.armor && typeof equipment.armor === 'object' && !Array.isArray(equipment.armor) ? equipment.armor as Json : null
  const scaledEquipment: Json = { ...equipment }
  if (weapon) scaledEquipment.weapon = scaleNumbers(weapon, SCALED_WEAPON, k)
  if (armor) scaledEquipment.armor = scaleNumbers(armor, Object.keys(armor), k)
  return {
    ...bot,
    stats: scaleNumbers(stats, SCALED_STATS, k),
    equipment: scaledEquipment,
    hpMax: Math.round(bot.hpMax * k),
  } as T
}
