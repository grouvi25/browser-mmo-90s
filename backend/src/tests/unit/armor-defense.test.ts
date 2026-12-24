import { describe, it, expect } from 'vitest'
import { BalanceConfig } from '../../config/balance.config'
import { calcArmorChance, calcArmorFlat, resolveZonalAttack, type AttackerSnapshot, type DefenderSnapshot } from '../../modules/battles/battle.formulas'

// Дима 15.11: броня единицами вычитается из удара. Дима 24.12: срабатывает она с шансом,
// который растит мастерство защиты, а число брони не меняется.
const attacker = (o: Partial<AttackerSnapshot> = {}): AttackerSnapshot => ({
  str: 0, acc: 10, agi: 200, rea: 5, luck: 0, agr: 0, end: 5, weaponSkillLevel: 0,
  minDamage: 100, maxDamage: 100, weaponAccuracy: 0.9, critBonus: 0, critDamageBonus: 0, blockPierce: 0,
  flatDamageBonus: 0, equipmentWeight: 0, antiDodgeBonus: 0, antiCounterBonus: 0, ...o,
})
const defender = (o: Partial<DefenderSnapshot> = {}): DefenderSnapshot => ({
  agi: 0, rea: 0, end: 0, luck: 0, agr: 200, armor: 0, dodgeBonus: 0, antiCrit: 0, blockBonus: 0, armorWeight: 0,
  antiSkillLevel: 0, antiCounterDefense: 0, antiLuck: 0, minDamage: 5, maxDamage: 5, ...o,
})
const hits = (d: DefenderSnapshot, zoneArmor: number, n = 4000) =>
  Array.from({ length: n }, () => resolveZonalAttack(attacker(), d, { zone: 'CHEST', blockedZones: [], zoneArmor }))
const avg = (d: DefenderSnapshot, zoneArmor: number) => hits(d, zoneArmor).reduce((sum, r) => sum + r.finalDamage, 0) / 4000
/** Доля ударов, в которых броня сработала: брони больше удара, поэтому урон 0. */
const heldShare = (mastery?: number) => hits(defender({ defenseMastery: mastery }), 5000).filter(r => r.finalDamage === 0).length / 4000

describe('броня единицами и мастерство защиты', () => {
  it('броня только от вещей: выносливость брони не даёт (Дима 08.12)', () => {
    expect(BalanceConfig.strike.endArmor).toBe(0)
    expect(calcArmorFlat(34, 18)).toBe(34)
    expect(calcArmorFlat(0, 200)).toBe(0)
    expect(calcArmorFlat(-5, 0)).toBe(0)
  })
  it('шанс брони: 50% без мастерства, 90% с 250%, дальше не растёт', () => {
    expect(calcArmorChance()).toBeCloseTo(0.5)
    expect(calcArmorChance(1.25)).toBeCloseTo(0.7)
    expect(calcArmorChance(2.5)).toBeCloseTo(0.9)
    expect(calcArmorChance(9)).toBeCloseTo(0.9)
    expect(calcArmorChance(-3)).toBeCloseTo(0.5)
  })
  it('в ударах броня срабатывает с этим шансом', () => {
    expect(heldShare()).toBeGreaterThan(0.46); expect(heldShare()).toBeLessThan(0.54)
    expect(heldShare(2.5)).toBeGreaterThan(0.87); expect(heldShare(2.5)).toBeLessThan(0.93)
  })
  it('сработала — вычитается ровно броня зоны, мастерство её не умножает', () => {
    const bare = hits(defender(), 0).map(r => r.finalDamage)
    const strong = hits(defender({ defenseMastery: 9 }), 50)
    const held = strong.filter(r => r.logParts.some(l => l.includes('(броня 50)'))).map(r => r.finalDamage)
    const missed = strong.filter(r => r.logParts.some(l => l.includes('броня не сработала'))).map(r => r.finalDamage)
    const mean = (list: number[]) => list.reduce((a, b) => a + b, 0) / list.length
    expect(held.length + missed.length).toBe(strong.length)
    expect(mean(held) / mean(bare)).toBeCloseTo(0.5, 1)
    expect(mean(missed) / mean(bare)).toBeCloseTo(1, 1)
  })
  it('№287: без брони мастерство защиты не спасает', () => {
    expect(avg(defender({ defenseMastery: 2.5 }), 0) / avg(defender(), 0)).toBeCloseTo(1, 1)
  })
  it('мастерство защиты в журнал не попадает (Дима 24.12)', () => {
    for (const r of hits(defender({ defenseMastery: 2.5 }), 50, 200)) expect(r.logParts.join(' ')).not.toMatch(/мастерств/i)
  })
})

describe('броня вещи без своей зоны (15.11)', () => {
  it('кольцо и оружие делят броню поровну на 5 зон, нательная вещь — в свою зону', async () => {
    const { armorOfZone } = await import('../../modules/battles/zones')
    const list = [{ armor: 100, slot: 'RING' as const, spread: true }, { armor: 40, slot: 'CHEST' as const }, { armor: 50, slot: null, spread: true }]
    expect(armorOfZone(list, 'CHEST')).toBe(40 + 20 + 10)
    expect(armorOfZone(list, 'HEAD')).toBe(20 + 10)
  })
})
