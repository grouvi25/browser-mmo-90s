import type { BodyZone, WeaponType as PrismaWeaponType } from '@prisma/client'
import { calcWeaponSkillExp } from '../stats/stats.formulas'
import { BalanceConfig } from '../../config/balance.config'
import { clamp } from '../../shared/utils/clamp'
import { randomFloat } from '../../shared/utils/random'
import { DAMAGE_STEP, attackDamageHp, roundDamage } from './combat-hp'

// Types for battle formula inputs
export interface AttackerSnapshot {
  str: number; acc: number; agi: number; rea: number; luck: number; agr: number; end: number
  weaponSkillLevel: number       // Raw skill level
  /** Двуручное в руках (автомат, винтовка, снайперка, пулемёт): за ход один удар — им. */
  twoHanded?: boolean
  effectiveSkillLevel?: number   // After anti-mastery reduction (calculated if not provided)
  minDamage: number; maxDamage: number
  weaponAccuracy: number
  critBonus: number; critDamageBonus: number
  blockPierce: number
  flatDamageBonus: number
  /** Свиток прорыва: прибавка к множителю урона на первое попадание. */
  nextHitBonus?: number
  equipmentWeight: number        // Sum of all equipped items weight (for initiative penalty)
  // Oberegs (оберег уворота) — снижает шанс уворота у цели
  antiDodgeBonus: number         // From item modifiers (Apeha: оберег уворота)
  antiCounterBonus: number
  /** Оберег уворота за вычетом минус-оберега цели, со знаком (№76: перевес решает). */
  dodgeCharmEdge?: number
  /** Оберег ответа за вычетом минус-оберега цели, со знаком. */
  counterCharmEdge?: number
  outgoingDamageMultiplier?: number       // Снижает шанс ответки у цели
  /** Меткость стрелка за вычетом антиметкости цели, со знаком; только у стрелкового (№95). */
  rangedAccEdge?: number
  /** Мастерство, от которого зависит сила (доли, 2.5 = 250%). Нет — сила целиком (боты). */
  strMastery?: number
  /**
   * Прибавка мастерства кулачного боя или исп. оружия внутри outgoingDamageMultiplier.
   * Крит и удачный (Дима 15.12) бьют без неё: «кулачка и владейка не используется у критов».
   */
  damageMastery?: number
}

export interface DefenderSnapshot {
  agi: number; rea: number; end: number; luck: number
  agr?: number                   // агрессия защитника гасит крит (книга: интуиция защитника)
  /** Антифарт блокера (Nobody 14.11): очки, 1 очко = 1% удержать блок. */
  aluck?: number
  level?: number                 // боевой уровень защитника: от него зависит вес брони
  armor: number
  dodgeBonus: number; antiCrit: number; blockBonus: number
  /** Свиток отражения: доля полученного урона, которая уходит бьющему. */
  reflectShare?: number
  armorWeight: number
  antiSkillLevel: number
  antiCounterDefense: number
  antiLuck: number
  /** Оберег удачи за вычетом минус-оберега бьющего, со знаком (№76). */
  luckCharmEdge?: number
  /** Оберег крита за вычетом минус-оберега бьющего, со знаком. */
  critCharmEdge?: number
  /** Общий срез входящего урона (свитки сопротивления). Мастерство защиты сюда не входит. */
  incomingDamageMultiplier?: number
  /**
   * Мастерство защиты, 0..1 (1 = 250% и выше). Гасит долю удара, но не больше, чем
   * держит броня зоны: без брони не спасает (обращение №287, 23.12).
   */
  defenseShare?: number
  /**
   * Перевод удара в HP цели, не защита: удар бота по игроку режется 0,35 (27.11).
   * Ответка считается от урона до этого перевода (№283, Дима 15.12).
   */
  hpDamageScale?: number
  /** Травма v8 (лёгкая −5%, средняя −10%) режет шанс уворота. */
  injuryDodgeMultiplier?: number
  // Базовый урон защитника (для ответки)
  minDamage: number; maxDamage: number
}

// ---------------------------------------------------------------
// Counter-attack result (ответный удар, Apeha mechanic)
// ---------------------------------------------------------------
export interface CounterAttackResult {
  triggered: boolean
  damage: number
  logParts: string[]
}

export interface AttackResult {
  hit: boolean        // false = уворот (не промах!)
  dodge: boolean
  block: boolean
  crit: boolean
  lucky: boolean      // удачный удар (пробивает броню)
  rawDamage: number
  finalDamage: number
  counterDamage: number  // ответка при блоке с REA (50% атаки защитника)
  logParts: string[]
}

const B = BalanceConfig

