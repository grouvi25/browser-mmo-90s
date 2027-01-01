import { describe, expect, it } from 'vitest'
import { botScaleFor, rollRatingShare, scaleBot } from '../../modules/battles/bot-scale'
import { calcBotRating } from '../../modules/stats/stats.formulas'

// Задача 203 (Дима 13.12): боты пригорода под рейтинг напавшего.
describe('Бот под силу игрока', () => {
  const bot = {
    code: 'b', hpMax: 60,
    stats: { str: 5, agi: 4, rea: 3, end: 6, luck: 2, agr: 1, armor: 4 },
    equipment: { weapon: { minDamage: 3, maxDamage: 8, maxRange: 1 }, armor: { HEAD: 2, CHEST: 5 }, mainWeapon: 'Труба' },
  }

  it('множитель: рейтинг бота выходит на цель, не слабее шаблона и не выше потолка', () => {
    const linear = (k: number) => 10 * k
    expect(botScaleFor(27, linear, 20)).toBe(2.7)
    expect(botScaleFor(33, linear, 20)).toBe(3.3)
    expect(botScaleFor(5, linear, 20)).toBe(1)
    expect(botScaleFor(1000, linear, 20)).toBe(20)
    expect(botScaleFor(0, linear, 20)).toBe(1)
    expect(botScaleFor(30, () => 0, 20)).toBe(1)
  })

  // Задача 218 (Дима 15.12): «статы как у игрока, с рандомом ±10%, и хп входило».
  it('доля рейтинга игрока случайна между краями', () => {
    expect(rollRatingShare([0.9, 1], () => 0)).toBe(0.9)
    expect(rollRatingShare([0.9, 1], () => 0.5)).toBeCloseTo(0.95)
    expect(rollRatingShare([1, 1.1], () => 1)).toBeCloseTo(1.1)
  })

  it('HP сверх уровня и выносливости входит в рейтинг, рейтинг растянутого бота равен цели', () => {
    const body = { ...bot, hpMax: 400, battleLevel: 4 }
    const rating = (b: typeof body) => calcBotRating(b.stats, b.equipment, b)
    const plain = calcBotRating(bot.stats, bot.equipment)
    // Своё HP по формуле игрока (60 + 6 за выносливость + 2 за уровень) рейтинга не прибавляет.
    expect(rating({ ...body, hpMax: 60 + 6 * 6 + 4 * 2 })).toBe(plain)
    // Лишние 296 HP — это 49,3 очка выносливости по 0,3.
    expect(rating(body)).toBeCloseTo(plain + (296 / 6) * 0.3, 0)
    for (const target of [40, 120, 180]) {
      const k = botScaleFor(target, scale => rating(scaleBot(body, scale)), 20)
      expect(k).toBeGreaterThan(1)
      expect(Math.abs(rating(scaleBot(body, k)) - target)).toBeLessThan(target * 0.03)
    }
  })

  it('k = 1 и без k: бот как есть', () => {
    expect(scaleBot(bot, 1)).toBe(bot)
    expect(scaleBot(bot)).toBe(bot)
  })

  it('атака (статы, урон) ×k, защита (HP, броня, выносливость) ×√k: не танк (№282)', () => {
    const scaled = scaleBot(bot, 4)
    // Атака ×4.
    expect(scaled.stats).toMatchObject({ str: 20, agi: 16, rea: 12, luck: 8, agr: 4 })
    expect(scaled.equipment).toMatchObject({ weapon: { minDamage: 12, maxDamage: 32, maxRange: 1 }, mainWeapon: 'Труба' })
    // Защита ×2.
    expect(scaled.hpMax).toBe(120)
    expect(scaled.stats).toMatchObject({ end: 12, armor: 8 })
    expect(scaled.equipment).toMatchObject({ armor: { HEAD: 4, CHEST: 10 } })
    // Рейтинг растёт, но меньше чем в k раз: часть его — защита.
    const before = calcBotRating(bot.stats, bot.equipment)
    const after = calcBotRating(scaled.stats as Record<string, unknown>, scaled.equipment as Record<string, unknown>)
    expect(after).toBeGreaterThan(before * 2)
    expect(after).toBeLessThan(before * 4)
    // Шаблон не тронут.
    expect(bot.stats.str).toBe(5)
    expect(bot.hpMax).toBe(60)
    expect(bot.equipment.weapon.maxDamage).toBe(8)
  })
})
