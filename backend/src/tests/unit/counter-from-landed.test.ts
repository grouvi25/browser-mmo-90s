import { describe, it, expect } from 'vitest'
import { resolveZonalAttack, type AttackerSnapshot, type DefenderSnapshot } from '../../modules/battles/battle.formulas'
import { BalanceConfig } from '../../config/balance.config'

// №283 (Monnarhh, Дима 15.12): удар ушёл в ноль, а ответка летела в полную силу
// удара и убивала бьющего. При попадании и пробитии ответка — от фактического
// урона; ноль урона — ответа нет. Блок отвечает от полной силы, как раньше.
const attacker: AttackerSnapshot = {
  str: 100, acc: 0, agi: 1, rea: 1, luck: 0, agr: 0, end: 0, weaponSkillLevel: 0,
  minDamage: 300, maxDamage: 300, weaponAccuracy: 0.99, critBonus: 0, critDamageBonus: 0, blockPierce: 0,
  flatDamageBonus: 0, equipmentWeight: 0, antiDodgeBonus: 0, antiCounterBonus: 0, outgoingDamageMultiplier: 1,
}
// Реакция с большим перевесом: ответка почти всегда.
const defender: DefenderSnapshot = {
  agi: 1, rea: 200, end: 0, luck: 0, agr: 50, armor: 0, dodgeBonus: 0, antiCrit: 0, blockBonus: 0, armorWeight: 0,
  antiSkillLevel: 0, antiCounterDefense: 0, antiLuck: 0, minDamage: 5, maxDamage: 5,
}
const ratio = Math.min(BalanceConfig.counter.incomingDamageCap, BalanceConfig.counter.incomingBase + defender.rea * BalanceConfig.counter.reactionDamageBonus)
const many = (f: () => ReturnType<typeof resolveZonalAttack>) => Array.from({ length: 200 }, f)
/** Удары, в которых броня сработала (с 24.12 срабатывает не каждый раз). */
const armorHeld = (r: ReturnType<typeof resolveZonalAttack>) => r.hit && /\(броня \d/.test(r.logParts.join(' '))

describe('ответка от фактического урона (№283)', () => {
  it('удар ушёл в ноль (защита 100%) — ответки нет', () => {
    const hits = many(() => resolveZonalAttack(attacker, { ...defender, incomingDamageMultiplier: 0 }, { zone: 'CHEST', blockedZones: [], zoneArmor: 0 }))
      .filter(r => r.hit)
    expect(hits.length).toBeGreaterThan(0)
    for (const r of hits) {
      expect(r.finalDamage).toBe(0)
      expect(r.counterDamage).toBe(0)
    }
  })

  it('удар в броню больше удара — ответки нет', () => {
    const held = many(() => resolveZonalAttack(attacker, defender, { zone: 'CHEST', blockedZones: [], zoneArmor: 5000 })).filter(armorHeld)
    expect(held.length).toBeGreaterThan(0)
    for (const r of held) {
      expect(r.counterDamage).toBe(0)
    }
  })

  it('удар прошёл — ответка от нанесённого, а не от полной силы', () => {
    const hits = many(() => resolveZonalAttack(attacker, defender, { zone: 'CHEST', blockedZones: [], zoneArmor: 400 }))
      .filter(r => armorHeld(r) && r.counterDamage > 0)
    expect(hits.length).toBeGreaterThan(0)
    for (const r of hits) {
      expect(r.counterDamage).toBeLessThanOrEqual(Math.ceil((r.finalDamage * ratio) / 5) * 5 + 5)
      expect(r.counterDamage).toBeLessThan(r.rawDamage * ratio)
    }
  })

  it('блок отвечает от полной силы удара, как раньше', () => {
    const blocked = many(() => resolveZonalAttack(attacker, { ...defender, incomingDamageMultiplier: 0 }, { zone: 'CHEST', blockedZones: ['CHEST', 'CHEST'], zoneArmor: 5000 }))
      .filter(r => r.block && r.counterDamage > 0)
    expect(blocked.length).toBeGreaterThan(0)
  })

  it('удар бота по игроку: ответка до перевода 0,35 в HP игрока', () => {
    const hits = many(() => resolveZonalAttack(attacker, { ...defender, hpDamageScale: 0.35 }, { zone: 'CHEST', blockedZones: [], zoneArmor: 0 }))
      .filter(r => r.hit && r.counterDamage > 0)
    expect(hits.length).toBeGreaterThan(0)
    for (const r of hits) expect(r.counterDamage).toBeGreaterThan(r.finalDamage * ratio)
  })
})
