import { describe, expect, it } from 'vitest'
import { gearOf } from '../../modules/items/gear-bonuses'
import { namedItemStats } from '../../modules/items/item-stats.formulas'

// №273: очки «Самой вещи» работают с любой надетой вещи.
describe('очки вещи не из своего гнезда', () => {
  it('меткость, крит и урон с одежды и колец идут в удар', () => {
    const gear = gearOf([
      { id: 'ring', template: { type: 'ACCESSORY' }, statAllocation: { ACCURACY: 5, CRIT: 4, MIN_DAMAGE: 1, MAX_DAMAGE: 2 } },
      { id: 'hat', template: { type: 'ARMOR', statAllocation: { CRIT: 2 } }, statAllocation: { ACCURACY: 1 } },
    ])
    expect(gear.points?.accuracy).toBeCloseTo(0.06)
    expect(gear.points?.crit).toBeCloseTo(0.03)
    expect(gear.points?.minDamage).toBe(4)
    expect(gear.points?.maxDamage).toBe(8)
    // Антикрит одежды и колец считает защита по броне, здесь его нет.
    expect(gear.antiCrit).toBe(0)
  })

  it('антикрит с оружия и щита идёт в защиту, меткость оружия остаётся в оружии', () => {
    const gear = gearOf([
      { id: 'knife', template: { type: 'WEAPON' }, statAllocation: { ANTI_CRIT: 4, ACCURACY: 3 } },
      { id: 'shield', template: { type: 'SHIELD' }, statAllocation: { ANTI_CRIT: 2 } },
    ])
    expect(gear.antiCrit).toBeCloseTo(0.03)
    expect(gear.points?.accuracy).toBe(0)
  })

  it('с переданным effective антикрит оружия не считается дважды', () => {
    const gear = gearOf([{ id: 'knife', template: { type: 'WEAPON' }, statAllocation: { ANTI_CRIT: 4 }, effective: { antiCrit: 0.02 } }])
    expect(gear.antiCrit).toBeCloseTo(0.02)
  })

  it('сломанная вещь очков не даёт', () => {
    const gear = gearOf([{ id: 'ring', durabilityCurrent: 0, template: { type: 'ACCESSORY' }, statAllocation: { CRIT: 10 } }])
    expect(gear.points?.crit).toBe(0)
  })

  it('в именную вещь всё, кроме процентов урона', () => {
    expect(namedItemStats('WEAPON')).toEqual(['MIN_DAMAGE', 'MAX_DAMAGE', 'ACCURACY', 'CRIT', 'ARMOR', 'ANTI_CRIT'])
    expect(namedItemStats('ACCESSORY')).not.toContain('DAMAGE')
  })
})
