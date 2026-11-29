// №114 (Amadeus 14.11): опыт зависит от того, насколько ты сильнее цели.
// Сам расчёт рейтинга — в rating.formulas.ts (Дима 29.11: очко = 0,3).
import type { Prisma } from '@prisma/client'
import { prisma } from '../../shared/db/prisma'
import { RATING_EXTRAS_SELECT, combatRating } from './rating.formulas'

export { combatRating, ratingPoints, RATING_EXTRAS_SELECT, type RatingExtras } from './rating.formulas'

/** Рейтинг персонажа по id: статы, надетое, собака и эффекты из базы. */
export async function characterRating(characterId: string, db: Prisma.TransactionClient = prisma): Promise<number> {
  const char = await db.character.findUnique({
    where: { id: characterId },
    select: { ...RATING_EXTRAS_SELECT, stats: true, items: { where: { isEquipped: true, status: { not: 'DELETED' } }, include: { template: true } } },
  })
  return char?.stats ? combatRating(char.stats, char.items, char) : 0
}

const CACHE_MS = 10 * 60_000
const levelCache = new Map<number, { at: number; value: number | null }>()

/** Средний (медианный) рейтинг игроков этого уровня ±1, активных за 2 недели.
 *  Мало игроков — null, тогда опыт не трогаем. */
export async function typicalRatingForLevel(level: number): Promise<number | null> {
  const hit = levelCache.get(level)
  if (hit && Date.now() - hit.at < CACHE_MS) return hit.value
  const since = new Date(Date.now() - 14 * 24 * 3600_000)
  const chars = await prisma.character.findMany({
    where: { battleLevel: { gte: level - 1, lte: level + 1 }, lastActiveAt: { gte: since } },
    select: { ...RATING_EXTRAS_SELECT, stats: true, items: { where: { isEquipped: true, status: { not: 'DELETED' } }, include: { template: true } } },
    take: 200,
  })
  const ratings = chars.filter(c => c.stats).map(c => combatRating(c.stats!, c.items, c)).sort((a, b) => a - b)
  const value = ratings.length >= 3 ? ratings[Math.floor(ratings.length / 2)] : null
  levelCache.set(level, { at: Date.now(), value })
  return value
}
