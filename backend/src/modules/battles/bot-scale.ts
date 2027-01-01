// Бот под силу игрока (задача 203, Дима 13.12): «сейчас у ботов характеристики
// 3–10, у игроков 13 ур. в разы больше». Шаблон бота в базе один на всех, а в
// бою он растягивается множителем k. Множитель живёт в состоянии боя
// (LiveParticipant.botScale), шаблон не меняется.
//
// №282 (Monnarhh 14.12): «встречаются танки, сила, хп и броня, бить им нечем».
// Когда на k множились и атака, и защита, бот выходил живучее в k² раз: броня
// вычитается из каждого удара, а HP ещё и больше. Теперь атакующее (статы, урон)
// растёт в k раз, защитное (HP, броня, выносливость) в √k.

type Json = Record<string, unknown>

/** Статы бота, которые растут в k раз: удар, точность, уворот, удача. */
const ATTACK_STATS = ['str', 'agi', 'rea', 'acc', 'luck', 'agr', 'aluck', 'antiLuck', 'minDamage', 'maxDamage'] as const
/** Статы бота, которые растут в √k раз: броня и выносливость (она же броня на зоны и HP). */
const DEFENCE_STATS = ['end', 'armor'] as const
/** Ключи оружия бота, которые растут в k раз. */
const SCALED_WEAPON = ['minDamage', 'maxDamage'] as const

/**
 * Доля рейтинга игрока на этот бой (задача 218, Дима 15.12: «статы как у игрока,
 * с рандомом ±10%»): случайно между краями вида бота.
 */
export function rollRatingShare(range: readonly [number, number], rnd: () => number = Math.random): number {
  return range[0] + (range[1] - range[0]) * rnd()
}

/**
 * Во сколько раз усилить бота, чтобы его рейтинг вышел target, но не слабее
 * шаблона и не больше maxScale. ratingAt — рейтинг бота при множителе k: защита
 * растёт медленнее атаки, поэтому делением множитель не найти, ищем подбором.
 * Нет рейтинга у одного из них — бот как есть.
 */
export function botScaleFor(target: number, ratingAt: (k: number) => number, maxScale: number): number {
  if (!(target > 0) || !(ratingAt(1) > 0) || ratingAt(1) >= target) return 1
  let low = 1
  let high = Math.max(1, maxScale)
  if (ratingAt(high) <= target) return high
  for (let i = 0; i < 20; i++) {
    const mid = (low + high) / 2
    if (ratingAt(mid) < target) low = mid
    else high = mid
  }
  return Math.round(low * 100) / 100
}

function scaleNumbers(source: Json, keys: readonly string[], k: number): Json {
  const out: Json = { ...source }
  for (const key of keys) {
    const value = source[key]
    if (typeof value === 'number' && Number.isFinite(value)) out[key] = Math.round(value * k)
  }
  return out
}

/** Шаблон бота под множитель k: атака ×k, защита ×√k. При k = 1 (или без него) — как есть. */
export function scaleBot<T extends { stats: unknown; equipment: unknown; hpMax: number }>(bot: T, k?: number | null): T {
  if (!k || k === 1) return bot
  const defence = Math.sqrt(k)
  const stats = bot.stats && typeof bot.stats === 'object' && !Array.isArray(bot.stats) ? bot.stats as Json : {}
  const equipment = bot.equipment && typeof bot.equipment === 'object' && !Array.isArray(bot.equipment) ? bot.equipment as Json : {}
  const weapon = equipment.weapon && typeof equipment.weapon === 'object' && !Array.isArray(equipment.weapon) ? equipment.weapon as Json : null
  // Броня по зонам (botArmorOfZone): { HEAD: 4, CHEST: 6, … }.
  const armor = equipment.armor && typeof equipment.armor === 'object' && !Array.isArray(equipment.armor) ? equipment.armor as Json : null
  const scaledEquipment: Json = { ...equipment }
  if (weapon) scaledEquipment.weapon = scaleNumbers(weapon, SCALED_WEAPON, k)
  if (armor) scaledEquipment.armor = scaleNumbers(armor, Object.keys(armor), defence)
  return {
    ...bot,
    stats: scaleNumbers(scaleNumbers(stats, ATTACK_STATS, k), DEFENCE_STATS, defence),
    equipment: scaledEquipment,
    hpMax: Math.round(bot.hpMax * defence),
  } as T
}
