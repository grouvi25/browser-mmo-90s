import { beforeAll, describe, expect, it } from 'vitest'
import { resolveZonalAttack, type AttackerSnapshot, type DefenderSnapshot } from '../../modules/battles/battle.formulas'
import { EMPTY_GEAR, type GearBonuses } from '../../modules/items/gear-bonuses'

// Дима 16.12: «проверить нужно в бою разные характеристики». Каждая строка — одна
// характеристика: что она меняет и куда. Случайность настоящая, выборка большая.
type Service = typeof import('../../modules/battles/battles.service')
let service: Service
beforeAll(async () => {
  process.env.JWT_SECRET ??= 'unit_test_secret_32_chars_minimum_here'
  process.env.DATABASE_URL ??= 'postgresql://x:x@localhost:5432/x'
  process.env.REDIS_URL ??= 'redis://localhost:6379'
  service = await import('../../modules/battles/battles.service')
}, 60_000)

const A: AttackerSnapshot = {
  str: 50, acc: 0, agi: 50, rea: 50, luck: 50, agr: 50, end: 0, weaponSkillLevel: 0, minDamage: 80, maxDamage: 120,
  weaponAccuracy: 0.7, critBonus: 0, critDamageBonus: 0, blockPierce: 0, flatDamageBonus: 0, equipmentWeight: 0,
  antiDodgeBonus: 0, antiCounterBonus: 0, outgoingDamageMultiplier: 1,
}
const D: DefenderSnapshot = {
  agi: 50, rea: 50, end: 0, luck: 50, agr: 50, armor: 0, dodgeBonus: 0, antiCrit: 0, blockBonus: 0, armorWeight: 0,
  antiSkillLevel: 0, antiCounterDefense: 0, antiLuck: 0, minDamage: 5, maxDamage: 5,
}
const N = 4000
function run(a: Partial<AttackerSnapshot> = {}, d: Partial<DefenderSnapshot> = {}, o: { block?: boolean; armor?: number } = {}) {
  let hit = 0, crit = 0, lucky = 0, pierced = 0, counter = 0, damage = 0, landed = 0
  for (let i = 0; i < N; i++) {
    const r = resolveZonalAttack({ ...A, ...a }, { ...D, ...d }, { zone: 'CHEST', blockedZones: o.block ? ['CHEST'] : [], zoneArmor: o.armor ?? 0 })
    if (r.hit) hit++
    if (r.crit) crit++
    if (r.lucky) lucky++
    if (r.blockPierced) pierced++
    if (r.counterDamage > 0) counter++
    if (r.hit && !r.block) { landed++; damage += r.finalDamage }
  }
  return { hit: hit / N, crit: crit / Math.max(1, landed), lucky: lucky / Math.max(1, hit), pierced: pierced / Math.max(1, hit), counter: counter / Math.max(1, hit), damage: damage / Math.max(1, landed) }
}

describe('характеристики в бою: каждая меняет своё', () => {
  it('ловкость решает попадание: +50 — всегда, −50 — никогда', () => {
    expect(run().hit).toBeCloseTo(0.5, 1)
    expect(run({ agi: 100 }).hit).toBe(1)
    expect(run({ agi: 0 }).hit).toBe(0)
  })
  it('агрессия решает крит, антикрит 250% его закрывает', () => {
    const hits = { agi: 100 }
    expect(run({ ...hits, agr: 100 }).crit).toBe(1)
    expect(run({ ...hits, agr: 0 }).crit).toBe(0)
    expect(run({ ...hits, agr: 100 }, { critCharmEdge: 2.5 }).crit).toBe(0)
  })
  it('фарт пробивает блок, оберег удачи 250% его держит', () => {
    const hits = { agi: 100 }
    expect(run({ ...hits, luck: 100 }, {}, { block: true }).pierced).toBe(1)
    expect(run({ ...hits, luck: 0 }, {}, { block: true }).pierced).toBe(0)
    expect(run({ ...hits, luck: 100 }, { luckCharmEdge: 2.5 }, { block: true }).pierced).toBe(0)
  })
  it('реакция решает ответку, оберег ответа 250% её гасит', () => {
    const hits = { agi: 100 }
    expect(run(hits, { rea: 100 }).counter).toBe(1)
    expect(run(hits, { rea: 0 }).counter).toBe(0)
    expect(run({ ...hits, counterCharmEdge: 2.5 }, { rea: 100 }).counter).toBe(0)
  })
  it('сила, мастерство, броня и мастерство защиты меняют урон', () => {
    const grey = { agi: 100, agr: 0, luck: 0 }
    const base = run(grey).damage
    expect(run({ ...grey, str: 150 }).damage).toBeGreaterThan(base * 1.5)
    expect(run({ ...grey, strMastery: 0 }).damage).toBeLessThan(base)
    expect(run({ ...grey, outgoingDamageMultiplier: 2, damageMastery: 1 }).damage).toBeGreaterThan(base * 1.8)
    // Броня срабатывает в половине ударов, с 250% мастерства защиты в 90% (Дима 24.12).
    expect(run(grey, {}, { armor: 100 }).damage).toBeLessThan(base - 40)
    expect(run(grey, { defenseMastery: 2.5 }, { armor: 100 }).damage).toBeLessThan(base - 80)
    expect(run(grey, { defenseMastery: 2.5 }).damage).toBeGreaterThan(base * 0.95)
    expect(run(grey, { incomingDamageMultiplier: 0.5 }).damage).toBeLessThan(base * 0.6)
    expect(run(grey, { incomingDamageMultiplier: 0 }).damage).toBe(0)
  })
})