// ---------------------------------------------------------------
// Effective weapon skill (applies anti-mastery — ТЗ раздел 10, 18.7)
// effectiveWeaponSkill = max(0, attackerWSK - defenderAntiSkill Г— 0.5)
// ---------------------------------------------------------------
export function calcEffectiveWeaponSkill(
  attackerSkillLevel: number,
  defenderAntiSkillLevel: number
): number {
  const raw = attackerSkillLevel - defenderAntiSkillLevel * B.weaponSkill.antiSkillReductionPerLevel
  return Math.max(0, raw)
}

// ---------------------------------------------------------------
// Initiative (ТЗ раздел 17.3)
// initiative = REA Г— 1.2 + AGI Г— 0.6 + WSK Г— 0.3 - equipmentWeight Г— 0.25 + rand(-5,5)
// ---------------------------------------------------------------
export function calcInitiative(
  rea: number,
  agi: number,
  weaponSkill: number,
  equipmentWeight: number
): number {
  const C = B.initiative
  const base =
    rea * C.reaMultiplier +
    agi * C.agiMultiplier +
    weaponSkill * C.wskMultiplier -
    equipmentWeight * C.weightPenalty +
    randomFloat(-C.randomRange, C.randomRange)
  return Math.max(C.min, base)
}

// ---------------------------------------------------------------
// Удар по книге заказчика («Ревизия 2», раздел «Урон одного удара»).
// В книге четыре характеристики, в игре семь. Соответствие:
//   ловкость атакующего (Aа) — меткость: она и отвечает за попадание;
//   интуиция (I) — агрессия: она и раньше отвечала за крит;
//   сила, ловкость защитника и выносливость — как в книге.
// Обереги, точность оружия, хмель и бар остаются поправками к шансам,
// блоки, удачный удар и ответка — механики игры поверх книги.
// ---------------------------------------------------------------

// Перекос характеристик двух сторон: (a − b) / (a + b + 20).
function statEdge(a: number, b: number): number {
  return (a - b) / (Math.max(0, a) + Math.max(0, b) + B.strike.statSoftener)
}

// ---------------------------------------------------------------
// Перевес (обращение №76, схема Димы и Nobody 10.11, уточнение Nobody 14.11).
// statDiff и charmDiff — в пользу того, чей шанс считаем.
// Обереги только защищают: если оберег цели больше минуса бьющего, шанс
// режется (перевес 250% — никогда). Если минус перекрыл оберег, сам по себе он
// ничего не гарантирует: дальше решают статы — перевес 50 даёт «всегда» или
// «никогда», меньше — рандом пропорционально разнице. Пример Nobody: минус удачи
// 35000% против оберега 3500%, но удачи у цели на 1000 больше — удачного нет.
// ---------------------------------------------------------------
export function edgeChance(statDiff: number, charmDiff: number, mid: number): { chance: number; decided: boolean } {
  const E = B.edge
  const statDecided = Math.abs(statDiff) >= E.statGap
  const stat = statDiff >= E.statGap ? 1 : statDiff <= -E.statGap ? 0 : clamp(mid + statDiff / (2 * E.statGap), 0, 1)
  const charmCap = charmDiff >= 0 ? 1 : clamp(1 + charmDiff / E.charmGap, 0, 1)
  const chance = Math.min(stat, charmCap)
  return { chance, decided: charmCap === 0 || (statDecided && charmCap >= stat) }
}

/** Попадание (Nobody 14.11, уточнение 16.11 по №130): условия проверяются все,
 *  оберег не главнее ловкости. Попал без рандома, если оберег уворота бьющего
 *  перекрыл минус цели на 250% ИЛИ ловкость больше на 50. Минус-оберег цели гасит
 *  только оберег бьющего: снимает базовые 50%, но перевес ловкости всё равно
 *  ведёт к попаданию. Не попал — дальше крит и удачный сквозь уворот (resolveZonalAttack).
 *  Крит, удачный и ответка считаются через edgeChance, там оберег только защищает. */
export function hitEdgeChance(statDiff: number, charmDiff: number, mid: number): { chance: number; decided: boolean } {
  const E = B.edge
  if (charmDiff >= E.charmGap || statDiff >= E.statGap) return { chance: 1, decided: true }
  if (statDiff <= -E.statGap) return { chance: 0, decided: true }
  const charm = Math.max(charmDiff, -E.charmGap)
  const chance = clamp(mid + statDiff / (2 * E.statGap) + charm / (2 * E.charmGap), 0, 1)
  // Минус цели перекрыл оберег, а ловкости не больше — попасть можно только критом или удачным.
  return { chance, decided: chance === 0 && charm === -E.charmGap }
}

