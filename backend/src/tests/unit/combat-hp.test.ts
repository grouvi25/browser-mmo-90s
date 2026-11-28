import { describe, expect, it } from 'vitest'
import { attackDamageHp, catalogPointsToHp, companionDamageHp, roundDamage } from '../../modules/battles/combat-hp'
import { calcCounterAttack } from '../../modules/battles/battle.formulas'

describe('урон в HP', () => {
  // 27.11: «резка 0,35» убрана, атака и броня идут в HP один к одному.
  it('переводит атаку и броню в HP один к одному', () => {
    expect(catalogPointsToHp(5)).toBe(5)
    expect(catalogPointsToHp(0.5)).toBe(0.5)
    expect(attackDamageHp(100, 20, 1, 1, 1)).toBe(80)
    expect(attackDamageHp(22, 2, 1, 1, 1)).toBe(20)
    // 181 − 1 = 180 — уже кратно 5.
    expect(attackDamageHp(181, 1, 1, 1, 1)).toBe(180)
  })

  // 28.11, Дима: «1 в конце быть не может, кратно 5 — или 5, или 0».
  it('урон удара всегда кратен 5: до ближайшего, половина вверх', () => {
    expect(attackDamageHp(22, 2, 0.9, 0.5, 1)).toBe(10) // 9 → 10
    expect(attackDamageHp(232, 1, 1, 1, 1)).toBe(230) // 231 → 230
    expect(attackDamageHp(23.5, 1, 1, 1, 1)).toBe(25) // 22,5 → 25
    expect(attackDamageHp(24.4, 2, 1, 1, 1)).toBe(20) // 22,4 → 20
    for (let raw = 1; raw <= 400; raw += 0.37) {
      expect(attackDamageHp(raw + 7, 7, 1.03, 0.91, 1) % 5).toBe(0)
    }
  })

  it('слабый удар сквозь броню — 0, а не 1; ноль защиты — ноль урона', () => {
    expect(attackDamageHp(20, 20, 1, 1, 1)).toBe(0)
    expect(attackDamageHp(20, 19, 1, 0, 1)).toBe(0)
    expect(attackDamageHp(20, 19.5, 1, 0.1, 1)).toBe(0) // 0,05 → 0
    expect(attackDamageHp(21, 18.5, 1, 1, 1)).toBe(5) // 2,5 → 5
  })

  it('питомцы и ответка тоже кратны 5', () => {
    expect(companionDamageHp(10, 20)).toBe(5) // 10 − 7 = 3 → 5
    expect(companionDamageHp(10, 30)).toBe(0)
    expect(roundDamage(7.4)).toBe(5)
    expect(roundDamage(7.5)).toBe(10)
    const counter = calcCounterAttack({ rea: 60 }, { rea: 0, luck: 0, antiCounterBonus: 0 }, 47, () => 0)
    expect(counter.triggered).toBe(true)
    expect(counter.damage % 5).toBe(0)
    expect(counter.damage).toBeGreaterThanOrEqual(5)
  })
})
