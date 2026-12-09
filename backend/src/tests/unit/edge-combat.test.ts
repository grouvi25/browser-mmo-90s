/**
 * Перевес статов и оберегов (обращение №76, схема Димы и Nobody 10.11).
 * Равные статы — 50%, каждый стат разницы плавно сдвигает шанс, разница 50
 * статов убирает рандом. Обереги только защищают цель (уточнение Nobody 14.11):
 * перевес оберега цели режет шанс до нуля, перекрытый минусом оберег открывает дорогу статам.
 */
import { describe, expect, it } from 'vitest'
import { calcCounterAttack, calcCounterAttackChance, calcCritChance, calcHitChance, calcLuckyPierceChance, edgeChance, resolveZonalAttack } from '../../modules/battles/battle.formulas'
import { BalanceConfig } from '../../config/balance.config'

const atk = (o: Record<string, number> = {}) => ({ acc: 3, agi: 200, rea: 50, luck: 50, agr: 50, antiDodgeBonus: 0, antiCounterBonus: 0, weaponAccuracy: 0.7, critBonus: 0, blockPierce: 0, ...o })
const def = (o: Record<string, number> = {}) => ({ agi: 200, rea: 50, luck: 50, agr: 50, dodgeBonus: 0, antiCrit: 0, antiLuck: 0, ...o })

describe('перевес №76', () => {
  it('равные статы — 50%, 201 против 200 — 51%, разница 50 — без рандома', () => {
    expect(edgeChance(0, 0, 0.5).chance).toBe(0.5)
    expect(edgeChance(1, 0, 0.5).chance).toBeCloseTo(0.51)
    expect(edgeChance(40, 0, 0.5).chance).toBeCloseTo(0.9)
    expect(edgeChance(50, 0, 0.5)).toEqual({ chance: 1, decided: true })
    expect(edgeChance(-50, 0, 0.5)).toEqual({ chance: 0, decided: true })
  })

  it('попадание: без рандома — ловкостью или оберегом уворота (Nobody 14.11), оберег не главнее ловкости (16.11)', () => {
    expect(calcHitChance(atk({ agi: 100, dodgeCharmEdge: 2.5 }), def())).toBe(1)
    expect(calcHitChance(atk({ agi: 250 }), def())).toBe(1)
    // №130: минус-оберег уворота цели 300%, но у бьющего ловкость больше на 94 — попал.
    expect(calcHitChance(atk({ agi: 294, dodgeCharmEdge: -3 }), def())).toBe(1)
    // Минус цели перекрыл оберег, ловкость равна — без крита и удачного не попасть.
    expect(calcHitChance(atk({ agi: 200, dodgeCharmEdge: -3 }), def())).toBe(0)
    // Ловкость больше на 25 — половина пути до гарантии.
    expect(calcHitChance(atk({ agi: 225, dodgeCharmEdge: -3 }), def())).toBeCloseTo(0.25)
  })

  it('крит и удачный: минус бьющего, перекрывший оберег, ничего не гарантирует, дальше решает стат', () => {
    expect(calcCritChance(atk({ agr: 50, critBonus: 100 }), def({ agr: 50 }))).toBe(0.5)
    expect(calcCritChance(atk({ agr: 0, critBonus: 100 }), def({ agr: 50 }))).toBe(0)
    expect(calcLuckyPierceChance(atk({ luck: 50 }), def({ luck: 50, luckCharmEdge: 1.25 }))).toBeCloseTo(0.5)
  })

  it('пример Nobody 14.11: минус удачи 35000% против оберега 3500%, но удачи у цели на 1000 больше — удачного нет', () => {
    expect(calcLuckyPierceChance(atk({ luck: 500 }), def({ luck: 1500, luckCharmEdge: 35 - 350 }))).toBe(0)
    expect(calcLuckyPierceChance(atk({ luck: 1500 }), def({ luck: 500, luckCharmEdge: 35 - 350 }))).toBe(1)
    // И1 по И2 не попадает: ловкость 10 против 1000 и минус уворота 1000000% у цели.
    expect(calcHitChance(atk({ agi: 10, dodgeCharmEdge: 1 - 10000 }), def({ agi: 1000 }))).toBe(0)
  })

  it('попадание — ловкость против ловкости: 240 против 200 — 90%, точность оружия двигает шанс', () => {
    expect(calcHitChance(atk({ agi: 240 }), def())).toBeCloseTo(0.9)
    expect(calcHitChance(atk({ agi: 200, weaponAccuracy: 0.8 }), def())).toBeCloseTo(0.6)
  })

  it('крит — по агрессии, пробитие блока — по фарту, ответка — по реакции', () => {
    expect(calcCritChance(atk({ agr: 100 }), def({ agr: 50 }))).toBe(1)
    expect(calcCritChance(atk({ agr: 50 }), def({ agr: 50 }))).toBe(0.5)
    expect(calcLuckyPierceChance(atk({ luck: 100 }), def({ luck: 50 }))).toBe(1)
    // Блокер на обереге удачи: минус-оберег бьющего его перекрыл — дальше решает фарт (равный — 50%).
    expect(calcLuckyPierceChance(atk(), def({ luckCharmEdge: -2.5 }))).toBe(0.5)
    expect(calcLuckyPierceChance(atk(), def({ luckCharmEdge: 2.5 }))).toBe(0)
    // «Чтобы не получать ответ — на 50 реакции больше либо на 250% оберега ответа».
    expect(calcCounterAttackChance(def({ rea: 50 }), atk({ rea: 100 }))).toBe(0)
    expect(calcCounterAttackChance(def({ rea: 50 }), atk({ rea: 50, counterCharmEdge: 2.5 }))).toBe(0)
    expect(calcCounterAttackChance(def({ rea: 50 }), atk({ rea: 50 }))).toBe(0.5)
  })
})