describe('красный = серый × 1,5, синий не слабее серого (Дима 16.12)', () => {
  const builds: [string, Partial<AttackerSnapshot>][] = [
    ['бита, мастерство оружия 100%, кулачки нет', { str: 43, weaponSkillLevel: 5, minDamage: 200, maxDamage: 400, outgoingDamageMultiplier: 2.1, strMastery: 0, damageMastery: 1 }],
    ['автомат, кулачка 300%', { str: 224, weaponSkillLevel: 15, minDamage: 133, maxDamage: 133, strMastery: 3, damageMastery: 0 }],
    ['пистолет 0–80, кулачка 300%', { str: 262, weaponSkillLevel: 20, minDamage: 0, maxDamage: 80, strMastery: 3, damageMastery: 0 }],
    ['без мастерств', { str: 224, minDamage: 133, maxDamage: 133, strMastery: 0, damageMastery: 0 }],
  ]
  it.each(builds)('%s', (_name, build) => {
    const hits = { ...build, agi: 100 }
    const grey = run({ ...hits, agr: 0, luck: 0 }).damage
    const blue = run({ ...hits, agr: 0, luck: 100 }).damage
    const red = run({ ...hits, agr: 100, luck: 0 }).damage
    expect(blue).toBeGreaterThanOrEqual(grey * 0.98)
    expect(red).toBeGreaterThanOrEqual(grey * 1.5 * 0.98)
    expect(red / blue).toBeCloseTo(1.5, 1)
  })
})

describe('минусы игрока работают и против бота (№284)', () => {
  const stats = { str: 10, agi: 60, rea: 5, acc: 5, end: 5, luck: 4, agr: 5 }
  const gun = { weapon: { minDamage: 100, maxDamage: 200, accuracy: 0.78, maxRange: 5 } }
  const knife = { weapon: { minDamage: 100, maxDamage: 200, accuracy: 0.78, maxRange: 1 } }
  const gear = (o: { minus?: Partial<GearBonuses['minus']>; minusMastery?: Partial<GearBonuses['minusMastery']> }): GearBonuses =>
    ({ ...EMPTY_GEAR, minus: { ...EMPTY_GEAR.minus, ...o.minus }, minusMastery: { ...EMPTY_GEAR.minusMastery, ...o.minusMastery } })
  const shots = (equip: Record<string, unknown>, g?: GearBonuses) => {
    const bot = service.buildBotAttackerSnapshot(stats, equip, g)
    return Array.from({ length: 1500 }, () => resolveZonalAttack(bot, { ...D, agi: 5 }, { zone: 'CHEST', blockedZones: [], zoneArmor: 0 }).hit).filter(Boolean).length / 1500
  }
  it('антиметкость 280%: бот со стволом не попадает, с ножом — как раньше', () => {
    expect(shots(gun)).toBe(1)
    expect(shots(gun, gear({ minusMastery: { accuracy: 2.8 } }))).toBe(0)
    expect(shots(gun, gear({ minusMastery: { accuracy: 1.25 } }))).toBeCloseTo(0.5, 1)
    expect(shots(knife, gear({ minusMastery: { accuracy: 2.8 } }))).toBe(1)
  })
  it('минус-оберег уворота сбивает попадание бота при равной ловкости', () => {
    const bot = (g?: GearBonuses) => service.buildBotAttackerSnapshot({ ...stats, agi: 50 }, knife, g)
    const rate = (g?: GearBonuses) => Array.from({ length: 1500 }, () => resolveZonalAttack(bot(g), D, { zone: 'CHEST', blockedZones: [], zoneArmor: 0 }).hit).filter(Boolean).length / 1500
    expect(rate()).toBeGreaterThan(0.5)
    expect(rate(gear({ minus: { antiDodge: 2.5 } }))).toBe(0)
  })
  it('минус-оберег крита открывает уворот ловкого бота', () => {
    const rate = (g?: GearBonuses) => Array.from({ length: 3000 }, () => resolveZonalAttack({ ...A, agi: 0, agr: 60 }, service.buildBotDefenderSnapshot(stats, 10, g), { zone: 'CHEST', blockedZones: [], zoneArmor: 0 }).hit).filter(Boolean).length / 3000
    expect(rate()).toBe(0)
    expect(rate(gear({ minus: { antiCrit: 1 } }))).toBeCloseTo(0.33, 1)
  })
})
