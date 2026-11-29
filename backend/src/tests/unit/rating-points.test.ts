/**
 * Рейтинг в очках (Дима 29.11): «1 стат (5 оберега) это 0.3 рейта. И сюда всё
 * считаться должно. Упивы, шмот, улучшение шмота». Очко = 1 стат, 5% оберега
 * или мастерства, очко урона оружия или брони вещи.
 */
import { describe, it, expect } from 'vitest'
import { BalanceConfig } from '../../config/balance.config'
import { combatRating, ratingPoints } from '../../modules/battles/rating.formulas'

const stats = { str: 10, agi: 10, rea: 10, acc: 10, end: 10, luck: 10, agr: 10, aluck: 0 }
const weapon = (min: number, max: number, extra: Record<string, unknown> = {}) => ({
  template: { type: 'WEAPON', minDamage: min, maxDamage: max, armor: null, durabilityMax: 100 }, ...extra,
}) as never
const armor = (value: number) => ({ template: { type: 'ARMOR', minDamage: null, maxDamage: null, armor: value, durabilityMax: 100 } }) as never
const dpp = BalanceConfig.economy.namedItems.damagePerPoint
const app = BalanceConfig.strike.armorPerPoint

describe('рейтинг в очках', () => {
  it('голый боец: статы без меткости, каждый стат 0,3', () => {
    expect(ratingPoints(stats, [])).toBe(60)
    expect(combatRating(stats, [])).toBe(18)
  })

  it('все статы равны: сила не дороже ловкости', () => {
    expect(combatRating({ ...stats, str: 20 }, [])).toBe(combatRating({ ...stats, agi: 20 }, []))
  })

  it('урон оружия и броня — очками вещи', () => {
    expect(ratingPoints(stats, [weapon(10, 20)])).toBeCloseTo(60 + 30 / dpp, 6)
    expect(ratingPoints(stats, [armor(10)])).toBeCloseTo(60 + 10 / app, 6)
  })

  it('очко, вложенное в урон, стоит столько же, сколько стат', () => {
    const plain = ratingPoints(stats, [weapon(10, 20)])
    const boosted = ratingPoints(stats, [weapon(10, 20, { statAllocation: { MAX_DAMAGE: 1 } })])
    expect(boosted - plain).toBeCloseTo(1, 6)
  })

  it('5% оберега — одно очко', () => {
    const amulet = { template: { type: 'ACCESSORY', minDamage: null, maxDamage: null, armor: null, durabilityMax: 100, antiCrit: 0 }, bonuses: { charms: { antiDodge: 1 } } } as never
    expect(ratingPoints(stats, [amulet]) - 60).toBeCloseTo(1, 6)
  })

  it('выпитое и съеденное считаются, пока действуют', () => {
    const now = new Date('2026-11-29T12:00:00Z')
    const live = [{ code: 'beer', name: 'Пиво', buffs: [{ stat: 'damage', value: 0.1 }, { stat: 'agi', value: 3 }], expiresAt: '2026-11-29T13:00:00Z' }]
    const gone = [{ ...live[0], expiresAt: '2026-11-29T11:00:00Z' }]
    expect(ratingPoints(stats, [], { activeEffects: live }, now)).toBeCloseTo(60 + 3 + 2, 6)
    expect(ratingPoints(stats, [], { activeEffects: gone }, now)).toBe(60)
    expect(ratingPoints(stats, [], { barBuffDamage: 0.05, barBuffExpiresAt: new Date('2026-11-29T13:00:00Z') }, now)).toBeCloseTo(61, 6)
  })
})
