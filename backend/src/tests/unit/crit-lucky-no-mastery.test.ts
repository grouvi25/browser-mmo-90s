import { describe, it, expect } from 'vitest'
import { resolveZonalAttack, type AttackerSnapshot, type DefenderSnapshot } from '../../modules/battles/battle.formulas'

// Дима 15.12: «когда проходит синий или красный удар, он идёт всегда от
// максимального урона на оружии или силе… кулачка и владейка не используется у
// критов. Это 100%» и «резать не нужно ничего». Крит и удачный: оружие по
// максимуму, сила целиком, без прибавки мастерства кулачного боя и исп. оружия.
const pure: AttackerSnapshot = {
  str: 100, acc: 0, agi: 60, rea: 0, luck: 60, agr: 60, end: 0, weaponSkillLevel: 0,
  minDamage: 10, maxDamage: 50, weaponAccuracy: 0.7, critBonus: 0, critDamageBonus: 0, blockPierce: 0,
  flatDamageBonus: 0, equipmentWeight: 0, antiDodgeBonus: 0, antiCounterBonus: 0,
  outgoingDamageMultiplier: 1,
}
// Без кулачки (обычный удар режет силу) и с мастерством оружия +50%.
const withMastery: AttackerSnapshot = { ...pure, strMastery: 0, outgoingDamageMultiplier: 1.5, damageMastery: 0.5 }
const defender: DefenderSnapshot = {
  agi: 3, rea: 0, end: 0, luck: 1, agr: 1, armor: 0, dodgeBonus: 0, antiCrit: 0, blockBonus: 0, armorWeight: 0,
  antiSkillLevel: 0, antiCounterDefense: 0, antiLuck: 0, minDamage: 5, maxDamage: 5,
}
const hit = (a: AttackerSnapshot, d: DefenderSnapshot = defender) =>
  resolveZonalAttack(a, d, { zone: 'CHEST', blockedZones: ['HEAD'], zoneArmor: 0 })

describe('синий и красный удар (Дима 15.12)', () => {
  it('крито-удачный: максимум оружия, полная сила, мастерство не меняет удар', () => {
    const base = hit(pure)
    expect(base.crit && base.lucky).toBe(true)
    // (50 оружие по максимуму + 100 силы × 1,5) × крит 1,5 = 300, каждый раз одинаково.
    expect(base.rawDamage).toBe(300)
    for (let i = 0; i < 30; i++) {
      const r = hit(withMastery)
      expect(r.crit && r.lucky).toBe(true)
      expect(r.rawDamage).toBe(base.rawDamage)
    }
  })

  it('обычный удар: разброс оружия, кулачка и мастерство считаются как раньше', () => {
    const tough = { ...defender, luck: 60, agr: 60 }
    const plain = Array.from({ length: 40 }, () => hit({ ...pure, luck: 0, agr: 0 }, tough))
    expect(plain.every(r => !r.crit && !r.lucky)).toBe(true)
    expect(new Set(plain.map(r => r.rawDamage)).size).toBeGreaterThan(1)
    const weak = hit({ ...withMastery, luck: 0, agr: 0, outgoingDamageMultiplier: 1, damageMastery: 0 }, tough)
    expect(weak.rawDamage).toBeLessThan(Math.min(...plain.map(r => r.rawDamage)))
  })
})