// ---------------------------------------------------------------
// Уворот: CLAMP(0,05 + 0,25 × (Aз − Aа)/(Aз + Aа + 20); 0,01; 0,35).
// Обереги уворота у защитника прибавляют, у атакующего — отнимают;
// точность оружия сверх обычной (0,7) тоже отнимает, хмель — прибавляет.
// ---------------------------------------------------------------
export function calcDodgeChance(
  defender: Pick<DefenderSnapshot, 'agi' | 'dodgeBonus'> & Partial<Pick<DefenderSnapshot, 'injuryDodgeMultiplier'>>,
  attacker: Pick<AttackerSnapshot, 'acc' | 'antiDodgeBonus' | 'weaponAccuracy'> & Partial<Pick<AttackerSnapshot, 'agi' | 'dodgeCharmEdge' | 'rangedAccEdge'>>
): number {
  return baseDodgeChance(defender, attacker) * (defender.injuryDodgeMultiplier ?? 1)
}

function baseDodgeChance(
  defender: Pick<DefenderSnapshot, 'agi' | 'dodgeBonus'>,
  attacker: Pick<AttackerSnapshot, 'acc' | 'antiDodgeBonus' | 'weaponAccuracy'> & Partial<Pick<AttackerSnapshot, 'agi' | 'dodgeCharmEdge' | 'rangedAccEdge'>>
): number {
  const C = B.strike
  if (B.edge.enabled) {
    // №76: ловкость против ловкости, оберег уворота против уворота брони цели.
    // Точность оружия и хмель двигают шанс, пока перевес не решил исход.
    const hit = hitEdgeChance(
      (attacker.agi ?? 0) - defender.agi,
      (attacker.dodgeCharmEdge ?? attacker.antiDodgeBonus ?? 0) - (defender.dodgeBonus ?? 0),
      B.edge.hitMid,
    )
    const shift = (attacker.weaponAccuracy ?? C.baseWeaponAccuracy) - C.baseWeaponAccuracy
    const dodge = hit.decided ? 1 - hit.chance : clamp(1 - hit.chance - shift, 0, 1)
    // №95: у стрелкового антиметкость цели сверх своей меткости режет попадание
    // долей перевеса к порогу оберегов: 250% антиметкости сверху — не попасть.
    // Своя меткость сверху попадание не прибавляет: оно решается ловкостью.
    const accGate = attacker.rangedAccEdge !== undefined ? clamp(1 + attacker.rangedAccEdge / B.edge.charmGap, 0, 1) : 1
    return 1 - (1 - dodge) * accGate
  }
  const raw = C.dodgeBase + C.dodgeSpread * statEdge(defender.agi, attacker.acc)
    + (defender.dodgeBonus ?? 0)
    - (attacker.antiDodgeBonus ?? 0)
    - ((attacker.weaponAccuracy ?? C.baseWeaponAccuracy) - C.baseWeaponAccuracy)
  return clamp(raw, C.dodgeMin, C.dodgeMax)
}

// Шанс, что удар дойдёт до защитника, — всё, кроме уворота.
export function calcHitChance(
  attacker: Pick<AttackerSnapshot, 'acc' | 'antiDodgeBonus' | 'weaponAccuracy'> & Partial<Pick<AttackerSnapshot, 'agi' | 'dodgeCharmEdge' | 'rangedAccEdge'>>,
  defender: Pick<DefenderSnapshot, 'agi' | 'dodgeBonus'> & Partial<Pick<DefenderSnapshot, 'injuryDodgeMultiplier'>>
): number {
  return 1 - calcDodgeChance(defender, attacker)
}

// ---------------------------------------------------------------
// Counter-attack chance (ответный удар, Apeha mechanic)
// Triggered AFTER defender takes damage вЂ” chance to hit back
// counterChance = base + reactionRatioГ—0.3 - attacker.antiCounterBonus
// ---------------------------------------------------------------
// Ответка при блоке: 50% от базовой атаки защитника (ответ заказчика вопрос 1)
// Срабатывает если REA защитника >= порога
export function calcCounterAttack(
  defender: Pick<DefenderSnapshot, 'rea'>,
  attacker: Pick<AttackerSnapshot, 'rea' | 'luck' | 'antiCounterBonus'>,
  incomingForce: number,
  rng: () => number = Math.random,
): CounterAttackResult {
  const C = B.counter
  // minReaction — порог старой формулы. При перевесе (№76) шанс задаёт только
  // разница реакций, а порог 5 отключал ответку почти всем: у 33 из 37 бойцов
  // реакция ниже 5, и блок у них не отвечал никогда (Дима 05.12).
  if (!B.edge.enabled && defender.rea < C.minReaction) return { triggered: false, damage: 0, logParts: [] }
  if (rng() >= calcCounterAttackChance(defender, attacker)) return { triggered: false, damage: 0, logParts: [] }
  const ratio = clamp(C.incomingBase + defender.rea * C.reactionDamageBonus, C.incomingBase, C.incomingDamageCap)
  // Кратно 5, как и удар (Дима 28.11); сработавшая ответка — минимум 5.
  const damage = Math.max(DAMAGE_STEP, roundDamage(incomingForce * ratio))
  return { triggered: true, damage, logParts: [`Ответный удар: −${damage} HP`] }
}