describe('ровная пуха (Дима 15.11)', () => {
  it('удар до брони не слабее мин. урона оружия, даже без силы и с антимастерством', async () => {
    const { calcRawDamage } = await import('../../modules/battles/battle.formulas')
    const attacker = { str: 300, minDamage: 50, maxDamage: 50, weaponSkillLevel: 0, flatDamageBonus: 0, outgoingDamageMultiplier: 1, strMastery: 0 }
    // мастерства кулачки нет: сила считается как 5-10; огромное антимастерство режет навык
    for (let i = 0; i < 200; i++) expect(calcRawDamage(attacker, 999)).toBeGreaterThanOrEqual(50)
    expect(calcRawDamage({ ...attacker, outgoingDamageMultiplier: 0.1 }, 999)).toBe(50)
  })

  it('ответка при низкой реакции (Дима 05.12): порог старой формулы не отключает её', () => {
    // У Admin и Nobody реакция 2: при перевесе это равные статы, шанс 50%.
    expect(calcCounterAttackChance(def({ rea: 2 }), atk({ rea: 2 }))).toBe(0.5)
    expect(calcCounterAttack({ rea: 2 }, { rea: 2, luck: 5, antiCounterBonus: 0 }, 100, () => 0).triggered).toBe(true)
    expect(calcCounterAttack({ rea: 2 }, { rea: 2, luck: 5, antiCounterBonus: 0 }, 100, () => 0.99).triggered).toBe(false)
  })

  it('удачный, пробивший блок: ответка только с включённым counter.onPiercedBlock', () => {
    const attacker = {
      ...atk({ agi: 20, rea: 2, luck: 50, agr: 1 }), str: 50, end: 15, weaponSkillLevel: 10, minDamage: 50, maxDamage: 50,
      critDamageBonus: 0, flatDamageBonus: 0, equipmentWeight: 0,
    } as never
    const defender = { ...def({ agi: 20, rea: 2, luck: 0, agr: 1 }), end: 0, aluck: 0, antiSkillLevel: 0 } as never
    // rng 0: попал, удачный, ответка срабатывает; крит тоже 0 < шанса.
    const strike = () => resolveZonalAttack(attacker, defender, { zone: 'HEAD', blockedZones: ['HEAD'], zoneArmor: 0, rng: () => 0 })
    const C = BalanceConfig.counter as { onPiercedBlock: boolean; onHit: boolean }
    const saved = C.onPiercedBlock, savedHit = C.onHit
    try {
      C.onHit = false
      C.onPiercedBlock = false
      const off = strike()
      expect(off.blockPierced).toBe(true)
      expect(off.counterDamage).toBe(0)
      C.onPiercedBlock = true
      const on = strike()
      expect(on.blockPierced).toBe(true)
      expect(on.finalDamage).toBeGreaterThan(0)
      expect(on.counterDamage).toBeGreaterThan(0)
    } finally {
      C.onPiercedBlock = saved
      C.onHit = savedHit
    }
  })

  it('Дима 09.12: ответка при любом попадании, на уворот — нет', () => {
    const attacker = {
      ...atk({ agi: 20, rea: 2, luck: 0, agr: 1 }), str: 50, end: 15, weaponSkillLevel: 10, minDamage: 50, maxDamage: 50,
      critDamageBonus: 0, flatDamageBonus: 0, equipmentWeight: 0,
    } as never
    const defender = { ...def({ agi: 20, rea: 2, luck: 0, agr: 1 }), end: 0, aluck: 0, antiSkillLevel: 0 } as never
    expect(BalanceConfig.counter.onHit).toBe(true)
    // rng 0: попал в открытую зону, ответка срабатывает и пишется в строку удара.
    const hit = resolveZonalAttack(attacker, defender, { zone: 'HEAD', blockedZones: [], zoneArmor: 0, rng: () => 0 })
    expect(hit.hit && !hit.block && !hit.dodge).toBe(true)
    expect(hit.counterDamage).toBeGreaterThan(0)
    expect(hit.logParts.at(-1)).toMatch(/ \+ ответка \d+$/)
    // rng 0.99: уворот — ответа нет.
    const miss = resolveZonalAttack(attacker, defender, { zone: 'HEAD', blockedZones: [], zoneArmor: 0, rng: () => 0.99 })
    expect(miss.hit).toBe(false)
    expect(miss.counterDamage).toBe(0)
  })
})
