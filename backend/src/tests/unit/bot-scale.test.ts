import { describe, expect, it } from 'vitest'
import { botScaleFor, scaleBot } from '../../modules/battles/bot-scale'
import { calcBotRating } from '../../modules/stats/stats.formulas'

// Задача 203 (Дима 13.12): боты пригорода под рейтинг напавшего.
describe('Бот под силу игрока', () => {
  const bot = {
    code: 'b', hpMax: 60,
    stats: { str: 5, agi: 4, rea: 3, end: 6, luck: 2, agr: 1, armor: 4 },
    equipment: { weapon: { minDamage: 3, maxDamage: 8, maxRange: 1 }, armor: { HEAD: 2, CHEST: 5 }, mainWeapon: 'Труба' },
  }

  it('множитель: доля рейтинга игрока, не слабее шаблона и не выше потолка', () => {
    expect(botScaleFor(30, 10, 0.9, 20)).toBe(2.7)
    expect(botScaleFor(30, 10, 1.1, 20)).toBe(3.3)
    expect(botScaleFor(5, 10, 0.9, 20)).toBe(1)
    expect(botScaleFor(1000, 10, 1, 20)).toBe(20)
    expect(botScaleFor(0, 10, 1, 20)).toBe(1)
    expect(botScaleFor(30, 0, 1, 20)).toBe(1)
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