export function calcCounterAttackChance(
  defender: Pick<DefenderSnapshot, 'rea'>,
  attacker: Pick<AttackerSnapshot, 'rea' | 'luck' | 'antiCounterBonus'> & Partial<Pick<AttackerSnapshot, 'counterCharmEdge'>>
): number {
  if (B.edge.enabled) {
    // №76: «чтобы не получать ответ — на 50 реакции больше либо на 250% оберега ответа».
    return edgeChance(defender.rea - attacker.rea, -(attacker.counterCharmEdge ?? attacker.antiCounterBonus ?? 0), B.edge.counterMid).chance
  }
  const reactionRatio = defender.rea / Math.max(attacker.rea + attacker.luck, 1)
  const raw = B.counter.baseChance + reactionRatio * B.counter.reactionRatioMult - (attacker.antiCounterBonus ?? 0)
  return clamp(raw, 0, B.counter.maxChance) // max 40% counter chance
}

// ---------------------------------------------------------------
// Resolve counter-attack (ответка без крита и без рекурсии)
// ---------------------------------------------------------------

// ---------------------------------------------------------------
// Block chance (ТЗ раздел 17.6)
// ---------------------------------------------------------------
export function calcBlockChance(
  defender: Pick<DefenderSnapshot, 'rea' | 'blockBonus'>,
  attacker: Pick<AttackerSnapshot, 'rea' | 'luck' | 'blockPierce'>
): number {
  const C = B.blockChance
  const reactionRatio = defender.rea / Math.max(attacker.rea + attacker.luck, 1)
  const raw = C.base + reactionRatio * C.reactionRatioMult +
    defender.blockBonus - attacker.blockPierce - attacker.luck * C.luckPierceMult
  return clamp(raw, 0, C.max)
}

// ---------------------------------------------------------------
// Крит: CLAMP(0,1 + 0,2 × (Iа − Iз)/(Iа + Iз + 20); 0,02; 0,4),
// интуиция — агрессия. Оберег крита на оружии прибавляет, у защитника —
// отнимает.
// ---------------------------------------------------------------
export function calcCritChance(
  attacker: Pick<AttackerSnapshot, 'agr' | 'critBonus'>,
  defender: Pick<DefenderSnapshot, 'antiCrit' | 'agr'> & Partial<Pick<DefenderSnapshot, 'critCharmEdge'>>
): number {
  const C = B.strike
  if (B.edge.enabled) {
    // №76: агрессия против агрессии, оберег крита оружия против оберега крита цели.
    return edgeChance(attacker.agr - (defender.agr ?? 0), (attacker.critBonus ?? 0) - (defender.critCharmEdge ?? defender.antiCrit ?? 0), B.edge.critMid).chance
  }
  const raw = C.critBase + C.critSpread * statEdge(attacker.agr, defender.agr ?? 0)
    + (attacker.critBonus ?? 0)
    - (defender.antiCrit ?? 0)
  return clamp(raw, C.critMin, C.critMax)
}

// ---------------------------------------------------------------
// Weapon skill multiplier (ТЗ раздел 9.2, использует effectiveSkill)
// ---------------------------------------------------------------
export function calcWeaponSkillMultiplier(effectiveSkillLevel: number): number {
  const C = B.damage
  const base = C.wskBase + Math.min(effectiveSkillLevel, 20) * C.wskPerLevel
  const extra = Math.max(0, effectiveSkillLevel - 20) * C.wskPerLevelOver20
  return clamp(base + extra, C.wskMin, C.wskCap)
}

// ---------------------------------------------------------------
// Raw damage (ТЗ раздел 9.1)
//
// Раньше здесь ещё стоял отдельный «weaponResistanceMult» — та же
// antiSkillLevel, применённая ВТОРОЙ раз как самостоятельный флэт-резист
// сверху уже честного снижения эффективного навыка. Симулятор
// scripts/simulate-antimastery.ts (04.09.2026) поймал задвоение: в сценарии
// из STAGE5_ACCEPTANCE.md (навык 20 без антимастерства против навыка 10 с
// антимастерством 20) эффективный навык обеих сторон после
// calcEffectiveWeaponSkill честно выравнивался в 10/10 — но вторая, лишняя
// скидка на 40% давала специалисту без антимастерства урон в 1.67 раза
// меньше оппонента. Доля побед контр-специалиста доходила до 91% при
// требуемых ≤60% — специализация оказывалась проигрышной стратегией.
// calcEffectiveWeaponSkill уже полностью реализует антимастерство; второй
// слой был чистым дублированием одного и того же входа.
// ---------------------------------------------------------------
/** Сколько силы идёт в удар (Дима 11.11): мастерство fullAt — вся, ниже — шанс, иначе 5…10. */
export function effectiveStrength(str: number, mastery: number | undefined, rng: () => number = Math.random): number {
  const M = B.strengthMastery
  if (!M.enabled || mastery === undefined || str <= M.floorMin) return str
  const share = clamp(mastery / M.fullAt, 0, 1)
  if (share >= 1) return str
  if (share > 0 && rng() < share) return str
  return Math.min(str, M.floorMin + Math.floor(rng() * (M.floorMax - M.floorMin + 1)))
}

