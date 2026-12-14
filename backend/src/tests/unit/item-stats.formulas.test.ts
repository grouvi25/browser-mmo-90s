import { describe, expect, it } from 'vitest'
import { allocatedPoints, allowedItemStats, mergeAllocations, normalizeAllocation } from '../../modules/items/item-stats.formulas'
import { applyUpgradeModifiers } from '../../modules/upgrades/upgrades.formulas'
describe('item stat budget', () => {
  it('accepts only positive integer known allocations', () => expect(normalizeAllocation({ DAMAGE: 2, ARMOR: -1, nope: 5, CRIT: 1.5 })).toEqual({ DAMAGE: 2 }))
  // 15.11 (Nobody, Дима): броню можно вкладывать в любую вещь, урон — только в оружие.
  it('броня в любой вещи, урон только в оружии', () => { expect(allowedItemStats('WEAPON')).toContain('DAMAGE'); expect(allowedItemStats('WEAPON')).toContain('ARMOR'); expect(allowedItemStats('ACCESSORY')).toEqual(['MIN_DAMAGE', 'MAX_DAMAGE', 'ACCURACY', 'CRIT', 'ARMOR', 'ANTI_CRIT']); expect(allowedItemStats('WEAPON')).toContain('ANTI_CRIT'); expect(allowedItemStats('ARMOR')).toContain('ACCURACY'); expect(allowedItemStats('ARMOR')).toContain('ARMOR'); expect(allowedItemStats('ARMOR')).not.toContain('DAMAGE') })
  it('merges base, player and upgrade points into one effect budget', () => {
    expect(mergeAllocations({ DAMAGE: 1 }, { DAMAGE: 2 }, { ACCURACY: 1 })).toEqual({ DAMAGE: 3, ACCURACY: 1 })
    expect(allocatedPoints({ DAMAGE: 3, ACCURACY: 1 })).toBe(4)
    const stats=applyUpgradeModifiers({minDamage:100,maxDamage:200,weaponAccuracy:.7,durabilityMax:100,statAllocation:{DAMAGE:1}},{DAMAGE:1},{DAMAGE:1,ACCURACY:1})
    expect(stats.minDamage).toBe(112); expect(stats.maxDamage).toBe(224); expect(stats.weaponAccuracy).toBeCloseTo(.71)
  })
})
