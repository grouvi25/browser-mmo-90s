import { describe, it, expect } from 'vitest'
import { resolveZonalAttack, type AttackerSnapshot, type DefenderSnapshot } from '../../modules/battles/battle.formulas'

// Дима 14–15.12: на крите и удачном «резать не нужно ничего, пусть будут удары
// те, которые по статам». Без мастерства кулачного боя сила в обычном ударе
// режется до 5…10, а крит и удачный бьют полной силой. Прибавки к урону
// (мастерство оружия и прочее) остаются как у обычного удара.
const full: AttackerSnapshot = {
  str: 100, acc: 0, agi: 60, rea: 0, luck: 60, agr: 60, end: 0, weaponSkillLevel: 0,
  minDamage: 10, maxDamage: 10, weaponAccuracy: 0.7, critBonus: 0, critDamageBonus: 0, blockPierce: 0,
  flatDamageBonus: 0, equipmentWeight: 0, antiDodgeBonus: 0, antiCounterBonus: 0,
  outgoingDamageMultiplier: 1.5, strMastery: 2.5,
}
// Без кулачки: обычный удар режет силу, крит — нет.
const noFist: AttackerSnapshot = { ...full, strMastery: 0 }
const defender: DefenderSnapshot = {
  agi: 3, rea: 0, end: 0, luck: 1, agr: 1, armor: 0, dodgeBonus: 0, antiCrit: 0, blockBonus: 0, armorWeight: 0,
  antiSkillLevel: 0, antiCounterDefense: 0, antiLuck: 0, minDamage: 5, maxDamage: 5,
}
const hit = (a: AttackerSnapshot, d: DefenderSnapshot = defender) =>
  resolveZonalAttack(a, d, { zone: 'CHEST', blockedZones: ['HEAD'], zoneArmor: 0 })

describe('крит и удачный бьют полной силой (Дима 14–15.12)', () => {
  it('крито-удачный без кулачки — как с кулачкой, прибавка за оружие сохраняется', () => {
    const base = hit(full)
    expect(base.crit && base.lucky).toBe(true)
    for (let i = 0; i < 30; i++) {
      const r = hit(noFist)
      expect(r.crit && r.lucky).toBe(true)
      expect(r.rawDamage).toBe(base.rawDamage)
    }
    // Множитель 1,5 (мастерство оружия) остался: без него удар был бы втрое слабее по оружию и силе.
    const plainMult = hit({ ...full, outgoingDamageMultiplier: 1 })
    expect(base.rawDamage).toBeGreaterThan(plainMult.rawDamage)
  })

  it('обычный удар без кулачки по-прежнему режет силу', () => {
    const tough = { ...defender, luck: 60, agr: 60 }
    const weak = hit({ ...noFist, luck: 0, agr: 0 }, tough)
    const strong = hit({ ...full, luck: 0, agr: 0 }, tough)
    expect(weak.crit || weak.lucky || strong.crit || strong.lucky).toBe(false)
    expect(weak.rawDamage).toBeLessThan(strong.rawDamage)
  })
})