type ForceAttacker = Pick<AttackerSnapshot, 'str' | 'minDamage' | 'maxDamage' | 'weaponSkillLevel' | 'flatDamageBonus' | 'outgoingDamageMultiplier'> & Partial<Pick<AttackerSnapshot, 'strMastery' | 'damageMastery'>>

/** Броски удара: разброс оружия и сила по мастерству. Кидаются один раз на удар. */
function rollForce(attacker: ForceAttacker, defenderAntiSkillLevel: number, rng: () => number) {
  const weaponRoll = Math.floor(rng() * (attacker.maxDamage - attacker.minDamage + 1)) + attacker.minDamage
  // Владение оружием (с поправкой на антимастерство) усиливает вклад оружия.
  const wskMult = calcWeaponSkillMultiplier(calcEffectiveWeaponSkill(attacker.weaponSkillLevel, defenderAntiSkillLevel))
  return { weaponRoll, wskMult, str: effectiveStrength(attacker.str, attacker.strMastery, rng) }
}

function forceOf(attacker: ForceAttacker, roll: ReturnType<typeof rollForce>, str: number, multiplier: number): number {
  // Книга: База = 1,5 × сила + сила оружия.
  const raw = (roll.weaponRoll * roll.wskMult + str * B.strike.strCoeff + attacker.flatDamageBonus) * multiplier
  // «Ровная пуха» (Дима 15.11): удар не слабее мин. урона оружия, даже при минус
  // кулачке и минус оружейке у бьющего. Броня и защита цели режут его потом, как обычно.
  return Math.max(attacker.minDamage, raw)
}

/**
 * Синий и красный удар (Дима 15.12): «идёт всегда от максимального урона на оружии
 * или силе… кулачка и владейка не используется у критов», «резать не нужно ничего».
 * Оружие по максимуму, сила целиком, мастерство не нужно. Дима 16.12: «крит идёт
 * 100 × 1,5… серый удар 730, а крит 850, должен под 1к» — поэтому основа не ниже
 * того же удара серым: у бойца с мастерством оружия серый сильнее голых статов, и
 * без этого синий выходил слабее серого, а красный меньше чем в полтора раза.
 */
function forceCrit(attacker: ForceAttacker, roll: ReturnType<typeof rollForce>, grey: number): number {
  const byStats = forceOf(attacker, { ...roll, weaponRoll: attacker.maxDamage }, attacker.str, (attacker.outgoingDamageMultiplier ?? 1) - (attacker.damageMastery ?? 0))
  return Math.max(byStats, grey)
}

export function calcRawDamage(attacker: ForceAttacker, defenderAntiSkillLevel = 0, rng: () => number = Math.random): number {
  const roll = rollForce(attacker, defenderAntiSkillLevel, rng)
  return forceOf(attacker, roll, roll.str, attacker.outgoingDamageMultiplier ?? 1)
}

// ---------------------------------------------------------------
// Броня по книге: Броня = броня вещей + 0,5 × выносливость защитника;
// Kброни = 40 × 1,3^(уровень защитника − 1); проходит Kброни / (Kброни + Броня).
// Чем выше уровень защитника, тем больше брони нужно на ту же защиту:
// вещи растут с уровнем, и броня не должна обнулять удары.
// ---------------------------------------------------------------
/**
 * Броня единицами (Дима 15.11): «100 брони это не в %, может быть 5000 брони
 * в каждом месте; количество брони сокращает урон или силу». Броня зоны плюс
 * половина выносливости вычитается из удара, как урон и сила прибавляются.
 * Броня больше удара — удар в ноль: непробиваемый танк возможен.
 */
export function calcArmorFlat(armor: number, defenderEnd: number): number {
  return Math.max(0, armor) + B.strike.endArmor * Math.max(0, defenderEnd)
}

/**
 * Сколько ещё гасит мастерство защиты сверх брони (обращение №287, 23.12). До 23.12
 * 250% гасили любой удар и по голому телу. Теперь процент работает через броню:
 * берёт свою долю от того, что прошло, но не больше самой брони зоны.
 */
