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

  it('растягивает статы, урон, броню по зонам и HP; рейтинг растёт в k раз', () => {
    const scaled = scaleBot(bot, 3)
    expect(scaled.hpMax).toBe(180)
    expect(scaled.stats).toMatchObject({ str: 15, agi: 12, end: 18, armor: 12 })
    expect(scaled.equipment).toMatchObject({ weapon: { minDamage: 9, maxDamage: 24, maxRange: 1 }, armor: { HEAD: 6, CHEST: 15 }, mainWeapon: 'Труба' })
    const before = calcBotRating(bot.stats, bot.equipment)
    const after = calcBotRating(scaled.stats as Record<string, unknown>, scaled.equipment as Record<string, unknown>)
    expect(after).toBeCloseTo(before * 3, 0)
    // Шаблон не тронут.
    expect(bot.stats.str).toBe(5)
    expect(bot.equipment.weapon.maxDamage).toBe(8)
  })
})
