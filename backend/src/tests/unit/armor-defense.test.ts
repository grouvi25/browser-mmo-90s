import { describe, it, expect } from 'vitest'
import { BalanceConfig } from '../../config/balance.config'
import { calcArmorFlat, calcDefenseSoak, resolveZonalAttack, type AttackerSnapshot, type DefenderSnapshot } from '../../modules/battles/battle.formulas'

// Дима 15.11: броня единицами вычитается из удара. 23.12 (№287): мастерство защиты
// гасит удар не больше, чем броня зоны, и без брони не спасает.
const attacker = (o: Partial<AttackerSnapshot> = {}): AttackerSnapshot => ({
  str: 0, acc: 10, agi: 200, rea: 5, luck: 0, agr: 0, end: 5, weaponSkillLevel: 0,
  minDamage: 100, maxDamage: 100, weaponAccuracy: 0.9, critBonus: 0, critDamageBonus: 0, blockPierce: 0,
  flatDamageBonus: 0, equipmentWeight: 0, antiDodgeBonus: 0, antiCounterBonus: 0, ...o,
})
const defender = (o: Partial<DefenderSnapshot> = {}): DefenderSnapshot => ({
  agi: 0, rea: 0, end: 0, luck: 0, agr: 200, armor: 0, dodgeBonus: 0, antiCrit: 0, blockBonus: 0, armorWeight: 0,
  antiSkillLevel: 0, antiCounterDefense: 0, antiLuck: 0, minDamage: 5, maxDamage: 5, ...o,
})
const avg = (d: DefenderSnapshot, zoneArmor: number) => {
  let sum = 0
  for (let i = 0; i < 400; i++) sum += resolveZonalAttack(attacker(), d, { zone: 'CHEST', blockedZones: [], zoneArmor }).finalDamage
  return sum / 400
}

describe('броня единицами и мастерство защиты', () => {
  it('броня только от вещей: выносливость брони не даёт (Дима 08.12)', () => {
    expect(BalanceConfig.strike.endArmor).toBe(0)
    expect(calcArmorFlat(34, 18)).toBe(34)
    expect(calcArmorFlat(0, 200)).toBe(0)
    expect(calcArmorFlat(-5, 0)).toBe(0)
  })
  it('больше брони — меньше урона, броня больше удара — урон 0', () => {
    const none = avg(defender(), 0), some = avg(defender(), 50)
    expect(some).toBeLessThan(none * 0.6)
    expect(avg(defender(), 5000)).toBe(0)
  })
  it('без брони мастерство защиты не спасает, даже 250% (№287)', () => {
    const bare = avg(defender(), 0)
    expect(avg(defender({ defenseShare: 1 }), 0)).toBeGreaterThan(bare * 0.95)
    expect(avg(defender({ defenseShare: 1 }), 0)).toBeLessThan(bare * 1.05)
  })
  it('с бронёй гасит свою долю, но не больше самой брони', () => {
    expect(calcDefenseSoak(155, 0, 1)).toBe(0)
    expect(calcDefenseSoak(155, 40, 1)).toBe(40)
    expect(calcDefenseSoak(155, 40, 0.5)).toBe(20)
    expect(calcDefenseSoak(155, 150, 1)).toBe(5)
    expect(calcDefenseSoak(100, 150, 1)).toBe(0)
    // Без мастерства броня работает как раньше: 155 − 150 = 5.
    expect(calcDefenseSoak(155, 150)).toBe(0)
    expect(avg(defender({ defenseShare: 1 }), 30)).toBeLessThan(avg(defender(), 30))
  })
  it('новое правило нигде не сильнее старого', () => {
    for (const raw of [50, 155, 400]) for (const armor of [0, 20, 150, 300]) for (const share of [0, 0.3, 1]) {
      const old = Math.max(0, raw - armor) * (1 - share)
      expect(Math.max(0, raw - armor) - calcDefenseSoak(raw, armor, share)).toBeGreaterThanOrEqual(old - 1e-9)
    }
  })
  it('сопротивление свитком (множитель) работает и без брони', () => {
    expect(avg(defender({ incomingDamageMultiplier: 0 }), 0)).toBe(0)
    const half = avg(defender({ incomingDamageMultiplier: 0.5 }), 0), full = avg(defender(), 0)
    expect(half).toBeGreaterThan(full * 0.4)
    expect(half).toBeLessThan(full * 0.6)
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