export function calcDefenseSoak(rawDamage: number, armorFlat: number, share = 0): number {
  const passed = Math.max(0, rawDamage - armorFlat)
  return Math.min(1, Math.max(0, share)) * Math.min(passed, Math.max(0, armorFlat))
}

/** Прежняя доля урона после брони (до 15.11), осталась для примеров в админке. */
export function calcArmorShare(armor: number, defenderEnd: number, defenderLevel = 1): number {
  const C = B.strike
  const total = Math.max(0, armor) + C.endArmor * Math.max(0, defenderEnd)
  const k = C.armorK * Math.pow(C.armorKGrowth, Math.max(1, defenderLevel) - 1)
  return k / (k + total)
}

// Разброс удара: 1 ± 10%.
export function calcSpread(rng: () => number = Math.random): number {
  return 1 + B.strike.spread * (2 * rng() - 1)
}

// ---------------------------------------------------------------
// Full attack resolution (ТЗ раздел 17.11 + мат. модель раздел 14)
// Один удар в корпус через resolveZonalAttack.
// ---------------------------------------------------------------
export function resolveAttack(
  attacker: AttackerSnapshot,
  defender: DefenderSnapshot,
  defenderIsBlocking: boolean,
  rng: () => number = Math.random,
): AttackResult {
  const result = resolveZonalAttack(attacker, defender, {
    zone: 'CHEST', blockedZones: defenderIsBlocking ? ['CHEST'] : [], zoneArmor: defender.armor, rng,
  })
  return {
    hit: result.hit, dodge: result.dodge, block: result.block, crit: result.crit, lucky: result.lucky,
    rawDamage: result.rawDamage, finalDamage: result.finalDamage, counterDamage: result.counterDamage, logParts: result.logParts,
  }
}

// ---------------------------------------------------------------
// Zonal attack resolution (модель Апехи: зоны + блок-по-зонам)
// Порядок: уворот → (блок зоны: 0 урона, кроме LUCK-пробития) →
//          крит → сырой урон → броня ЗОНЫ (с выносливостью) → разброс → итог
// Отличия от resolveAttack:
//  - удар направлен в конкретную зону (zone)
//  - защитник блокирует набор зон (blockedZones); блок гасит урон в 0
//  - пробить блок можно ТОЛЬКО «удачным ударом» (LUCK атакующего)
//  - броня считается по зоне удара (zoneArmor)
// ---------------------------------------------------------------
export interface ZonalAttackResult extends AttackResult {
  zone: BodyZone
  blockPierced: boolean   // удачный удар пробил выставленный блок
}

const ZONE_LABEL: Record<BodyZone, string> = {
  HEAD: 'голова',
  CHEST: 'корпус',
  RIGHT_ARM: 'правая рука',
  LEFT_ARM: 'левая рука',
  RIGHT_LEG: 'правая нога',
  LEFT_LEG: 'левая нога',
  // Осталось от прежней модели с одной зоной на обе ноги: журналы
  // сыгранных боёв читаются через эту же таблицу.
  LEGS: 'ноги',
}

// Шанс «удачного удара» (пробитие блока/брони) — зависит от УДАЧИ атакующего.
// №76 (Nobody 10.11): блок пробивает тот, у кого на 50 фарта больше, а оберег
// удачи блокера перекрывается минус-оберегом удачи с перевесом 250%.
export function calcLuckyPierceChance(
  attacker: Pick<AttackerSnapshot, 'luck'> & Partial<Pick<AttackerSnapshot, 'blockPierce'>>,
  defender: Partial<Pick<DefenderSnapshot, 'luck' | 'antiLuck' | 'luckCharmEdge'>> = {},
): number {
  if (B.edge.enabled) {
    return edgeChance(
      (attacker.luck ?? 0) - (defender.luck ?? 0),
      (attacker.blockPierce ?? 0) - (defender.luckCharmEdge ?? defender.antiLuck ?? 0),
      B.edge.pierceMid,
    ).chance
  }
  return clamp((attacker.luck ?? 0) * 0.02 - (defender.antiLuck ?? 0), 0, 0.25) // до 25%
}

/** Антифарт (Nobody 14.11): шанс, что блокер удержит удар в открытую зону или удачный, пробивший блок. Без перевесов, с пределом. */
export function calcAntiFartChance(defender: Partial<Pick<DefenderSnapshot, 'aluck'>>): number {
  return clamp((defender.aluck ?? 0) * (B.edge.antiFartPerPoint ?? 0.01), 0, B.edge.antiFartCap ?? 0.2)
}

export function resolveZonalAttack(
  attacker: AttackerSnapshot,
  defender: DefenderSnapshot,
  opts: { zone: BodyZone; blockedZones: BodyZone[]; zoneArmor: number; rng?: () => number }
): ZonalAttackResult {
  const { zone, blockedZones, zoneArmor } = opts
  const rng = opts.rng ?? Math.random
  const zoneName = ZONE_LABEL[zone]
  const log: string[] = []
  let hit = true, dodge = false, block = false, crit = false, lucky = false, blockPierced = false
  let rawDamage = 0, finalDamage = 0, counterDamage = 0

  const base = (): ZonalAttackResult => ({
    hit, dodge, block, crit, lucky, blockPierced, zone,
    rawDamage: Math.round(rawDamage), finalDamage, counterDamage, logParts: log,
  })

  // 0. Меткость стрелка против антиметкости цели (№95). Не прошёл меткость — промах,
  //    а не уворот: его не пробивают ни крит, ни удачный (Дима 17.11 в бою с Monnarhh:
  //    «антиметка перекрывать должна»; так же в «Королях»: меткость решает, попал ли выстрел).
  if (attacker.rangedAccEdge !== undefined) {
    const accGate = clamp(1 + attacker.rangedAccEdge / B.edge.charmGap, 0, 1)
    if (accGate < 1 && rng() >= accGate) {
      hit = false
      dodge = true
      log.push(`Промах: меткость (${zoneName})`)
      return base()
    }
  }

  // 1. Уворот (заменяет «промах»); меткость уже проверена выше.
  const hitChance = calcHitChance({ ...attacker, rangedAccEdge: undefined }, defender)
  dodge = rng() >= hitChance
  // Ловкач (Nobody и Дима 15.11): 100% уворот даёт перевес ловкости или оберега
  // уворота, но если у бьющего минус-оберег крита больше оберега крита ловкача
  // и агрессия выше, крит может пройти сквозь уворот. То же с удачным: минус-оберег
  // удачи больше и фарт выше. Всегда рандомом (Дима 17.11): крит 33%, удачный 25%,
  // как бы ни был велик перевес.
  let forcedCrit = false, forcedLucky = false
  if (dodge) {
    const critOpen = (defender.critCharmEdge ?? 0) < 0 && (attacker.agr ?? 0) > (defender.agr ?? 0)
    const luckOpen = (defender.luckCharmEdge ?? 0) < 0 && (attacker.luck ?? 0) > (defender.luck ?? 0)
    if (critOpen && rng() < (B.edge.dodgePierceCrit ?? 0.33)) forcedCrit = true
    else if (luckOpen && rng() < (B.edge.dodgePierceLuck ?? 0.25)) forcedLucky = true
    if (!forcedCrit && !forcedLucky) {
      hit = false
      log.push(`Уворот (${zoneName})`)
      return base()
    }
    // Дима 15.11: перевес и по криту, и по удаче — пробивший удар сразу крито-удачный,
    // «не делилось то красный, то синий».
    if (critOpen && luckOpen) { forcedCrit = true; forcedLucky = true }
    dodge = false
    log.push(forcedCrit && forcedLucky ? 'Крито-удачный сквозь уворот!' : forcedCrit ? 'Крит сквозь уворот!' : 'Удачный сквозь уворот!')
  }

  // 2. «Удачный удар» — определяем заранее: он пробивает одиночный блок.
  lucky = forcedLucky || rng() < calcLuckyPierceChance(attacker, defender)

  // Incoming force is rolled once and also defines bounded counterattack damage.
  const roll = rollForce(attacker, defender.antiSkillLevel, rng)
  const incomingForce = forceOf(attacker, roll, roll.str, attacker.outgoingDamageMultiplier ?? 1)

  // 3. Блок зоны: одиночный блок гасит обычный удар, но удачный его пробивает.
  //    Двойной блок на одной зоне держит и удачный — за это платят вторым
  //    блоком из бюджета стойки, то есть открытой остаётся ещё одна зона.
  const blockLayers = blockedZones.filter(blocked => blocked === zone).length
  const zoneBlocked = blockLayers > 0
  // Антифарт: блокер (выставил хоть один блок) держит удар мимо блока или
  // удачный, пробивший блок. Кидается, только когда удар иначе прошёл бы.
  const wouldPass = !zoneBlocked || (lucky && blockLayers === 1)
  if (blockedZones.length > 0 && wouldPass && (defender.aluck ?? 0) > 0 && rng() < calcAntiFartChance(defender)) {
    block = true
    const counter = calcCounterAttack(defender, attacker, incomingForce, rng)
    if (counter.triggered) counterDamage = counter.damage
    log.push(`Антифарт! Блок (${zoneName})${counter.triggered ? ` + ответка ${counterDamage}` : ''}`)
    return base()
  }
  if (zoneBlocked && (!lucky || blockLayers > 1)) {
    block = true
    const counter = calcCounterAttack(defender, attacker, incomingForce, rng)
    if (counter.triggered) {
      counterDamage = counter.damage
      log.push(`${blockLayers > 1 ? 'Двойной блок' : 'Блок'} (${zoneName}) + ответка ${counterDamage}`)
    } else {
      log.push(`${blockLayers > 1 ? 'Двойной блок' : 'Блок'} (${zoneName})`)
    }
    return base()
  }
  if (zoneBlocked && lucky) {
    blockPierced = true
    log.push(`Удачный! Пробил блок (${zoneName})`)
    if (B.counter.onPiercedBlock && !B.counter.onHit) {
      const counter = calcCounterAttack(defender, attacker, incomingForce, rng)
      if (counter.triggered) {
        counterDamage = counter.damage
        log.push(`ответка ${counterDamage}`)
      }
    }
  } else if (lucky && !forcedLucky) {
    // №136: удачный в открытую зону тоже пишем в строку — журнал боя узнаёт
    // удачный по ней, иначе крито-удачный в просмотре был просто «крит».
    log.push('Удачный!')
  }

  // 4. Крит
  const critChance = calcCritChance(attacker, defender)
  crit = forcedCrit || rng() < critChance
  const critMult = crit
    ? clamp(BalanceConfig.crit.multiplierBase + attacker.critDamageBonus, BalanceConfig.crit.multiplierMin, BalanceConfig.crit.multiplierMax)
    : 1

  // 5. Сырой урон. Синий и красный (Дима 15.12): оружие по максимуму, сила целиком, не слабее серого.
  rawDamage = (crit || lucky ? forceCrit(attacker, roll, incomingForce) : incomingForce) * critMult
  if (crit) log.push('КРИТ!')

  const zoneFlat = calcArmorFlat(zoneArmor, defender.end)
  const soak = calcDefenseSoak(rawDamage, zoneFlat, defender.defenseShare)
  const armorFlat = zoneFlat + soak
  const spread = calcSpread(rng)
  const defense = defender.incomingDamageMultiplier ?? 1
  finalDamage = attackDamageHp(rawDamage, armorFlat, spread, defense * (defender.hpDamageScale ?? 1), B.damage.minFinalDamage)
  // №199: игрок не видел, почему крит по «голой» зоне слабый или ушёл в ноль.
  // Броня — это броня зоны плюс половина выносливости цели; журнал её показывает.
  log.push(`Удар в ${zoneName}: ${finalDamage} (броня ${Math.round(zoneFlat)}${soak >= 1 ? `, мастерство защиты ${Math.round(soak)}` : ''})`)
  // Дима 09.12: попал — защитник может ответить, как и на блок.
  // №283 (Monnarhh, Дима 15.12): при попадании и пробитии ответка от того, что
  // удар фактически нанёс после брони и защиты; ушёл в ноль — ответа нет.
  // Блок по-прежнему отвечает от полной силы удара.
  const landed = defender.hpDamageScale && defender.hpDamageScale !== 1
    ? attackDamageHp(rawDamage, armorFlat, spread, defense, B.damage.minFinalDamage)
    : finalDamage
  if (B.counter.onHit && counterDamage === 0 && landed > 0) {
    const counter = calcCounterAttack(defender, attacker, landed, rng)
    if (counter.triggered) {
      counterDamage = counter.damage
      log[log.length - 1] += ` + ответка ${counterDamage}`
    }
  }
  return base()
}


/**
 * Опыт оружия по типам, которыми боец бил в этом бою.
 *
 * Жила в battles.service и была доступна только дуэли и бою с ботом.
 * Командный бой — а значит и бой за район — не начислял опыт оружия вовсе:
 * главное содержание Этапа 4 не качало навык. Здесь функция пуста от
 * зависимостей и годится обоим.
 */
export function weaponExpByType(
  part: { weaponDamage?: Partial<Record<PrismaWeaponType, number>>; damageDealt: number },
  fallbackWeaponType: PrismaWeaponType | null | undefined,
  targetHpMax: number,
  won: boolean,
  levelDiff: number,
  premiumMultiplier = 1,
): Array<{ weaponType: PrismaWeaponType; exp: number }> {
  const tracked = Object.entries(part.weaponDamage ?? {}) as Array<[PrismaWeaponType, number]>
  const entries: Array<[PrismaWeaponType, number]> = tracked.length > 0
    ? tracked
    : [[fallbackWeaponType ?? 'MELEE', part.damageDealt]]
  return entries
    .map(([weaponType, damage]) => ({
      weaponType,
      exp: calcWeaponSkillExp(damage, targetHpMax, won ? 1 : 0, levelDiff, 1.0, premiumMultiplier),
    }))
    .filter(entry => entry.exp > 0)
}
