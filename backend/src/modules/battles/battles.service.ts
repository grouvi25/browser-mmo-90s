import { isTwoHanded } from '../items/hands'
import type { BattleAction, Prisma, WeaponType as PrismaWeaponType } from '@prisma/client'
import { characterRating, typicalRatingForLevel } from './exp-rating'
import { DAMAGE_STEP, companionDamageHp, roundDamage, roundHp } from './combat-hp'
import { buffTotals, effectText, liveEffects, parseActiveEffects, parseUseEffect, regenPercentAt, withAppliedEffect, withEffectStats } from '../items/item-effects'
import { loadCombatDog, type LiveDog } from './combat-dog'
import { armsHolding, heldWeapon, registerWound, woundedArmor, woundedBotEquip, type Wounds } from './wounds'
import { scaleBot } from './bot-scale'
import { loadDressedHelper, type DressedHelper } from './helper-gear'
import { COMBAT_HELPER, awardCombatHelper, damageHelper, helperIntercepts, loadCombatHelper, type LiveHelper } from './combat-helper'
import { INTERCEPT_MARK, companionCells, companionDamage, companionDefenceStats, companionStrike, companionTurn, damageCompanion, parseCompanionId, summonCell, type CompanionEvent, type CompanionKind, type CompanionOwner, type CompanionStrike } from './companions'
import { prisma } from '../../shared/db/prisma'
import { BattleRedis, AntiFarmRedis } from '../../shared/db/redis'
import { CharactersRepository } from '../characters/characters.repository'
import { ItemsRepository } from '../items/item-instance.repository'
import { WeaponSkillsRepository, saveWeaponSkillExp } from '../weapon-skills/weapon-skills.repository'
import { AppError } from '../../shared/errors/app-error'
import { CityService } from '../city/city.service'
import { TerritoriesService } from '../territories/territories.service'
import { PremiumService } from '../premium/premium.service'
import { ErrorCode } from '../../shared/errors/error-codes'
import { withTransaction } from '../../shared/db/transaction'
import { audit } from '../../shared/logger/audit-logger'
import { logger } from '../../shared/logger/logger'
import { settleDuel } from '../outskirts/outskirts-bag'
import {
  resolveZonalAttack,
  weaponExpByType as weaponExpByTypeShared,
  type AttackerSnapshot,
  type DefenderSnapshot,
  type ZonalAttackResult,
  calcArmorChance,
  calcArmorFlat,
} from './battle.formulas'
import { decayedAlcohol, intoxicationModifiers } from '../bars/bars.formulas'
import { pairBattlesToday, repeatBattleCoeff } from '../antiabuse/antiabuse.limits'
import { SWAP_FISTS,
  armorOfZone,
  chosenArmorZone,
  BODY_ARMOR_SLOTS,
  BODY_ZONES,
  botArmorOfZone,
  legacyActionToTurn,
  normalizeTurn,
  botChooseTurn,
  randomZone,
  type ZonalTurnInput,
  type AttackHand,
  type EquipArmorLike,
} from './zones'
import { FREEZE_AFTER_MISSED, IDLE_FROZEN, IDLE_SKIP, IDLE_SURPRISED } from './battle-timeout'
import { blocksCombat, combatReady, injuryEffects, type InjuryState } from './injuries.formulas'
import { recordFairInjury } from './hospital.service'
import { knockOut } from './ambush-knockout'
import type { BodyZone } from '@prisma/client'
import {
  BATTLE_GRID,
  DUEL_ARENA,
  DUEL_OBSTACLES,
  SIEGE_WALL,
  arenaBlockers,
  insideArena,
  samePosition,
  type Arena,
  canAttackTarget,
  canMoveTo,
  gridDistance,
  resolveSimultaneousMoves,
  selectEnemyTarget,
  stepAway,
  stepTowardOrAround,
  teamSpawnPositions,
  type GridPosition,
  type PositionedParticipant,
} from './grid'
import {
  calcBattleExp,
  getExpForLevel,
  calcCharacterRating,
  calcBotRating,
  ratingExpCoeff,
  calcRatingPower,
  rollWear,
} from '../stats/stats.formulas'
import { withPetBonus } from '../city/city.config'
import { BalanceConfig } from '../../config/balance.config'
import { healAmount, EMPTY_GEAR, charmBalance, gearOf, withGearStats, type GearBonuses, MASTERY_DAMAGE_CAP, masteryBalance } from '../items/gear-bonuses'
import type { CharacterWithStats } from '../characters/characters.repository'
import type { ItemWithTemplate } from '../items/item-instance.repository'
import { applyBattleProgression } from '../experience/progression'
import { applyUpgradeModifiers, type UpgradeKind } from '../upgrades/upgrades.formulas'
import {
  applyTeamMoves,
  finishTeamBattle,
  initiativeOf,
  orderByInitiative,
  pickTeamTarget,
  teamMoveRecords,
  teamOutcome,
  teamPositioned,
  turnOfParticipant,
  TEAM_MAX_PER_SIDE,
  type LiveTeamState,
  type TeamFighterContext,
} from './team-battle'


// ── Таймер хода: 7 секунд, потом авто-блок ─────────────────────
const TURN_TIMEOUT_MS = 60_000
export const BATTLE_LOCK_TTL_MS = 15_000
/** Столько раундов фигуры доигрывают без людей; не решили исход — ничья. */
export const FIGURES_ONLY_ROUNDS = 40

// ── Поле боя (движение/дистанция) ──────────────────────────────
// Радиус оружия: у ближнего = 1, у дальнего — из шаблона (maxRange)
/** У бота один ствол: на расстоянии он стреляет раз за ход, вплотную добавляется удар рукой (обращение 20). */
function botShots(zones: BodyZone[], distance: number): BodyZone[] {
  return distance > 1 ? zones.slice(0, 1) : zones
}

function weaponRangeOf(weapon: ItemWithTemplate | null | undefined): number {
  return Math.max(1, weapon?.template.maxRange ?? 1)
}

/**
 * Ход без удара и без шага — боец только закрылся. В журнал он попадает
 * строкой «уходит в защиту»: заказчик просил видеть в логе, что сделал
 * противник за ход (походил, ударил и так далее), а раньше такой ход
 * не оставлял следа вовсе.
 */
function blockedOnly(turn: { attackZones: BodyZone[]; blockZones: BodyZone[]; moveTo?: GridPosition; idle?: ZonalTurnInput['idle'] }, moved: boolean): boolean {
  return !moved && turn.attackZones.length === 0 && (turn.blockZones.length > 0 || !!turn.idle)
}

/** Строка журнала для пропущенного хода: без неё боец, который стоит, из журнала пропадал. */
function idleNote(turn: { idle?: ZonalTurnInput['idle'] }): { logLine?: string } {
  if (!turn.idle) return {}
  return { logLine: turn.idle === 'frozen' ? IDLE_FROZEN : turn.idle === 'surprised' ? IDLE_SURPRISED : IDLE_SKIP }
}

/** Строка журнала для хода фигуры: удар или шаг (companions.ts). */
function companionEventRecords(
  battleId: string,
  roundNumber: number,
  e: CompanionEvent,
  target: (targetId: string) => Record<string, string | null | undefined>,
): Prisma.BattleTurnCreateManyInput[] {
  const actor = e.kind === 'helper' ? { actorHelperId: e.owner.helper?.id } : { actorPetId: e.owner.dog?.id }
  if (e.type === 'move') {
    return [{ battleId, roundNumber, ...actor, action: 'MOVE' as BattleAction, fromX: e.from.x, fromY: e.from.y, toX: e.to.x, toY: e.to.y }]
  }
  return [e.strike, ...(e.more ?? [])].map(strike => ({
    battleId, roundNumber, ...actor, ...target(e.targetId),
    action: 'ATTACK' as BattleAction, hit: strike.hit || !!strike.block, dodge: !strike.hit && !strike.block, block: !!strike.block,
    crit: strike.crit, blockPierced: !!strike.blockPierced,
    rawDamage: strike.rawDamage ?? strike.damage, finalDamage: strike.damage, zone: strike.zone ?? null,
    weaponId: strike.weaponId ?? null, sourceHand: strike.sourceHand ?? null,
    logLine: [strike.log, strike.note].filter(Boolean).join(', ') || null,
  }))
}

/** События хода фигуры для ответа клиенту (анимация и хроника раунда). */
function companionTurnEvents(e: CompanionEvent): Record<string, unknown>[] {
  return e.type === 'move'
    ? [{ actor: e.kind, action: 'move', to: e.to, hit: false, dodge: false, block: false, crit: false, lucky: false, blockPierced: false, rawDamage: 0, finalDamage: 0, counterDamage: 0, logParts: [] }]
    : [e.strike, ...(e.more ?? [])].map(strike => ({ actor: e.kind, action: 'attack', hit: strike.hit, dodge: !strike.hit && !strike.block, block: !!strike.block, crit: strike.crit, lucky: false, blockPierced: !!strike.blockPierced, rawDamage: strike.damage, finalDamage: strike.damage, counterDamage: 0, zone: strike.zone, logParts: strike.note ? [strike.note] : [] }))
}

function recordWeaponDamage(part: LiveParticipant, weapon: ItemWithTemplate | null | undefined, damage: number): void {
  if (damage <= 0) return
  const weaponType = (weapon?.template.weaponType ?? 'MELEE') as PrismaWeaponType
  part.weaponDamage ??= {}
  part.weaponDamage[weaponType] = (part.weaponDamage[weaponType] ?? 0) + damage
}

/** Обёртка над общей формулой: сервис держит предмет, а не тип оружия. */
function weaponExpByType(part: LiveParticipant, fallbackWeapon: ItemWithTemplate | null, targetHpMax: number, won: boolean, levelDiff: number, premiumMultiplier = 1): Array<{ weaponType: PrismaWeaponType; exp: number }> {
  return weaponExpByTypeShared(
    part,
    (fallbackWeapon?.template.weaponType ?? 'MELEE') as PrismaWeaponType,
    targetHpMax, won, levelDiff, premiumMultiplier,
  )
}

// ---------------------------------------------------------------
// Live battle state stored in Redis
// ---------------------------------------------------------------
export interface LiveParticipant {
  participantId: string
  /** Боевой помощник хозяина; в засаде его нет. */
  helper?: LiveHelper
  /** Сытая собака хозяина: кусает его цель вслед за ним (combat-dog.ts). */
  dog?: LiveDog
  characterId?: string
  botId?: string
  /** Во сколько раз бот сильнее своего шаблона (пригород, задача 203; bot-scale.ts). */
  botScale?: number
  hpCurrent: number
  hpMax: number
  side: number
  isAlive: boolean
  isSurrendered: boolean
  hasActedThisRound: boolean
  pendingAction?: string   // 'attack' | 'block' | 'surrender' | 'change_weapon:{hand}:{id}' | 'use_item:{id}'
  pendingTurn?: ZonalTurnInput   // зональный ход (стойка + зоны атаки/блока)
  weaponInstanceId?: string // legacy fallback
  leftWeaponInstanceId?: string
  rightWeaponInstanceId?: string
  pocketItemIds?: string[]
  /** Раунд, в котором уже применён предмет из кармана. */
  itemRound?: number
  damageDealt: number
  /** HP, восстановленные аптечками за бой: входят в зачёт урона (Ревизия 2). */
  healedTotal: number
  damageReceived: number
  hitsTaken: number
  hitsLanded: number
  weaponDamage?: Partial<Record<PrismaWeaponType, number>>
  skippedTurns: number   // tracks AFK/passive turns for anti-abuse
  /** Пропущенные по таймеру ходы за бой (Дима 15.11): на втором боец замерзает. */
  missedTurns?: number
  /** Замёрз до конца боя: стоит без ударов и блоков, свой ход сделать не может. */
  frozen?: boolean
  position: GridPosition
  /** Попадания по зонам за бой: на третьем снимается оружие или броня (wounds.ts). */
  wounds?: Wounds
}

export interface LiveBattleState {
  battleId: string
  type: string
  roundNumber: number
  status: 'active' | 'finishing'
  participants: LiveParticipant[]
  roundDeadline?: number    // unix ms for auto-resolve
  distance?: number         // compatibility projection of grid distance
  grid?: typeof BATTLE_GRID
  arena?: Arena | null      // полоса дуэли; null — всё поле
  obstacles?: GridPosition[]
  /** Дуэль из засады (обращение №196): итог — реанимация проигравшему, победитель без травм. */
  ambush?: AmbushInfo
  /** Сколько раундов подряд на поле одни помощники и собаки. */
  figuresOnly?: number
  /** Бой с ботом пригорода (Дима 15.12): опыт не режется «антифармом» и не трогает его счётчик. */
  outskirts?: boolean
  /**
   * Бой новичка с ботом (задача 235, 23.12): бот ждёт хода и не бьёт стоящего,
   * после боя здоровье полное, за победу больше опыта. Правила в BalanceConfig.pve.novice.
   */
  novice?: boolean
}

export interface AmbushInfo {
  attackerId: string
  targetId: string
  /** Засада удалась: первый раунд бьёт только нападающий, цель не отвечает. */
  surprise: boolean
}

function ensureGridState(state: LiveBattleState): void {
  state.grid ??= BATTLE_GRID
  const sideOffsets = new Map<number, number>()
  for (const part of state.participants) {
    if (part.position) continue
    const offset = sideOffsets.get(part.side) ?? 0
    sideOffsets.set(part.side, offset + 1)
    part.position = {
      x: part.side === 1 ? 1 : BATTLE_GRID.width - 2,
      y: Math.min(BATTLE_GRID.height - 1, Math.floor(BATTLE_GRID.height / 2) + Math.ceil(offset / 2) * (offset % 2 === 0 ? 1 : -1)),
    }
  }
  // Бой один на один — дуэль в полосе с бочками. Уже идущий бой, где кто-то
  // стоит вне полосы или на месте бочки, доигрывается на всём поле.
  if (state.arena === undefined) {
    const duel = state.participants.length === 2
      && state.participants.every(p => p.position && insideArena(p.position, DUEL_ARENA)
        && !DUEL_OBSTACLES.some(o => samePosition(o, p.position!)))
    state.arena = duel ? { ...DUEL_ARENA } : null
    state.obstacles = duel ? DUEL_OBSTACLES.map(o => ({ ...o })) : []
  }
}

function positionedParticipants(state: LiveBattleState): PositionedParticipant[] {
  ensureGridState(state)
  return [...arenaBlockers(state.arena ?? undefined, state.obstacles), ...livePositioned(state)]
}

function livePositioned(state: LiveBattleState): PositionedParticipant[] {
  return [
    ...state.participants.map(p => ({
      participantId: p.participantId,
      side: p.side,
      isAlive: p.isAlive,
      position: p.position,
    })),
    // Вызванные помощник и собака занимают клетки (companions.ts).
    ...companionCells(state.participants),
  ]
}

function applyRequestedMove(state: LiveBattleState, part: LiveParticipant, moveTo?: GridPosition): boolean {
  if (!moveTo) return false
  const projected = positionedParticipants(state)
  const actor = projected.find(p => p.participantId === part.participantId)!
  if (!canMoveTo(actor, moveTo, projected)) {
    throw new AppError(ErrorCode.BATTLE_INVALID_ACTION, 'Клетка занята или недоступна. Выберите соседнюю свободную клетку.', 400)
  }
  part.position = { ...moveTo }
  return true
}

function applySimultaneousDuelMoves(
  state: LiveBattleState,
  first: LiveParticipant,
  firstTarget?: GridPosition,
  second?: LiveParticipant,
  secondTarget?: GridPosition,
): [boolean, boolean] {
  ensureGridState(state)
  const requests = [
    ...(firstTarget ? [{ participantId: first.participantId, destination: firstTarget }] : []),
    ...(second && secondTarget ? [{ participantId: second.participantId, destination: secondTarget }] : []),
  ]
  try {
    const resolved = resolveSimultaneousMoves(positionedParticipants(state), requests)
    for (const participant of state.participants) {
      const next = resolved.find(candidate => candidate.participantId === participant.participantId)
      if (next) participant.position = next.position
    }
  } catch (error) {
    throw new AppError(
      ErrorCode.BATTLE_INVALID_ACTION,
      error instanceof Error ? error.message : 'Invalid movement request',
      400,
    )
  }
  return [Boolean(firstTarget), Boolean(secondTarget)]
}

/** Служебное действие раунда: смена оружия или расходник.
 *  Общее для дуэли и командного боя. */
/**
 * Что вещь делает кроме лечения: записывает эффект, лечит первым раундом, бьёт
 * врага. Прямой урон не добивает: конец боя решает расчёт раунда.
 * Возвращает текст для журнала или null, если эффекта у вещи нет.
 */
async function applyBattleEffect(
  state: LiveBattleState,
  part: LiveParticipant,
  char: CharacterWithStats,
  item: { code: string; name: string; useEffect: unknown },
): Promise<string | null> {
  const effect = parseUseEffect(item.useEffect)
  // Договор подряда не боевой (Дима 30.11): применяется со склада, там же
  // считается предел три в сутки. В бою он ничего не делает и не тратится.
  if (!effect || effect.extraShifts) return null
  const now = new Date()
  const moment = { battleId: state.battleId, round: state.roundNumber, hitsLanded: part.hitsLanded }
  const effects = withAppliedEffect(parseActiveEffects(char.activeEffects), item, effect, now, moment)
  await prisma.character.update({ where: { id: char.id }, data: { activeEffects: effects as unknown as Prisma.InputJsonValue } })
  char.activeEffects = effects as unknown as Prisma.JsonValue
  if (effect.regenPercent) {
    const healed = Math.min(roundHp(part.hpMax * effect.regenPercent / 100), part.hpMax - part.hpCurrent)
    part.hpCurrent += healed
    part.healedTotal += healed
  }
  if (effect.directDamage) {
    const target = state.participants.find(p => p.side !== part.side && p.isAlive && !p.isSurrendered)
    if (target) {
      // Не до смерти: остаётся минимум шаг HP (5), урон кратен 5.
      const dealt = Math.min(roundDamage(effect.directDamage), target.hpCurrent - DAMAGE_STEP)
      if (dealt > 0) {
        target.hpCurrent -= dealt
        target.damageReceived += dealt
        part.damageDealt += dealt
      }
    }
  }
  return effectText(effect)
}

/** Начало раунда: отсечь кончившиеся эффекты, полечить, если настойка на это есть. */
export function tickBattleEffects(state: LiveBattleState, part: LiveParticipant, char: CharacterWithStats): void {
  const effects = liveEffects(parseActiveEffects(char.activeEffects), new Date(), { battleId: state.battleId, round: state.roundNumber, hitsLanded: part.hitsLanded })
  char.activeEffects = effects as unknown as Prisma.JsonValue
  const percent = regenPercentAt(effects, state.roundNumber)
  if (percent > 0 && part.isAlive) {
    const healed = Math.min(roundHp(part.hpMax * percent / 100), part.hpMax - part.hpCurrent)
    part.hpCurrent += healed
    part.healedTotal += healed
  }
}

async function applyPendingUtility(state: LiveBattleState, part: LiveParticipant, char: CharacterWithStats): Promise<boolean> {
    const pending = part.pendingAction ?? ''
    if (pending.startsWith('change_weapon:')) {
      const changeParts = pending.split(':')
      const hand: AttackHand = changeParts.length >= 3 && (changeParts[1] === 'LEFT_HAND' || changeParts[1] === 'RIGHT_HAND')
        ? changeParts[1]
        : 'LEFT_HAND'
      const itemId = changeParts.length >= 3 ? changeParts.slice(2).join(':') : changeParts[1]
      const item = await ItemsRepository.findInstanceById(itemId)
      if (item && item.ownerId === char.id && item.template.type === 'WEAPON' && item.status !== 'BROKEN' && !item.helperId) {
        const occupied = await ItemsRepository.findEquippedBySlot(char.id, hand)
        if (occupied && occupied.id !== itemId) await ItemsRepository.unequip(occupied.id)
        await ItemsRepository.equip(itemId, hand)
        if (hand === 'LEFT_HAND') {
          if (part.rightWeaponInstanceId === itemId) part.rightWeaponInstanceId = undefined
          part.leftWeaponInstanceId = itemId
          part.weaponInstanceId = itemId
        } else {
          if (part.leftWeaponInstanceId === itemId || part.weaponInstanceId === itemId) {
            part.leftWeaponInstanceId = undefined
            part.weaponInstanceId = undefined
          }
          part.rightWeaponInstanceId = itemId
        }
      }
      return true
    }
    if (pending.startsWith('use_item:')) {
      const itemId = pending.slice('use_item:'.length)
      if (!part.pocketItemIds?.includes(itemId)) return true
      const item = await ItemsRepository.findInstanceById(itemId)
      if (item && item.ownerId === char.id && item.template.type === 'CONSUMABLE' && !['CONSUMED', 'DELETED', 'ON_MARKET'].includes(item.status)) {
        const restore = healAmount(item.template, part.hpMax)
        const applied = await applyBattleEffect(state, part, char, item.template)
        if (restore <= 0 && !applied) return true
        const healed = Math.min(restore, part.hpMax - part.hpCurrent)
        part.hpCurrent = Math.min(part.hpMax, part.hpCurrent + restore)
        part.healedTotal += healed
        part.pocketItemIds = part.pocketItemIds.filter(id => id !== itemId)
        await ItemsRepository.delete(itemId)
        // В дуэли и групповом бою ход с предметом в журнал раньше не попадал вовсе.
        await prisma.battleTurn.create({
          data: {
            battleId: state.battleId, roundNumber: state.roundNumber,
            actorCharId: char.id, action: 'USE_ITEM' as BattleAction,
            hit: false, dodge: false, block: false, crit: false, rawDamage: 0, finalDamage: 0,
            logLine: `Использовал ${item.template.name}: ${[restore > 0 ? `+${healed} HP` : '', applied ?? ''].filter(Boolean).join(', ')}`,
          },
        })
      }
      return true
    }
    return false
    }

function syncGridDistance(state: LiveBattleState): number {
  ensureGridState(state)
  const alive = state.participants.filter(p => p.isAlive)
  const distance = alive.length >= 2 ? gridDistance(alive[0].position, alive[1].position) : 0
  state.distance = distance
  return distance
}

async function loadBattlePocket(char: CharacterWithStats): Promise<string[]> {
  const ids = ((char.battleLoadoutJson as string[] | null) ?? []).slice(0, 4)
  if (ids.length === 0) return []
  const items = await prisma.itemInstance.findMany({
    where: { id: { in: ids }, ownerId: char.id },
    include: { template: true },
  })
  const valid = new Set(items
    .filter(item => item.template.type === 'CONSUMABLE' && !['CONSUMED', 'DELETED', 'ON_MARKET'].includes(item.status)
      // Договор подряда в бой не берётся: его применяют со склада.
      && !parseUseEffect(item.template.useEffect)?.extraShifts)
    .map(item => item.id))
  return ids.filter(id => valid.has(id))
}

// ---------------------------------------------------------------
// Bot data loader
// ---------------------------------------------------------------
async function loadBotData(botId: string, scale?: number) {
  const bot = await prisma.bot.findUnique({ where: { id: botId } })
  if (!bot) throw AppError.notFound('Bot', botId)
  return scaleBot(bot, scale)
}

// ---------------------------------------------------------------
// Build attacker snapshot from character + equipped armor weight
// ---------------------------------------------------------------
/** Где идёт бой: осада Дома бригад — на своём поле «ПБ 3» (Дима 29.11), остальные на общем. */
export type BattleScene = 'HOUSE_SIEGE' | null
async function battleScene(battleId: string): Promise<BattleScene> {
  return (await prisma.houseSiege.count({ where: { battleId } })) > 0 ? 'HOUSE_SIEGE' : null
}

export async function buildAttackerSnapshotAsync(...args: Parameters<typeof buildAttackerSnapshot>): Promise<AttackerSnapshot> {
  return buildAttackerSnapshot(...args)
}

export function buildAttackerSnapshot(
  char: CharacterWithStats,
  weapon: ItemWithTemplate | null,
  weaponSkillLevel: number,
  equippedArmor: ItemWithTemplate[],
  gear: GearBonuses,
  /** Надетое у того, кого бьём: его минус-обереги срезают наши. */
  opponentGear: GearBonuses = EMPTY_GEAR,
): AttackerSnapshot {
  // Сытая собака из Зоомагазина добавляет к характеристикам (правка заказчика),
  // надетые вещи — тоже (правка 26.10).
  const buffs = buffTotals(parseActiveEffects(char.activeEffects))
  const s = withEffectStats(withGearStats(withPetBonus(char.stats!, char.pets), gear), buffs)
  const t = weapon?.template
  const effectiveWeapon = t
    ? applyUpgradeModifiers(t, ((weapon?.upgradeModifiersJson as Partial<Record<UpgradeKind, number>> | null) ?? {}), weapon?.statAllocation, weapon?.socketsJson)
    : null
  // Sum weight of all equipped items (weapon + armor)
  const equipmentWeight =
    (weapon?.weight ?? 0) +
    equippedArmor.reduce((sum, a) => sum + a.weight, 0)

  const now = new Date()
  const intox = intoxicationModifiers(decayedAlcohol(char.alcoholLevel, char.alcoholUpdatedAt, now))
  const buffActive = !!char.barBuffExpiresAt && char.barBuffExpiresAt > now
  return {
    str: s.str, acc: s.acc, agi: s.agi, rea: s.rea, luck: s.luck, agr: s.agr, end: s.end,
    weaponSkillLevel,
    twoHanded: isTwoHanded(t),
    // №273: урон очками с одежды и колец — единицами к границам, нижняя не выше верхней.
    minDamage: Math.min((effectiveWeapon?.minDamage ?? 2) + (gear.points?.minDamage ?? 0), (effectiveWeapon?.maxDamage ?? 6) + (gear.points?.maxDamage ?? 0)),
    maxDamage: (effectiveWeapon?.maxDamage ?? 6) + (gear.points?.maxDamage ?? 0),
    weaponAccuracy: (effectiveWeapon?.weaponAccuracy ?? 0.7) + (gear.points?.accuracy ?? 0) + intox.accuracy + (buffActive ? char.barBuffAccuracy : 0) + masteryBalance(gear, opponentGear, 'accuracy') + buffs.accuracy,
    critBonus: (effectiveWeapon?.critBonus ?? 0) + (gear.points?.crit ?? 0) + buffs.crit,
    critDamageBonus: t?.critDamageBonus ?? 0,
    blockPierce: t?.blockPierce ?? 0,
    flatDamageBonus: 0,
    nextHitBonus: buffs.nextHit,
    equipmentWeight,   // Real equipment weight for initiative calc
    // Обереги уворота и ответа — со всего надетого, не только с этого
    // оружия, и за вычетом минус-оберегов противника (правило «Апехи»).
    antiDodgeBonus: charmBalance(gear.antiDodge, opponentGear.minus.antiDodge),
    antiCounterBonus: charmBalance(gear.antiCounter, opponentGear.minus.antiCounter),
    // №76: перевес оберегов считается со знаком — минус-оберег сверх чужого оберега тоже решает.
    dodgeCharmEdge: gear.antiDodge - opponentGear.minus.antiDodge,
    counterCharmEdge: gear.antiCounter - opponentGear.minus.antiCounter,
    // Дима 13.11: урон с оружием в руках (и рукопашным тоже) от мастерства
    // исп. оружия, голыми руками от кулачного боя.
    // Травма v8 режет итоговый множитель: −5% лёгкая, −10% средняя.
    outgoingDamageMultiplier: (1 + intox.outgoingDamage + (buffActive ? char.barBuffDamage : 0) + buffs.damage
      + Math.min(MASTERY_DAMAGE_CAP, masteryBalance(gear, opponentGear, !t ? 'fist' : 'weapon'))) * injuryEffects(char, now).damage,
    // Та же прибавка мастерства отдельно: синий и красный удар бьют без неё (Дима 15.12).
    damageMastery: Math.min(MASTERY_DAMAGE_CAP, masteryBalance(gear, opponentGear, !t ? 'fist' : 'weapon')) * injuryEffects(char, now).damage,
    // №95 (Nobody 12.11): из стрелкового антиметкость цели сверх своей меткости
    // мешает попасть; перевес 250% антиметкости — не попасть вовсе.
    rangedAccEdge: (t?.maxRange ?? 1) > 1 ? (gear.mastery.accuracy ?? 0) - (opponentGear.minusMastery.accuracy ?? 0) : undefined,
    // Дима 11.11 и 13.11: сила работает целиком с 250% кулачного боя (свой минус
    // минус кулачки у противника) с любым оружием, иначе рандом.
    strMastery: masteryBalance(gear, opponentGear, 'fist'),
  }
}

export function buildDefenderSnapshot(
  char: CharacterWithStats,
  equippedArmor: ItemWithTemplate[],
  gear: GearBonuses,
  antiSkillLevel = 0,
  equippedWeapon?: ItemWithTemplate | null,  // нужен для ответки
  /** Надетое у того, кто бьёт: его минус-обереги срезают наши. */
  opponentGear: GearBonuses = EMPTY_GEAR,
): DefenderSnapshot {
  const buffs = buffTotals(parseActiveEffects(char.activeEffects))
  const s = withEffectStats(withGearStats(withPetBonus(char.stats!, char.pets), gear), buffs)
  const effectiveArmor = equippedArmor.map(a => applyUpgradeModifiers(a.template, ((a.upgradeModifiersJson as Partial<Record<UpgradeKind, number>> | null) ?? {}), a.statAllocation, a.socketsJson))
  const totalArmor   = effectiveArmor.reduce((sum, a) => sum + a.armor, 0) * (1 + buffs.armor)
  // Оберег крита: броня с очками вещи (как раньше) плюс обереги остальных
  // вещей — оружия, щита (правка 26.10).
  const armorAntiCritBase = equippedArmor.reduce((sum, a) => sum + Math.max(0, a.template.antiCrit ?? 0), 0)
  const antiCrit     = charmBalance(effectiveArmor.reduce((sum, a) => sum + Math.max(0, a.antiCrit), 0) + (gear.antiCrit - armorAntiCritBase), opponentGear.minus.antiCrit)
  const blockBonus   = equippedArmor.reduce((sum, a) => sum + (a.template.blockBonus ?? 0), 0)
  const dodgeBonus   = equippedArmor.reduce((sum, a) => sum + (a.template.dodgeBonus ?? 0), 0)
  const armorWeight  = equippedArmor.reduce((sum, a) => sum + a.weight, 0)
  const antiLuck     = charmBalance(gear.antiLuck, opponentGear.minus.antiLuck)
  // Базовый урон для ответки (оружие защитника или кулаки)
  const wMin = equippedWeapon?.template.minDamage ?? 2
  const wMax = equippedWeapon?.template.maxDamage ?? 5
  return {
    agi: s.agi, rea: s.rea, end: s.end, luck: s.luck, agr: s.agr, level: char.battleLevel,
    aluck: (s as { aluck?: number }).aluck ?? 0,
    armor: totalArmor, dodgeBonus, antiCrit, blockBonus, armorWeight,
    reflectShare: buffs.reflect,
    antiSkillLevel,
    antiCounterDefense: 0, antiLuck,
    luckCharmEdge: gear.antiLuck - opponentGear.minus.antiLuck,
    critCharmEdge: effectiveArmor.reduce((sum, a) => sum + Math.max(0, a.antiCrit), 0) + (gear.antiCrit - armorAntiCritBase) - opponentGear.minus.antiCrit,
    // Мастерство защиты как оберег: своё минус минус-защита противника. С 24.12 (Дима)
    // урон само не режет, а поднимает шанс, что сработает броня.
    defenseMastery: masteryBalance(gear, opponentGear, 'defense'),
    incomingDamageMultiplier: 1 - buffs.resist,
    injuryDodgeMultiplier: injuryEffects(char).dodge,
    minDamage: wMin, maxDamage: wMax,
  }
}

// ---------------------------------------------------------------
// Zonal helpers
// ---------------------------------------------------------------
// Преобразуем экипированную броню в форму для расчёта брони по зоне.
export function armorListFromEquipped(equippedArmor: ItemWithTemplate[], char?: { activeEffects?: unknown }, weapons: (ItemWithTemplate | null | undefined)[] = []): EquipArmorLike[] {
  const armorBuff = 1 + buffTotals(parseActiveEffects(char?.activeEffects)).armor
  const armorOf = (it: ItemWithTemplate) => armorBuff * applyUpgradeModifiers(it.template, ((it.upgradeModifiersJson as Partial<Record<UpgradeKind, number>> | null) ?? {}), it.statAllocation, it.socketsJson).armor
  // 15.11 (Nobody, Дима): броня вкладывается в любую вещь. У кольца, амулета и
  // оружия своей зоны нет — их броня делится поровну на все зоны тела.
  const worn = equippedArmor.map(it => {
    const slot = it.armorSlot ?? it.template.armorSlot ?? null
    return { armor: armorOf(it), slot, spread: !slot || !BODY_ARMOR_SLOTS.has(slot), zone: chosenArmorZone(it.armorZone) }
  })
  const held = weapons.filter((it): it is ItemWithTemplate => !!it && it.template.type === 'WEAPON')
    .map(it => ({ armor: armorOf(it), slot: null, spread: true, zone: chosenArmorZone(it.armorZone) }))
  return [...worn, ...held]
}

// Обмен ударами: attacker бьёт по своим зонам, defender блокирует свои зоны.
// Возвращает результаты ударов, суммарный урон защитнику и суммарную ответку атакующему.
export type HandStrikeResult = ZonalAttackResult & { sourceHand: AttackHand; weaponId: string | null; intercepted?: boolean }

export function executeStrikes(params: {
  attackerSnap: AttackerSnapshot
  attackerSnaps?: Partial<Record<AttackHand, AttackerSnapshot>>
  weaponIds?: Partial<Record<AttackHand, string | null>>
  defenderSnap: DefenderSnapshot
  defenderSnaps?: Partial<Record<AttackHand, DefenderSnapshot>>
  zoneArmorFor: (zone: BodyZone) => number
  attackZones: BodyZone[]
  attackHands?: AttackHand[]
  blockedZones: BodyZone[]
  defenderHp: number
  /** Ответка только в пределах оружия защитника: без пистолета через всё поле не ответить (обращение 20). */
  counterReach?: { distance: number; range: number }
  /** Удар по помощнику или собаке: сами фигуры не отвечают, и в журнал ответка не пишется. */
  noCounter?: boolean
  /** Помощник принял удар на себя: здоровье хозяина не тронуто, вторая рука бьёт дальше. */
  intercept?: (damage: number) => boolean
}): { results: HandStrikeResult[]; damageToDefender: number; counterToAttacker: number } {
  const results: HandStrikeResult[] = []
  let damageToDefender = 0
  let counterToAttacker = 0
  let hpLeft = params.defenderHp
  // Свиток прорыва действует один раз: вторая рука того же хода его уже не получает.
  let nextHitLeft = true
  // Двуручное держат обеими руками (Дима 30.11): за ход один удар — из него, без кулака второй рукой.
  const twoHandedHand = (['LEFT_HAND', 'RIGHT_HAND'] as const).find(hand => params.attackerSnaps?.[hand]?.twoHanded)
  for (let index = 0; index < params.attackZones.length; index++) {
    if (hpLeft <= 0) break
    if (twoHandedHand && index > 0) break
    const zone = params.attackZones[index]
    const sourceHand = twoHandedHand ?? params.attackHands?.[index] ?? (index === 1 ? 'RIGHT_HAND' : 'LEFT_HAND')
    const handSnap = params.attackerSnaps?.[sourceHand] ?? params.attackerSnap
    const attackerSnap = nextHitLeft && handSnap.nextHitBonus
      ? { ...handSnap, outgoingDamageMultiplier: (handSnap.outgoingDamageMultiplier ?? 1) + handSnap.nextHitBonus }
      : handSnap
    const defenderSnap = params.defenderSnaps?.[sourceHand] ?? params.defenderSnap
    const r = resolveZonalAttack(attackerSnap, defenderSnap, {
      zone, blockedZones: params.blockedZones, zoneArmor: params.zoneArmorFor(zone),
    })
    // Дима 12.11: «от пистолета не должен быть ответ» — стрелковое не отвечает
    // совсем, рукопашное только вплотную (counter.maxDistance; 0 — по дальности оружия).
    const maxDistance = BalanceConfig.counter.maxDistance
    const counterLimit = !params.counterReach ? Infinity
      : maxDistance <= 0 ? params.counterReach.range
      : params.counterReach.range > maxDistance ? -1 : maxDistance
    if (r.counterDamage > 0 && (params.noCounter || (params.counterReach && params.counterReach.distance > counterLimit))) {
      r.counterDamage = 0
      r.logParts = r.logParts.map(part => part.replace(/ \+ ответка \d+/, ''))
    }
    if (r.hit && !r.dodge && !r.block) {
      damageToDefender += r.finalDamage
      const intercepted = params.intercept?.(r.finalDamage) ?? false
      if (intercepted) (r as HandStrikeResult).intercepted = true
      else hpLeft = Math.max(0, hpLeft - r.finalDamage)
      // Выбитый этим ударом уже не отвечает.
      if (hpLeft <= 0 && r.counterDamage > 0) {
        r.counterDamage = 0
        r.logParts = r.logParts.map(part => part.replace(/ \+ ответка \d+/, ''))
      }
      nextHitLeft = false
      // Отражение не ответка: не зависит от дальности и само не отражается.
      const reflected = roundDamage(r.finalDamage * (defenderSnap.reflectShare ?? 0))
      if (reflected > 0) {
        counterToAttacker += reflected
        r.logParts.push(`отражение ${reflected}`)
      }
    }
    if (r.counterDamage > 0) counterToAttacker += r.counterDamage
    results.push({ ...r, sourceHand, weaponId: params.weaponIds?.[sourceHand] ?? null })
  }
  return { results, damageToDefender, counterToAttacker }
}

// Зональный износ: списываем прочность у брони в зонах, куда попали.
async function applyZonalArmorWear(
  equippedArmor: ItemWithTemplate[],
  hitZones: BodyZone[]
): Promise<void> {
  if (hitZones.length === 0 || equippedArmor.length === 0) return
  // Считаем число попаданий по каждой зоне
  const counts = new Map<BodyZone, number>()
  for (const z of hitZones) counts.set(z, (counts.get(z) ?? 0) + 1)

  // Одна вещь прикрывает несколько зон (перчатки — обе руки): износ копится
  // по вещи и пишется один раз, иначе вторая зона затирала первую.
  const lostByItem = new Map<ItemWithTemplate, number>()
  const armorList = armorListFromEquipped(equippedArmor)
  for (const [zone, n] of counts) {
    // находим первый предмет, прикрывающий зону
    const idx = equippedArmor.findIndex((_, i) => {
      const el = armorList[i]
      return el.slot != null && armorOfZone([el], zone) > 0
    })
    if (idx === -1) continue
    const item = equippedArmor[idx]
    const lost = rollWear(n, BalanceConfig.durability.armorLossPerHit)
    if (lost > 0) lostByItem.set(item, (lostByItem.get(item) ?? 0) + lost)
  }
  for (const [item, lost] of lostByItem) {
    await ItemsRepository.updateDurability(item.id, Math.max(0, item.durabilityCurrent - lost))
  }
}

// ---------------------------------------------------------------
// Bot snapshot builders (simplified)
// ---------------------------------------------------------------
/**
 * Бот оберегов и мастерств не носит, но минусы игрока против него работают, как
 * против голого игрока (№284): минус-оберег уворота сбивает попадание, антиметкость
 * сбивает выстрел (250% — стрелок не попадает). До 16.12 бот их не замечал.
 */
export function buildBotAttackerSnapshot(botStats: Record<string, number>, botEquip: Record<string, unknown>, opponentGear: GearBonuses = EMPTY_GEAR): AttackerSnapshot {
  const w = botEquip.weapon as Record<string, number> | undefined
  return {
    dodgeCharmEdge: -opponentGear.minus.antiDodge,
    counterCharmEdge: -opponentGear.minus.antiCounter,
    rangedAccEdge: (w?.maxRange ?? 1) > 1 ? -opponentGear.minusMastery.accuracy : undefined,
    str: botStats.str ?? 3, acc: botStats.acc ?? 3, agi: botStats.agi ?? 3,
    rea: botStats.rea ?? 2, luck: botStats.luck ?? 1, agr: botStats.agr ?? 1, end: botStats.end ?? 3,
    weaponSkillLevel: 1,
    minDamage: w?.minDamage ?? 3,
    maxDamage: w?.maxDamage ?? 8,
    weaponAccuracy: w?.accuracy ?? 0.65,
    critBonus: 0, critDamageBonus: 0, blockPierce: 0, flatDamageBonus: 0,
    equipmentWeight: 0,
    antiDodgeBonus: 0,
    antiCounterBonus: 0,
  }
}

/** opponentGear — надетое на бьющем: его минус-обереги крита и удачи открывают уворот бота (№284). */
export function buildBotDefenderSnapshot(botStats: Record<string, number>, level = 1, opponentGear: GearBonuses = EMPTY_GEAR): DefenderSnapshot {
  return {
    critCharmEdge: -opponentGear.minus.antiCrit,
    luckCharmEdge: (botStats.antiLuck ?? 0) - opponentGear.minus.antiLuck,
    agi: botStats.agi ?? 2, rea: botStats.rea ?? 2, end: botStats.end ?? 2, agr: botStats.agr ?? 1, level,
    luck: botStats.luck ?? 1,
    armor: botStats.armor ?? 2,
    dodgeBonus: 0, antiCrit: 0, blockBonus: 0, armorWeight: 0,
    antiSkillLevel: 0,
    antiCounterDefense: 0, antiLuck: botStats.antiLuck ?? 0,
    minDamage: botStats.minDamage ?? 3, maxDamage: botStats.maxDamage ?? 8,
  }
}

// ---------------------------------------------------------------
// Save weapon skill exp to DB (shared helper)
// After WSK=20, overflow exp builds antiSkillLevel (WRES)
// ---------------------------------------------------------------
// ---------------------------------------------------------------
// BattleService
// ---------------------------------------------------------------
export function assertIntoxicationAllowsBattle(character: Pick<CharacterWithStats, 'alcoholLevel' | 'alcoholUpdatedAt'> & { traumaUntil?: Date | null } & InjuryState): void {
  // «Кровавая травма» после отбитой осады: сутки без боёв.
  if (character.traumaUntil && character.traumaUntil > new Date()) {
    const until = new Date(character.traumaUntil.getTime() + 3 * 3_600_000).toISOString().slice(11, 16)
    throw new AppError(ErrorCode.CHARACTER_IN_BATTLE, `Кровавая травма: в бой можно после ${until} по Москве`, 409)
  }
  // Травмы v8: с тяжёлой бои закрыты целиком, лечение в больнице или ЧМЦ.
  if (blocksCombat(character)) {
    throw new AppError(ErrorCode.CHARACTER_IN_BATTLE, 'Тяжёлая травма: бои закрыты до выздоровления. Лечение — в больнице или ЧМЦ', 409)
  }
  const state = intoxicationModifiers(decayedAlcohol(character.alcoholLevel, character.alcoholUpdatedAt))
  if (!state.canBattle) throw new AppError(ErrorCode.BAR_TOO_DRUNK, 'Character is too drunk to fight', 409)
}

/** Боец раунда, каким его видят фигуры: вещи и ход. Общее у дуэли и группового боя. */
interface RoundFighter {
  char: CharacterWithStats
  weaponLeft: ItemWithTemplate | null
  weaponRight: ItemWithTemplate | null
  armor: ItemWithTemplate[]
  turn: ZonalTurnInput
}

/** Удар бойца по чужому помощнику или собаке на поле. */
interface FigureHit { actor: LiveParticipant; owner: LiveParticipant; kind: CompanionKind; r: HandStrikeResult }

/** Защита цели для удара по формулам бойца: игрок, бот, помощник в вещах или обычная фигура. */
interface StrikeTarget {
  gear: GearBonuses
  hp: number
  blocked: BodyZone[]
  armorOf: (zone: BodyZone) => number
  defence: (attackerGear: GearBonuses) => DefenderSnapshot
}

/** Одетый помощник в раунде: его вещи и что в них изнашивать. */
interface DressedRound { me: DressedHelper; zones: BodyZone[]; used: Set<ItemWithTemplate> }

/** Вещи вызванных помощников; раздетые в списке не появляются и бьются, как раньше. */
async function loadDressed(participants: readonly LiveParticipant[]): Promise<Map<string, DressedRound>> {
  const out = new Map<string, DressedRound>()
  for (const part of participants) {
    if (!part.helper?.dressed || !part.helper.summoned || !part.helper.alive) continue
    const me = await loadDressedHelper(part.helper.id, part.helper.level)
    if (me) out.set(part.participantId, { me, zones: [], used: new Set() })
  }
  return out
}

/** Износ вещей помощника по тем же правилам, что у хозяина. */
async function wearDressed(dressed: Map<string, DressedRound>): Promise<void> {
  for (const { me, zones, used } of dressed.values()) {
    for (const weapon of used) {
      const lost = rollWear(1, BalanceConfig.durability.weaponLossPerBattle)
      if (lost > 0) await ItemsRepository.updateDurability(weapon.id, Math.max(0, weapon.durabilityCurrent - lost))
    }
    await applyZonalArmorWear(me.armor, zones)
  }
}

/** Защита фигуры: помощник в вещах держит удар, как боец, остальные — как бот их уровня. */
function figureTarget(owner: CompanionOwner, kind: CompanionKind, dressed: DressedRound | undefined): StrikeTarget {
  const hp = (kind === 'helper' ? owner.helper : owner.dog)!.hp
  if (kind === 'helper' && dressed) {
    const { char, armor, gear, weaponLeft, weaponRight } = dressed.me
    const list = armorListFromEquipped(armor, char, [weaponLeft, weaponRight])
    return { gear, hp, blocked: [], armorOf: zone => armorOfZone(list, zone), defence: attacker => buildDefenderSnapshot(char, armor, gear, 0, weaponLeft, attacker) }
  }
  return { gear: EMPTY_GEAR, hp, blocked: [], armorOf: () => 1, defence: () => buildBotDefenderSnapshot({ ...companionDefenceStats(owner, kind), armor: 1 }) }
}

const weaponOf = (me: DressedHelper, hand: AttackHand) => hand === 'RIGHT_HAND' ? me.weaponRight : me.weaponLeft
/** Дальность помощника: самое дальнобойное, что у него в руках. */
const helperRange = (dressed: DressedRound | undefined) => dressed
  ? Math.max(weaponRangeOf(dressed.me.weaponLeft), weaponRangeOf(dressed.me.weaponRight)) : 1

/**
 * Удары одетого помощника по формулам бойца: по удару с каждой руки с оружием,
 * без оружия один кулаком. Тактика двигает урон, как и раньше.
 */
function helperGearStrikes(tactic: LiveHelper['tactic'], dressed: DressedRound, target: StrikeTarget, distance: number): CompanionStrike[] {
  const { me } = dressed
  const armed = (['LEFT_HAND', 'RIGHT_HAND'] as const).filter(hand => weaponOf(me, hand))
  const hands = (armed.length ? armed : ['LEFT_HAND' as const]).filter(hand => weaponRangeOf(weaponOf(me, hand)) >= distance)
  if (hands.length === 0) return []
  const share = COMBAT_HELPER.tactics[tactic].damage
  const snapOf = (hand: AttackHand) => {
    const snap = buildAttackerSnapshot(me.char, weaponOf(me, hand), 0, me.armor, me.gear, target.gear)
    return { ...snap, outgoingDamageMultiplier: (snap.outgoingDamageMultiplier ?? 1) * share, damageMastery: (snap.damageMastery ?? 0) * share }
  }
  const snaps = Object.fromEntries(hands.map(hand => [hand, snapOf(hand)])) as Partial<Record<AttackHand, AttackerSnapshot>>
  const res = executeStrikes({
    attackerSnap: snaps[hands[0]]!, attackerSnaps: snaps,
    weaponIds: { LEFT_HAND: me.weaponLeft?.id ?? null, RIGHT_HAND: me.weaponRight?.id ?? null },
    // Помощник не получает ни ответки, ни отражения: сам по себе он их и раньше не ловил.
    defenderSnap: { ...target.defence(me.gear), reflectShare: 0 },
    zoneArmorFor: target.armorOf,
    attackZones: hands.map(() => randomZone()), attackHands: hands,
    blockedZones: target.blocked, defenderHp: target.hp, noCounter: true,
  })
  return res.results.map(r => {
    const hit = r.hit && !r.dodge && !r.block
    const weapon = weaponOf(me, r.sourceHand)
    if (hit && weapon) dressed.used.add(weapon)
    return {
      hit, crit: r.crit, damage: hit ? r.finalDamage : 0, rawDamage: r.rawDamage, zone: r.zone, settled: true,
      block: r.block, blockPierced: r.blockPierced, weaponId: r.weaponId, sourceHand: r.sourceHand, log: r.logParts.join(', '),
    }
  })
}

/**
 * Чем помощник бьёт в этот ход: свой удар от уровня (только вплотную) или вещи.
 * Свой удар заменяет самый слабый из ударов вещами, если он сильнее: одетый
 * помощник не бывает слабее раздетого.
 */
function bestHelperStrikes(natural: CompanionStrike | null, gear: CompanionStrike[]): CompanionStrike[] {
  if (gear.length === 0) return natural ? [natural] : []
  if (!natural?.hit) return gear
  const weakest = gear.reduce((low, strike, index) => strike.damage < gear[low].damage ? index : low, 0)
  return natural.damage > gear[weakest].damage ? gear.map((strike, index) => index === weakest ? natural : strike) : gear
}

/** Защита игрока от удара помощника вещами: блоки, раны и обереги работают, как против бойца. */
function fighterTarget(part: LiveParticipant, me: RoundFighter): StrikeTarget {
  const gear = gearOf([me.weaponLeft, me.weaponRight, ...me.armor])
  const list = armorListFromEquipped(me.armor, me.char, [me.weaponLeft, me.weaponRight])
  return {
    gear, hp: part.hpCurrent, blocked: me.turn.blockZones,
    armorOf: woundedArmor(part, zone => armorOfZone(list, zone)),
    defence: attacker => buildDefenderSnapshot(me.char, me.armor, gear, 0, me.weaponLeft, attacker),
  }
}

/** Живая чужая фигура на поле с таким адресом, иначе null. */
function enemyFigure(state: LiveBattleState, actor: LiveParticipant, targetId: string | undefined) {
  const parsed = parseCompanionId(targetId)
  const owner = parsed && state.participants.find(p => p.participantId === parsed.ownerParticipantId)
  const body = owner && (parsed.kind === 'helper' ? owner.helper : owner.dog)
  return owner && body && owner.side !== actor.side && body.summoned && body.alive && body.position
    ? { owner, body, kind: parsed.kind } : null
}

/**
 * Боец бьёт чужого помощника или собаку теми же формулами удара. Вернёт null, если цель не фигура; пустой список — не достал.
 */
async function strikeFigure(state: LiveBattleState, actor: LiveParticipant, me: RoundFighter, boardOf: () => PositionedParticipant[], dressed: Map<string, DressedRound>): Promise<FigureHit[] | null> {
  const target = enemyFigure(state, actor, me.turn.targetParticipantId)
  if (!target) return null
  const { owner, body, kind } = target
  const board = boardOf()
  const actorCell = { ...board.find(p => p.participantId === actor.participantId)!, isAlive: true }
  const targetCell = board.find(p => p.participantId === me.turn.targetParticipantId)
  const reach = targetCell && me.turn.attackHands.every(hand => canAttackTarget(
    actorCell, targetCell, board,
    weaponRangeOf(hand === 'RIGHT_HAND' ? me.weaponRight : me.weaponLeft),
  ))
  if (!reach) return []
  const wl = (me.weaponLeft?.template.weaponType ?? 'MELEE') as Parameters<typeof WeaponSkillsRepository.findOrCreate>[1]
  const wr = (me.weaponRight?.template.weaponType ?? 'MELEE') as Parameters<typeof WeaponSkillsRepository.findOrCreate>[1]
  const [sl, sr] = await Promise.all([WeaponSkillsRepository.findOrCreate(me.char.id, wl), WeaponSkillsRepository.findOrCreate(me.char.id, wr)])
  const gear = gearOf([me.weaponLeft, me.weaponRight, ...me.armor])
  const outfit = kind === 'helper' ? dressed.get(owner.participantId) : undefined
  const defender = figureTarget(owner, kind, outfit)
  const aL = buildAttackerSnapshot(me.char, me.weaponLeft, sl.skillLevel, me.armor, gear, defender.gear)
  const aR = buildAttackerSnapshot(me.char, me.weaponRight, sr.skillLevel, me.armor, gear, defender.gear)
  const res = executeStrikes({
    attackerSnap: aL,
    attackerSnaps: { LEFT_HAND: aL, RIGHT_HAND: aR },
    weaponIds: { LEFT_HAND: me.weaponLeft?.id ?? null, RIGHT_HAND: me.weaponRight?.id ?? null },
    defenderSnap: defender.defence(gear),
    zoneArmorFor: defender.armorOf,
    attackZones: me.turn.attackZones,
    attackHands: me.turn.attackHands,
    blockedZones: [],
    defenderHp: body.hp,
    noCounter: true,
  })
  for (const r of res.results) {
    if (r.hit && !r.dodge && !r.block) {
      damageCompanion(body, r.finalDamage)
      outfit?.zones.push(r.zone)
      actor.hitsLanded++
      recordWeaponDamage(actor, r.sourceHand === 'RIGHT_HAND' ? me.weaponRight : me.weaponLeft, r.finalDamage)
    }
  }
  actor.damageDealt += res.damageToDefender
  return res.results.map(r => ({ actor, owner, kind, r }))
}

/**
 * Помощники и собаки на поле ходят сами, как боты (правка 28.10). Здоровье и раны
 * бойцов меняет прямо в состоянии боя, зоны попаданий пишет в hitZones для износа.
 */
function figuresAct(
  state: LiveBattleState,
  owners: LiveParticipant[],
  fighters: ReadonlyMap<string, RoundFighter>,
  hitZones: Map<string, BodyZone[]>,
  board: () => PositionedParticipant[],
  dressed: Map<string, DressedRound>,
): CompanionEvent[] {
  /** Свой удар фигуры: в случайную зону, броня зоны режет его и изнашивается (№114). */
  const settle = (hit: CompanionStrike, armor: EquipArmorLike[], defence: number) => {
    const zone = randomZone()
    hit.rawDamage = hit.damage
    // Броня срабатывает с тем же шансом, что и от удара игрока (Дима 24.12).
    hit.damage = companionDamageHp(hit.damage, Math.random() < calcArmorChance(defence) ? calcArmorFlat(armorOfZone(armor, zone), 0) : 0)
    hit.zone = zone
    hit.settled = true
  }
  const events: CompanionEvent[] = []
  for (const owner of owners) {
    for (const kind of ['helper', 'dog'] as const) {
      const outfit = kind === 'helper' ? dressed.get(owner.participantId) : undefined
      const enemies = [
        ...state.participants.filter(p => p.side !== owner.side && p.isAlive && !p.isSurrendered)
          .map(p => ({ id: p.participantId, side: p.side, position: p.position })),
        ...companionCells(state.participants.filter(p => p.side !== owner.side))
          .map(c => ({ id: c.participantId, side: c.side, position: c.position })),
      ]
      const event = companionTurn({
        owner, kind, enemies,
        ownerTargetId: fighters.get(owner.participantId)?.turn.targetParticipantId ?? null,
        board,
        range: kind === 'helper' ? helperRange(outfit) : 1,
        hits: target => {
          const from = (kind === 'helper' ? owner.helper : owner.dog)!.position!
          const distance = gridDistance(from, target.position)
          const figure = parseCompanionId(target.id)
          const victimOwner = state.participants.find(p => p.participantId === (figure?.ownerParticipantId ?? target.id))!
          const victim = figure ? undefined : fighters.get(target.id)
          const victimOutfit = figure?.kind === 'helper' ? dressed.get(figure.ownerParticipantId) : undefined
          const natural = distance <= 1 ? companionStrike(owner, kind) : null
          // №114 (Amadeus 14.11): пёс и пит бьют игрока в случайную зону, броня зоны
          // режет урон и изнашивается. Одетого помощника вещи прикрывают так же.
          if (natural?.hit && victim) {
            const items = [victim.weaponLeft, victim.weaponRight, ...victim.armor]
            settle(natural, armorListFromEquipped(victim.armor, victim.char, [victim.weaponLeft, victim.weaponRight]), masteryBalance(gearOf(items), EMPTY_GEAR, 'defense'))
          } else if (natural?.hit && victimOutfit) {
            const { me } = victimOutfit
            settle(natural, armorListFromEquipped(me.armor, me.char, [me.weaponLeft, me.weaponRight]), masteryBalance(me.gear, EMPTY_GEAR, 'defense'))
          }
          if (kind !== 'helper' || !outfit) return natural ? [natural] : []
          return bestHelperStrikes(natural, helperGearStrikes(owner.helper!.tactic, outfit, figure
            ? figureTarget(victimOwner, figure.kind, victimOutfit)
            : fighterTarget(victimOwner, victim!), distance))
        },
        strike: (targetId, hit) => {
          if (!hit.hit) return
          const body = kind === 'helper' ? owner.helper! : owner.dog!
          const victimCtx = parseCompanionId(targetId) ? undefined : fighters.get(targetId)
          if (victimCtx && hit.zone) {
            const zones = hitZones.get(targetId) ?? []
            zones.push(hit.zone)
            hitZones.set(targetId, zones)
          }
          body.damageDealt += hit.damage
          const other = parseCompanionId(targetId)
          if (other) {
            const otherOwner = state.participants.find(p => p.participantId === other.ownerParticipantId)
            const otherBody = otherOwner && (other.kind === 'helper' ? otherOwner.helper : otherOwner.dog)
            if (otherBody) damageCompanion(otherBody, hit.damage)
            if (other.kind === 'helper' && hit.zone) dressed.get(other.ownerParticipantId)?.zones.push(hit.zone)
            return
          }
          const victim = state.participants.find(p => p.participantId === targetId)
          if (!victim) return
          // Дима 18.12: ранит, как удар игрока (с 14.11 по №114 их удар зону только изнашивал).
          if (victimCtx && hit.zone) {
            const stripped = registerWound(victim, hit.zone, hit.damage, armsHolding(victimCtx.weaponLeft, victimCtx.weaponRight))
            if (stripped) hit.note = stripped
          }
          victim.hpCurrent = Math.max(0, victim.hpCurrent - hit.damage)
          victim.damageReceived += hit.damage
          victim.hitsTaken++
          victim.isAlive = victim.hpCurrent > 0
        },
      })
      if (event) events.push(event)
    }
  }
  return events
}

/** Журнал: удары бойцов по чужим фигурам и ходы самих фигур. */
function figureTurnRecords(battleId: string, state: LiveBattleState, hits: FigureHit[], events: CompanionEvent[]) {
  const roundNumber = state.roundNumber
  return [
    ...hits.map(t => ({
      battleId, roundNumber,
      actorCharId: t.actor.characterId ?? null,
      ...(t.kind === 'helper' ? { targetHelperId: t.owner.helper?.id } : { targetPetId: t.owner.dog?.id }),
      action: 'ATTACK' as BattleAction,
      weaponId: t.r.weaponId, sourceHand: t.r.sourceHand, zone: t.r.zone,
      hit: t.r.hit, dodge: t.r.dodge, block: t.r.block, crit: t.r.crit,
      rawDamage: t.r.rawDamage, finalDamage: t.r.finalDamage,
      logLine: t.r.logParts.join(', '),
    })),
    ...events.flatMap(e => companionEventRecords(battleId, roundNumber, e, targetId => {
      const other = parseCompanionId(targetId)
      if (!other) return { targetCharId: state.participants.find(p => p.participantId === targetId)?.characterId ?? null }
      const otherOwner = state.participants.find(p => p.participantId === other.ownerParticipantId)
      return other.kind === 'helper' ? { targetHelperId: otherOwner?.helper?.id } : { targetPetId: otherOwner?.dog?.id }
    })),
  ]
}

/**
 * Переодевание в бою — шаг F7 Этапа 4.
 *
 * Применяется ДО загрузки оружия и брони раунда: снаряжение меняют, чтобы
 * оно подействовало в этом же ходу, иначе смена оружия стоила бы очко и не
 * давала ничего до следующего раунда.
 *
 * Цена уже снята бюджетом в normalizeTurn: здесь только сама подмена.
 */
async function applyTurnSwaps(
  characterId: string,
  part: LiveParticipant,
  turn: ZonalTurnInput,
): Promise<string[]> {
  const notes: string[] = []

  if (turn.swapWeapon) {
    const { hand, itemInstanceId } = turn.swapWeapon
    const other: AttackHand = hand === 'LEFT_HAND' ? 'RIGHT_HAND' : 'LEFT_HAND'
    const forget = (h: AttackHand) => {
      if (h === 'LEFT_HAND') { part.leftWeaponInstanceId = undefined; part.weaponInstanceId = undefined } else part.rightWeaponInstanceId = undefined
    }
    const occupied = await ItemsRepository.findEquippedBySlot(characterId, hand)
    if (itemInstanceId === SWAP_FISTS) {
      // №217: убрать оружие и бить рукой — стрелковое снимают, чтобы драться врукопашную.
      if (occupied && occupied.template.type === 'WEAPON') {
        await ItemsRepository.unequip(occupied.id)
        notes.push(`Убрал оружие: ${occupied.template.name}, бьёт рукой`)
      }
      if (occupied && isTwoHanded(occupied.template)) forget(other)
      forget(hand)
    } else {
      const item = await ItemsRepository.findInstanceById(itemInstanceId)
      if (!item || item.ownerId !== characterId || item.template.type !== 'WEAPON' || item.status === 'BROKEN' || item.status === 'DELETED' || item.helperId) {
        throw new AppError(ErrorCode.BATTLE_INVALID_ACTION, 'Оружие недоступно', 400)
      }
      // Рука занята — прежнее оружие уходит в сумку, иначе в одной руке оказалось бы два.
      if (occupied && occupied.id !== item.id) await ItemsRepository.unequip(occupied.id)
      const otherHeld = await ItemsRepository.findEquippedBySlot(characterId, other)
      if (otherHeld && (otherHeld.id === item.id || isTwoHanded(item.template) || isTwoHanded(otherHeld.template))) {
        if (otherHeld.id !== item.id) await ItemsRepository.unequip(otherHeld.id)
        forget(other)
      }
      await ItemsRepository.equip(item.id, hand)
      if (hand === 'LEFT_HAND') {
        part.leftWeaponInstanceId = item.id
        part.weaponInstanceId = item.id
      } else {
        part.rightWeaponInstanceId = item.id
      }
      notes.push(`Сменил оружие: ${item.template.name}`)
    }
  }

  if (turn.swapArmor) {
    const item = await ItemsRepository.findInstanceById(turn.swapArmor.itemInstanceId)
    const slot = item?.template.armorSlot
    if (!item || item.ownerId !== characterId || item.template.type !== 'ARMOR' || !slot || item.status === 'BROKEN' || item.status === 'DELETED' || item.helperId) {
      throw new AppError(ErrorCode.BATTLE_INVALID_ACTION, 'Броня недоступна', 400)
    }
    const occupied = await ItemsRepository.findEquippedBySlot(characterId, slot)
    if (occupied && occupied.id !== item.id) await ItemsRepository.unequip(occupied.id)
    await ItemsRepository.equip(item.id, slot)
    notes.push(`Сменил броню: ${item.template.name}`)
  }

  return notes
}

/**
 * Переодевание в дуэли и групповом бою (Дима 03.12: «в бою переодеться
 * нельзя, кнопка есть, а не работает»). Ход с переодеванием ждёт конца
 * раунда, и раньше раунд эти поля не читал: очко хода снималось, а вещи
 * оставались прежними. Теперь смена применяется в начале раунда, до того
 * как бой загрузит оружие и броню, и пишется в журнал.
 */
async function applyPendingSwaps(battleId: string, roundNumber: number, part: LiveParticipant, characterId: string, utilityUsed: boolean) {
  const turn = part.pendingTurn
  if (utilityUsed || !turn || (!turn.swapWeapon && !turn.swapArmor)) return
  let notes: string[]
  try {
    notes = await applyTurnSwaps(characterId, part, turn)
  } catch (err) {
    logger.warn({ battleId, characterId, err }, 'battle swap skipped')
    return
  }
  for (const note of notes) {
    await prisma.battleTurn.create({ data: {
      battleId, roundNumber, actorCharId: characterId, action: 'CHANGE_WEAPON' as BattleAction,
      hit: false, dodge: false, block: false, crit: false, rawDamage: 0, finalDamage: 0, logLine: note,
    } })
  }
}

/** Кто дерётся: имя, уровень и оружие бойца или бота — для экрана боя и для зрителя. */
function loadParticipantProfiles(participants: { id: string; characterId: string | null; botId: string | null }[], live?: { participants?: LiveParticipant[] } | null) {
  return Promise.all(participants.map(async participant => {
    if (participant.characterId) {
      const character = await prisma.character.findUnique({
        where: { id: participant.characterId },
        select: {
          nickname: true,
          avatar: true,
          gender: true,
          battleLevel: true,
          activeEffects: true,
          stats: { select: { str: true, agi: true, rea: true, acc: true, end: true, luck: true, agr: true } },
          pets: true,
          items: {
            where: { isEquipped: true, status: { not: 'DELETED' }, template: { type: 'WEAPON' } },
            select: { armorSlot: true, template: { select: { name: true, code: true, weaponType: true, maxRange: true } } },
          },
        },
      })
      // Обращение №121: рейтинг виден в бою, как в профиле, тем же расчётом (статы + надетое).
      const [ratingStats, worn] = await Promise.all([
        prisma.characterStats.findUnique({ where: { characterId: participant.characterId } }),
        prisma.itemInstance.findMany({
          where: { ownerId: participant.characterId, isEquipped: true, status: { not: 'DELETED' } },
          include: { template: true },
        }),
      ])
      const primary = character?.items.find(item => item.armorSlot === 'LEFT_HAND') ?? character?.items.find(item => item.armorSlot == null)
      const secondary = character?.items.find(item => item.armorSlot === 'RIGHT_HAND')
      // Дима 17.11: «в бою не видно броню противника». Та же броня по зонам, что считает бой
      // (вещи, их очки и камни, бафы), без половины выносливости — как на своей карточке.
      const armorList = armorListFromEquipped(
        worn.filter(item => item.template.type !== 'WEAPON'), character ?? undefined,
        worn.filter(item => item.template.type === 'WEAPON'),
      )
      const zoneArmor = Object.fromEntries(BODY_ZONES.map(zone => [zone, Math.round(armorOfZone(armorList, zone))]))
      // Обращение №219 и осада 03.12: половина выносливости ложится бронёй на
      // каждую зону, и её не было видно. Выносливость та же, что берёт бой:
      // своя, с вещей, собаки и бафов.
      const end = character?.stats
        ? withEffectStats(withGearStats(withPetBonus(character.stats, character.pets), gearOf(worn.filter(item => item.status !== 'BROKEN' && item.status !== 'CONSUMED'))), buffTotals(parseActiveEffects(character.activeEffects))).end
        : 0
      const endArmor = Math.round(calcArmorFlat(0, end))
      return {
        zoneArmor,
        endArmor,
        participantId: participant.id,
        name: character?.nickname ?? 'Боец',
        level: character?.battleLevel ?? 0,
        rating: ratingStats ? await characterRating(participant.characterId) : null,
        avatar: character?.avatar ?? null,
        gender: character?.gender ?? null,
        primaryHand: primary?.template.name ?? null,
        secondaryHand: secondary?.template.name ?? null,
        primaryWeaponCode: primary?.template.code ?? null,
        secondaryWeaponCode: secondary?.template.code ?? null,
        primaryWeaponType: primary?.template.weaponType ?? null,
        secondaryWeaponType: secondary?.template.weaponType ?? null,
        primaryRange: primary?.template.maxRange ?? 1,
        secondaryRange: secondary?.template.maxRange ?? 1,
        stats: character?.stats ?? null,
      }
    }
    const stored = participant.botId ? await prisma.bot.findUnique({
      where: { id: participant.botId }, select: { name: true, battleLevel: true, equipment: true, stats: true, hpMax: true },
    }) : null
    // Бот пригорода под силу игрока (задача 203): карточка показывает того же бота, что бьётся.
    const bot = stored ? scaleBot(stored, live?.participants?.find(p => p.participantId === participant.id)?.botScale) : null
    const equipment = bot?.equipment && typeof bot.equipment === 'object' && !Array.isArray(bot.equipment)
      ? bot.equipment as Record<string, unknown> : {}
    const mainWeapon = typeof equipment.mainWeapon === 'string' ? equipment.mainWeapon
      : typeof equipment.weaponName === 'string' ? equipment.weaponName
      : equipment.weapon && typeof equipment.weapon === 'object' ? 'Оружие' : null
    const botWeapon = equipment.weapon && typeof equipment.weapon === 'object'
      ? equipment.weapon as Record<string, unknown> : {}
    // У ботов в базе оружие задано только цифрами. Чтобы карточка показывала,
    // чем он бьёт (игроки не видели пистолет у бандита), достраиваем вид по дальности.
    const reach = typeof botWeapon.maxRange === 'number' ? botWeapon.maxRange : 1
    const shown = typeof botWeapon.code === 'string'
      ? { code: botWeapon.code, type: typeof botWeapon.weaponType === 'string' ? botWeapon.weaponType : null, name: mainWeapon }
      : reach >= 3 ? { code: 'weapon_pistol_pm', type: 'PISTOL', name: 'Дальнобойное оружие бота' }
      : (bot?.battleLevel ?? 1) >= 2 ? { code: 'weapon_pipe_basic', type: 'CLUB', name: 'Труба' }
      : { code: 'weapon_fists', type: 'MELEE', name: 'Кулаки' }
    const botStatsRaw = bot?.stats && typeof bot.stats === 'object' && !Array.isArray(bot.stats) ? bot.stats as Record<string, unknown> : {}
    const botFallbackArmor = typeof botStatsRaw.armor === 'number' ? botStatsRaw.armor : 2
    return {
      zoneArmor: Object.fromEntries(BODY_ZONES.map(zone => [zone, Math.round(botArmorOfZone(equipment, zone, botFallbackArmor))])),
      endArmor: Math.round(calcArmorFlat(0, typeof botStatsRaw.end === 'number' ? botStatsRaw.end : 0)),
      participantId: participant.id,
      name: bot?.name ?? 'Противник',
      level: bot?.battleLevel ?? 0,
      rating: bot ? calcBotRating(bot.stats && typeof bot.stats === 'object' && !Array.isArray(bot.stats) ? bot.stats as Record<string, unknown> : {}, equipment, bot) : null,
      avatar: typeof equipment.avatar === 'string' ? equipment.avatar : null,
      gender: null,
      primaryHand: mainWeapon === 'Оружие' || !mainWeapon ? shown.name : mainWeapon,
      secondaryHand: null,
      primaryWeaponCode: shown.code,
      secondaryWeaponCode: null,
      primaryWeaponType: shown.type,
      secondaryWeaponType: null,
      primaryRange: Math.max(1, reach),
      secondaryRange: 1,
      stats: bot?.stats && typeof bot.stats === 'object' && !Array.isArray(bot.stats) ? bot.stats as Record<string, number> : null,
    }
  }))
}

export const BattleService = {
  // -------------------------------------------------------
  // Start PvE
  // -------------------------------------------------------
  /**
   * opts.botScale: во сколько раз бот сильнее шаблона (пригород, задача 203).
   * opts.outskirts: бот пригорода — опыт за него без суточного снижения (Дима 15.12).
   */
  async startPve(userId: string, botCode: string, opts: { botScale?: number; outskirts?: boolean } = {}) {
    const char = await CharactersRepository.findByUserId(userId)
    if (!char) throw new AppError(ErrorCode.CHARACTER_NOT_FOUND, 'Персонаж не найден', 404)
    assertIntoxicationAllowsBattle(char)
    if (!char.stats) throw AppError.internal('Character stats missing')
    if (char.status === 'IN_BATTLE') throw new AppError(ErrorCode.CHARACTER_IN_BATTLE, 'Вы уже в бою', 400)

    const stored = await prisma.bot.findUnique({ where: { code: botCode, isActive: true } })
    if (!stored) throw AppError.notFound('Bot', botCode)
    const botScale = opts.botScale && opts.botScale > 1 ? opts.botScale : undefined
    const bot = scaleBot(stored, botScale)
    // Задача 235: первые бои начинаются вплотную, чтобы первый же ход был ударом.
    const novice = !opts.outskirts && char.battleLevel <= BalanceConfig.pve.novice.maxLevel
    const closeStart = novice && char.battlesTotal < BalanceConfig.pve.novice.closeStartBattles

    const weapons = await ItemsRepository.findEquippedWeapons(char.id)
    const weapon = weapons.LEFT_HAND

    return withTransaction(async (tx) => {
      const claimed = await tx.character.updateMany({
        where: { id: char.id, status: 'ACTIVE', ...combatReady() },
        data: { status: 'IN_BATTLE' },
      })
      if (claimed.count !== 1) {
        throw new AppError(ErrorCode.CHARACTER_IN_BATTLE, 'Сейчас вы заняты: закончите смену или другое дело', 409)
      }

      // Create battle record
      const battle = await tx.battle.create({
        data: { type: 'PVE_BOT', status: 'ACTIVE', startedAt: new Date() },
      })

      // Create participant — player
      const playerPart = await tx.battleParticipant.create({
        data: {
          battleId: battle.id,
          characterId: char.id,
          side: 1,
          hpMax: char.hpMax,
          hpCurrent: char.hpCurrent,
        },
      })

      // Create participant — bot
      const botPart = await tx.battleParticipant.create({
        data: {
          battleId: battle.id,
          botId: bot.id,
          side: 2,
          hpMax: bot.hpMax,
          hpCurrent: bot.hpMax,
        },
      })

      // Character was claimed atomically before battle creation.

      // Snapshot the server-authoritative pocket at battle start.
      const pocketItemIds = await loadBattlePocket(char)
      const helper = await loadCombatHelper(char.id)
      const dog = await loadCombatDog(char.id)
      const liveState: LiveBattleState = {
        battleId: battle.id,
        type: 'PVE_BOT',
        roundNumber: 1,
        status: 'active',
        roundDeadline: Date.now() + TURN_TIMEOUT_MS,
        distance: 6,
        grid: BATTLE_GRID,
        ...(opts.outskirts ? { outskirts: true } : {}),
        ...(novice ? { novice: true } : {}),
        participants: [
          {
            participantId: playerPart.id,
            characterId: char.id,
            hpCurrent: char.hpCurrent,
            hpMax: char.hpMax,
            side: 1,
            isAlive: true,
            isSurrendered: false,
            hasActedThisRound: false,
            weaponInstanceId: weapon?.id,
            leftWeaponInstanceId: weapons.LEFT_HAND?.id,
            rightWeaponInstanceId: weapons.RIGHT_HAND?.id,
            pocketItemIds,
            helper,
            dog,
            damageDealt: 0, damageReceived: 0, healedTotal: 0, hitsTaken: 0, hitsLanded: 0,
            skippedTurns: 0,
            position: closeStart ? { x: 4, y: 5 } : teamSpawnPositions(1, 1)[0],
          },
          {
            participantId: botPart.id,
            botId: bot.id,
            ...(botScale ? { botScale } : {}),
            hpCurrent: bot.hpMax,
            hpMax: bot.hpMax,
            side: 2,
            isAlive: true,
            isSurrendered: false,
            hasActedThisRound: false,
            damageDealt: 0, damageReceived: 0, healedTotal: 0, hitsTaken: 0, hitsLanded: 0,
            skippedTurns: 0,
            position: closeStart ? { x: 5, y: 5 } : teamSpawnPositions(2, 1)[0],
          },
        ],
      }
      syncGridDistance(liveState)
      await BattleRedis.setState(battle.id, liveState)

      audit('battle.started', { battleId: battle.id, type: 'PVE_BOT', characterId: char.id, botCode })
      return { battleId: battle.id, state: liveState }
    })
  },

  // -------------------------------------------------------
  // Create PvP Duel
  // -------------------------------------------------------
  async createPvpDuel(userId: string, levelMin?: number, levelMax?: number) {
    const char = await CharactersRepository.findByUserId(userId)
    if (!char) throw new AppError(ErrorCode.CHARACTER_NOT_FOUND, 'Персонаж не найден', 404)
    assertIntoxicationAllowsBattle(char)
    if (char.status === 'IN_BATTLE') throw new AppError(ErrorCode.CHARACTER_IN_BATTLE, 'Вы уже в бою', 400)

    const lMin = levelMin ?? Math.max(1, char.battleLevel - 2)
    const lMax = levelMax ?? Math.min(99, char.battleLevel + 2)

    return withTransaction(async tx => {
      const claimed = await tx.character.updateMany({
        where: { id: char.id, status: 'ACTIVE', ...combatReady() },
        data: { status: 'IN_BATTLE' },
      })
      if (claimed.count !== 1) {
        throw new AppError(ErrorCode.CHARACTER_IN_BATTLE, 'Сейчас вы заняты: закончите смену или другое дело', 409)
      }

      const battle = await tx.battle.create({
        data: {
          type: 'PVP_DUEL',
          status: 'WAITING_PLAYERS',
          levelMin: lMin,
          levelMax: lMax,
        },
      })

      await tx.battleParticipant.create({
        data: {
          battleId: battle.id,
          characterId: char.id,
          side: 1,
          hpMax: char.hpMax,
          hpCurrent: char.hpCurrent,
        },
      })

      return { battleId: battle.id, status: 'WAITING_PLAYERS', levelMin: lMin, levelMax: lMax }
    })
  },

  // -------------------------------------------------------
  // Командный бой: сбор состава и старт
  // -------------------------------------------------------

  /** Открыть командный бой. Создатель встаёт в первую сторону. */
  async createTeamBattle(userId: string, perSide: number) {
    const char = await CharactersRepository.findByUserId(userId)
    if (!char) throw new AppError(ErrorCode.CHARACTER_NOT_FOUND, 'Персонаж не найден', 404)
    assertIntoxicationAllowsBattle(char)
    if (char.status === 'IN_BATTLE') throw new AppError(ErrorCode.CHARACTER_IN_BATTLE, 'Вы уже в бою', 400)
    if (!Number.isInteger(perSide) || perSide < 1 || perSide > TEAM_MAX_PER_SIDE) {
      throw new AppError(ErrorCode.BATTLE_INVALID_ACTION, `Team size must be 1..${TEAM_MAX_PER_SIDE}`, 422)
    }

    return withTransaction(async tx => {
      const claimed = await tx.character.updateMany({
        where: { id: char.id, status: 'ACTIVE', ...combatReady() },
        data: { status: 'IN_BATTLE' },
      })
      if (claimed.count !== 1) {
        throw new AppError(ErrorCode.CHARACTER_IN_BATTLE, 'Сейчас вы заняты: закончите смену или другое дело', 409)
      }
      const battle = await tx.battle.create({
        data: {
          type: 'CLAN',
          status: 'WAITING_PLAYERS',
          levelMin: Math.max(1, char.battleLevel - 5),
          levelMax: Math.min(99, char.battleLevel + 5),
          // Размер стороны держим в поле раундов до старта: отдельной
          // колонки под состав в схеме нет, а плодить миграцию ради
          // одного числа дороже, чем переиспользовать существующее.
          roundCount: perSide,
        },
      })
      await tx.battleParticipant.create({
        data: { battleId: battle.id, characterId: char.id, side: 1, hpMax: char.hpMax, hpCurrent: char.hpCurrent },
      })
      return { battleId: battle.id, status: 'WAITING_PLAYERS', perSide, side: 1 }
    })
  },

  /** Встать в одну из сторон открытого боя. */
  async joinTeamBattle(userId: string, battleId: string, side: number) {
    const char = await CharactersRepository.findByUserId(userId)
    if (!char) throw new AppError(ErrorCode.CHARACTER_NOT_FOUND, 'Персонаж не найден', 404)
    assertIntoxicationAllowsBattle(char)
    if (char.status === 'IN_BATTLE') throw new AppError(ErrorCode.CHARACTER_IN_BATTLE, 'Вы уже в бою', 400)
    if (side !== 1 && side !== 2) throw new AppError(ErrorCode.BATTLE_INVALID_ACTION, 'Side must be 1 or 2', 422)

    const battle = await prisma.battle.findUnique({ where: { id: battleId }, include: { participants: true } })
    if (!battle) throw AppError.notFound('Battle', battleId)
    if (battle.type !== 'CLAN') throw new AppError(ErrorCode.BATTLE_INVALID_ACTION, 'Not a team battle', 400)
    if (battle.status !== 'WAITING_PLAYERS') throw new AppError(ErrorCode.BATTLE_NOT_ACTIVE, 'Battle already started', 400)
    if (battle.participants.some(p => p.characterId === char.id)) {
      throw new AppError(ErrorCode.CONFLICT, 'Вы уже в этом бою', 400)
    }
    if (char.battleLevel < battle.levelMin || char.battleLevel > battle.levelMax) {
      throw new AppError(ErrorCode.CONFLICT, `Требуется уровень ${battle.levelMin}–${battle.levelMax}`, 400)
    }
    const perSide = battle.roundCount || 1
    if (battle.participants.filter(p => p.side === side).length >= perSide) {
      throw new AppError(ErrorCode.CONFLICT, 'Эта сторона уже набрана', 409)
    }

    return withTransaction(async tx => {
      const claimed = await tx.character.updateMany({
        where: { id: char.id, status: 'ACTIVE', ...combatReady() },
        data: { status: 'IN_BATTLE' },
      })
      if (claimed.count !== 1) {
        throw new AppError(ErrorCode.CHARACTER_IN_BATTLE, 'Сейчас вы заняты: закончите смену или другое дело', 409)
      }
      await tx.battleParticipant.create({
        data: { battleId, characterId: char.id, side, hpMax: char.hpMax, hpCurrent: char.hpCurrent },
      })
      const total = await tx.battleParticipant.count({ where: { battleId } })
      return { battleId, side, joined: total, perSide }
    })
  },

  /** Запустить бой: обе стороны должны быть непустыми. */
  async startTeamBattle(userId: string, battleId: string) {
    const char = await CharactersRepository.findByUserId(userId)
    if (!char) throw new AppError(ErrorCode.CHARACTER_NOT_FOUND, 'Персонаж не найден', 404)

    const battle = await prisma.battle.findUnique({ where: { id: battleId }, include: { participants: true } })
    if (!battle) throw AppError.notFound('Battle', battleId)
    if (battle.type !== 'CLAN') throw new AppError(ErrorCode.BATTLE_INVALID_ACTION, 'Not a team battle', 400)
    if (battle.status !== 'WAITING_PLAYERS') throw new AppError(ErrorCode.BATTLE_NOT_ACTIVE, 'Battle already started', 400)
    if (!battle.participants.some(p => p.characterId === char.id)) {
      throw new AppError(ErrorCode.BATTLE_NOT_PARTICIPANT, 'Not a participant', 403)
    }
    const sideOne = battle.participants.filter(p => p.side === 1)
    const sideTwo = battle.participants.filter(p => p.side === 2)
    if (sideOne.length === 0 || sideTwo.length === 0) {
      throw new AppError(ErrorCode.BATTLE_INVALID_ACTION, 'Обе стороны должны быть заняты', 409)
    }

    return this.beginTeamState(battleId)
  },

  /**
   * Построить живое состояние командного боя и открыть его.
   *
   * Вынесено из startTeamBattle, потому что боёв за территорию касается тот
   * же код: заявку назначает воркер, и без этого шага бой существовал бы
   * только строками в базе. Ровно это и случилось в Этапе 4 — участники
   * оставались IN_BATTLE навсегда, а заявка навсегда в статусе BATTLE.
   *
   * Живое состояние помечается типом CLAN независимо от типа боя в базе:
   * тип в состоянии выбирает резолвер раунда, и командный бой за район
   * считается тем же кодом, что и клановый. Тип TERRITORY в базе нужен
   * воркеру заявок, а не боевому движку.
   */
  /** Командный бой; siege — осада Дома бригад: забор на поле и двор защитников. */
  async beginTeamState(battleId: string, opts: { siege?: boolean } = {}) {
    const battle = await prisma.battle.findUnique({
      where: { id: battleId }, include: { participants: true },
    })
    if (!battle) throw AppError.notFound('Battle', battleId)
    const sideOne = battle.participants.filter(p => p.side === 1)
    const sideTwo = battle.participants.filter(p => p.side === 2)
    if (sideOne.length === 0 || sideTwo.length === 0) {
      throw new AppError(ErrorCode.BATTLE_INVALID_ACTION, 'Обе стороны должны быть заняты', 409)
    }

    const spawnsOne = teamSpawnPositions(1, sideOne.length, opts.siege)
    const spawnsTwo = teamSpawnPositions(2, sideTwo.length, opts.siege)

    const participants: LiveParticipant[] = []
    for (const [side, members, spawns] of [[1, sideOne, spawnsOne], [2, sideTwo, spawnsTwo]] as const) {
      for (const [index, member] of members.entries()) {
        const memberChar = await CharactersRepository.findById(member.characterId!)
        const weapons = memberChar
          ? await ItemsRepository.findEquippedWeapons(memberChar.id)
          : { LEFT_HAND: null, RIGHT_HAND: null }
        participants.push({
          participantId: member.id,
          characterId: member.characterId!,
          hpCurrent: member.hpCurrent,
          hpMax: member.hpMax,
          side,
          isAlive: true,
          isSurrendered: false,
          hasActedThisRound: false,
          weaponInstanceId: weapons.LEFT_HAND?.id,
          leftWeaponInstanceId: weapons.LEFT_HAND?.id,
          rightWeaponInstanceId: weapons.RIGHT_HAND?.id,
          pocketItemIds: memberChar ? await loadBattlePocket(memberChar) : [],
          helper: memberChar ? await loadCombatHelper(memberChar.id) : undefined,
          dog: memberChar ? await loadCombatDog(memberChar.id) : undefined,
          damageDealt: 0, damageReceived: 0, healedTotal: 0, hitsTaken: 0, hitsLanded: 0,
          skippedTurns: 0,
          position: spawns[index],
        })
      }
    }

    const liveState: LiveBattleState = {
      battleId,
      type: 'CLAN',
      roundNumber: 1,
      status: 'active',
      roundDeadline: Date.now() + TURN_TIMEOUT_MS,
      grid: BATTLE_GRID,
      participants,
      // Осада: забор — неподвижные «занятые» клетки, как бочки дуэли.
      ...(opts.siege ? { arena: null, obstacles: SIEGE_WALL.map(cell => ({ ...cell })) } : {}),
    }
    syncGridDistance(liveState)
    await BattleRedis.setState(battleId, liveState)
    await prisma.battle.update({
      where: { id: battleId },
      data: { status: 'ACTIVE', startedAt: new Date(), roundCount: 0 },
    })
    return { battleId, status: 'ACTIVE', participants: participants.length }
  },

  /**
   * Открыть дуэль по готовой записи: двое участников, стороны 1 и 2.
   * Нужна заявкам с таймером — их стартует воркер, а не второй игрок,
   * поэтому живое состояние строится из базы, как у командного боя.
   */
  async beginDuelState(battleId: string, opts: { ambush?: AmbushInfo } = {}) {
    const battle = await prisma.battle.findUnique({ where: { id: battleId }, include: { participants: true } })
    if (!battle) throw AppError.notFound('Battle', battleId)
    const one = battle.participants.find(p => p.side === 1)
    const two = battle.participants.find(p => p.side === 2)
    if (!one?.characterId || !two?.characterId) {
      throw new AppError(ErrorCode.BATTLE_INVALID_ACTION, 'Для дуэли нужны двое', 409)
    }
    const participants: LiveParticipant[] = []
    for (const [part, side] of [[one, 1], [two, 2]] as const) {
      const fighter = await CharactersRepository.findById(part.characterId!)
      // Засада (№196) остаётся один на один: помощников и собак в неё не берут.
      const figures = fighter && !opts.ambush
      const weapons = fighter ? await ItemsRepository.findEquippedWeapons(fighter.id) : { LEFT_HAND: null, RIGHT_HAND: null }
      participants.push({
        participantId: part.id,
        characterId: part.characterId!,
        hpCurrent: part.hpCurrent,
        hpMax: part.hpMax,
        side,
        isAlive: true,
        isSurrendered: false,
        hasActedThisRound: false,
        weaponInstanceId: weapons.LEFT_HAND?.id,
        leftWeaponInstanceId: weapons.LEFT_HAND?.id,
        rightWeaponInstanceId: weapons.RIGHT_HAND?.id,
        pocketItemIds: fighter ? await loadBattlePocket(fighter) : [],
        helper: figures ? await loadCombatHelper(fighter.id) : undefined,
        dog: figures ? await loadCombatDog(fighter.id) : undefined,
        damageDealt: 0, damageReceived: 0, healedTotal: 0, hitsTaken: 0, hitsLanded: 0,
        skippedTurns: 0,
        position: teamSpawnPositions(side, 1)[0],
      })
    }
    const liveState: LiveBattleState = {
      battleId,
      type: 'PVP_DUEL',
      roundNumber: 1,
      status: 'active',
      roundDeadline: Date.now() + TURN_TIMEOUT_MS,
      distance: 6,
      grid: BATTLE_GRID,
      participants,
      ...(opts.ambush ? { ambush: opts.ambush } : {}),
    }
    // Удачная засада: первый раунд цель застигнута врасплох — ход за неё уже
    // сделан, без ударов и блоков. Таймер её не трогает, пропуском это не считается.
    if (opts.ambush?.surprise) {
      const target = participants.find(p => p.characterId === opts.ambush!.targetId)
      if (target) {
        target.pendingTurn = normalizeTurn({ stance: 'defense4', idle: 'surprised' })
        target.pendingAction = 'surprised'
        target.hasActedThisRound = true
      }
    }
    await BattleRedis.setState(battleId, liveState)
    await prisma.battle.update({ where: { id: battleId }, data: { status: 'ACTIVE', startedAt: new Date() } })
    return { battleId, status: 'ACTIVE', participants: 2 }
  },

  /** Открытые командные бои, к которым можно присоединиться. */
  async listTeamBattles() {
    const battles = await prisma.battle.findMany({
      where: { type: 'CLAN', status: 'WAITING_PLAYERS' },
      include: { participants: true },
      orderBy: { createdAt: 'desc' },
      take: 30,
    })
    const characterIds = battles.flatMap(b => b.participants.map(p => p.characterId).filter(Boolean) as string[])
    const characters = await prisma.character.findMany({
      where: { id: { in: characterIds } },
      select: { id: true, nickname: true, battleLevel: true },
    })
    const byId = new Map(characters.map(c => [c.id, c]))
    return {
      items: battles.map(b => ({
        battleId: b.id,
        perSide: b.roundCount || 1,
        levelMin: b.levelMin,
        levelMax: b.levelMax,
        sides: [1, 2].map(side => ({
          side,
          members: b.participants
            .filter(p => p.side === side)
            .map(p => byId.get(p.characterId ?? '') ?? { id: p.characterId, nickname: '—', battleLevel: 0 }),
        })),
      })),
    }
  },

  // -------------------------------------------------------
  // Accept PvP Duel
  // -------------------------------------------------------
  async acceptPvpDuel(userId: string, battleId: string) {
    const char = await CharactersRepository.findByUserId(userId)
    if (!char) throw new AppError(ErrorCode.CHARACTER_NOT_FOUND, 'Персонаж не найден', 404)
    assertIntoxicationAllowsBattle(char)
    if (char.status === 'IN_BATTLE') throw new AppError(ErrorCode.CHARACTER_IN_BATTLE, 'Вы уже в бою', 400)

    const battle = await prisma.battle.findUnique({
      where: { id: battleId },
      include: { participants: true },
    })
    if (!battle) throw AppError.notFound('Battle', battleId)
    if (battle.status !== 'WAITING_PLAYERS') throw new AppError(ErrorCode.BATTLE_NOT_ACTIVE, 'Duel not open for joining', 400)
    if (battle.participants.some(p => p.characterId === char.id)) {
      throw new AppError(ErrorCode.CONFLICT, 'Вы уже в этой дуэли', 400)
    }
    // Проверка уровневого диапазона
    if (char.battleLevel < battle.levelMin || char.battleLevel > battle.levelMax) {
      throw new AppError(ErrorCode.CONFLICT, `Требуется уровень ${battle.levelMin}–${battle.levelMax}`, 400)
    }

    const weapons = await ItemsRepository.findEquippedWeapons(char.id)
    const weapon = weapons.LEFT_HAND
    const opponentPart = battle.participants[0]

    return withTransaction(async (tx) => {
      const claimedCharacter = await tx.character.updateMany({
        where: { id: char.id, status: 'ACTIVE', ...combatReady() },
        data: { status: 'IN_BATTLE' },
      })
      if (claimedCharacter.count !== 1) {
        throw new AppError(ErrorCode.CHARACTER_IN_BATTLE, 'Сейчас вы заняты: закончите смену или другое дело', 409)
      }

      const claimedBattle = await tx.battle.updateMany({
        where: { id: battleId, status: 'WAITING_PLAYERS' },
        data: { status: 'ACTIVE', startedAt: new Date() },
      })
      if (claimedBattle.count !== 1) {
        throw new AppError(ErrorCode.BATTLE_NOT_ACTIVE, 'Duel is no longer open', 409)
      }

      // Capture the created participant ID.
      const newParticipant = await tx.battleParticipant.create({
        data: {
          battleId: battle.id,
          characterId: char.id,
          side: 2,
          hpMax: char.hpMax,
          hpCurrent: char.hpCurrent,
        },
      })
      const opponentChar = await CharactersRepository.findById(opponentPart.characterId!)
      const oppWeapons = opponentChar ? await ItemsRepository.findEquippedWeapons(opponentChar.id) : { LEFT_HAND: null, RIGHT_HAND: null }
      const oppWeapon = oppWeapons.LEFT_HAND
      const opponentPocketItemIds = opponentChar ? await loadBattlePocket(opponentChar) : []
      const pocketItemIds = await loadBattlePocket(char)
      const [hostHelper, hostDog, helper, dog] = [
        await loadCombatHelper(opponentPart.characterId!), await loadCombatDog(opponentPart.characterId!),
        await loadCombatHelper(char.id), await loadCombatDog(char.id),
      ]

      const liveState: LiveBattleState = {
        battleId: battle.id,
        type: 'PVP_DUEL',
        roundNumber: 1,
        status: 'active',
        roundDeadline: Date.now() + TURN_TIMEOUT_MS,
        distance: 6,
        grid: BATTLE_GRID,
        participants: [
          {
            participantId: opponentPart.id,
            characterId: opponentPart.characterId!,
            hpCurrent: opponentPart.hpCurrent,
            hpMax: opponentPart.hpMax,
            side: 1,
            isAlive: true,
            isSurrendered: false,
            hasActedThisRound: false,
            weaponInstanceId: oppWeapon?.id,
            leftWeaponInstanceId: oppWeapons.LEFT_HAND?.id,
            rightWeaponInstanceId: oppWeapons.RIGHT_HAND?.id,
            pocketItemIds: opponentPocketItemIds,
            helper: hostHelper,
            dog: hostDog,
            damageDealt: 0, damageReceived: 0, healedTotal: 0, hitsTaken: 0, hitsLanded: 0,
            skippedTurns: 0,
            position: teamSpawnPositions(1, 1)[0],
          },
          {
            participantId: newParticipant.id, // FIX: use actual ID
            characterId: char.id,
            hpCurrent: char.hpCurrent,
            hpMax: char.hpMax,
            side: 2,
            isAlive: true,
            isSurrendered: false,
            hasActedThisRound: false,
            weaponInstanceId: weapon?.id,
            leftWeaponInstanceId: weapons.LEFT_HAND?.id,
            rightWeaponInstanceId: weapons.RIGHT_HAND?.id,
            pocketItemIds,
            helper,
            dog,
            damageDealt: 0, damageReceived: 0, healedTotal: 0, hitsTaken: 0, hitsLanded: 0,
            skippedTurns: 0,
            position: teamSpawnPositions(2, 1)[0],
          },
        ],
      }
      await BattleRedis.setState(battle.id, liveState)
      return { battleId: battle.id, status: 'ACTIVE' }
    })
  },

  // -------------------------------------------------------
  // Get battle state
  // -------------------------------------------------------
  /** Смена тактики боевого помощника по ходу боя (как в «Апехе»):
   *  действует со следующего раунда и запоминается на будущие бои. */
  /**
   * Вызвать помощника или собаку на поле (правка заказчика 28.10). Фигура
   * встаёт на клетку справа от хозяина (занято — дальше вправо, потом ряды
   * сверху вниз) и со следующего раунда ходит и бьёт сама. Хода хозяина
   * вызов не тратит. С 02.01 (Дима) вызывают и в дуэли; в засаде по-прежнему нельзя.
   */
  async summonCompanion(battleId: string, userId: string, kind: CompanionKind) {
    const char = await CharactersRepository.findByUserId(userId)
    if (!char) throw new AppError(ErrorCode.CHARACTER_NOT_FOUND, 'Персонаж не найден', 404)
    const lockToken = await BattleRedis.acquireLock(battleId, BATTLE_LOCK_TTL_MS)
    if (!lockToken) throw new AppError(ErrorCode.BATTLE_LOCK_FAILED, 'Бой занят расчётом, повторите', 409)
    try {
      const state = await BattleRedis.getState<LiveBattleState>(battleId)
      if (!state || state.status !== 'active') throw new AppError(ErrorCode.BATTLE_NOT_ACTIVE, 'Бой уже закончился', 409)
      if (state.ambush) throw new AppError(ErrorCode.BATTLE_INVALID_ACTION, 'В засаде бьются один на один', 409)
      const part = state.participants.find(p => p.characterId === char.id)
      if (!part) throw new AppError(ErrorCode.BATTLE_NOT_PARTICIPANT, 'Вы не участвуете в этом бою', 403)
      if (!part.isAlive || part.isSurrendered) throw new AppError(ErrorCode.BATTLE_INVALID_ACTION, 'Вы выбыли из боя', 409)
      const body = kind === 'helper' ? part.helper : part.dog
      if (!body) {
        throw new AppError(ErrorCode.BATTLE_INVALID_ACTION, kind === 'helper'
          ? 'Боевого помощника нет или он спит без подписки'
          : 'Собаки нет или она голодная: сытая собака выходит в бой', 409)
      }
      if (body.summoned) throw new AppError(ErrorCode.BATTLE_INVALID_ACTION, body.alive ? 'Уже на поле' : 'Выбит до конца боя', 409)
      if (!body.alive) throw new AppError(ErrorCode.BATTLE_INVALID_ACTION, 'Выбит до конца боя', 409)
      const cell = summonCell(part.position, part.side, positionedParticipants(state))
      if (!cell) throw new AppError(ErrorCode.BATTLE_INVALID_ACTION, 'На поле нет свободной клетки', 409)
      body.summoned = true
      body.position = cell
      await BattleRedis.setState(battleId, state)
      return { kind, position: cell, hp: body.hp, hpMax: body.hpMax }
    } finally {
      await BattleRedis.releaseLock(battleId, lockToken)
    }
  },

  async setHelperTactic(battleId: string, userId: string, tactic: 'ATTACK' | 'STANDARD' | 'DEFENSIVE') {
    const char = await CharactersRepository.findByUserId(userId)
    if (!char) throw new AppError(ErrorCode.CHARACTER_NOT_FOUND, 'Персонаж не найден', 404)
    const state = await BattleRedis.getState<LiveBattleState>(battleId)
    if (!state || state.status !== 'active') throw new AppError(ErrorCode.BATTLE_NOT_ACTIVE, 'Бой уже закончился', 409)
    const part = state.participants.find(p => p.characterId === char.id)
    if (!part) throw new AppError(ErrorCode.BATTLE_NOT_PARTICIPANT, 'Вы не участвуете в этом бою', 403)
    if (!part.helper) throw new AppError(ErrorCode.BATTLE_INVALID_ACTION, 'В этом бою с вами нет помощника', 409)
    part.helper.tactic = tactic
    await BattleRedis.setState(battleId, state)
    await prisma.helper.update({ where: { id: part.helper.id }, data: { tactic } })
    return { tactic, helper: part.helper }
  },

  async getBattle(battleId: string, userId: string) {
    const char = await CharactersRepository.findByUserId(userId)
    if (!char) throw new AppError(ErrorCode.CHARACTER_NOT_FOUND, 'Персонаж не найден', 404)

    const battle = await prisma.battle.findUnique({
      where: { id: battleId },
      include: { participants: true, turns: { orderBy: { roundNumber: 'asc' }, take: 50 } },
    })
    if (!battle) throw AppError.notFound('Battle', battleId)
    if (!battle.participants.some(participant => participant.characterId === char.id)) {
      throw new AppError(ErrorCode.BATTLE_NOT_PARTICIPANT, 'Not a battle participant', 403)
    }

    const liveState = await BattleRedis.getState<LiveBattleState>(battleId)
    // Полоса дуэли и бочки видны с первого раунда, а не после первого хода.
    if (liveState?.participants?.length) ensureGridState(liveState)
    const participantProfiles = await loadParticipantProfiles(battle.participants, liveState)
    return { battle, liveState, participantProfiles, scene: await battleScene(battleId) }
  },

  /**
   * Бой глазами зрителя (заказчик 4.11: «кнопка Смотреть бой на чужих боях»).
   * Отдаём только перечисленные поля: живое состояние хранит и выбранный, но
   * ещё не сыгранный ход бойца, зритель не должен его подсказать сопернику.
   */
  async watchBattle(battleId: string, userId: string) {
    const char = await CharactersRepository.findByUserId(userId)
    if (!char) throw new AppError(ErrorCode.CHARACTER_NOT_FOUND, 'Персонаж не найден', 404)
    const battle = await prisma.battle.findUnique({ where: { id: battleId }, include: { participants: true } })
    if (!battle) throw AppError.notFound('Battle', battleId)
    if (battle.status !== 'ACTIVE' && battle.status !== 'FINISHED') {
      throw new AppError(ErrorCode.BATTLE_NOT_ACTIVE, 'Этот бой сейчас не идёт', 409)
    }
    const live = battle.status === 'ACTIVE' ? await BattleRedis.getState<LiveBattleState>(battleId) : null
    if (live?.participants?.length) ensureGridState(live)
    const companion = (body?: LiveHelper | LiveDog) => body && {
      name: body.name, hp: body.hp, hpMax: body.hpMax, alive: body.alive,
      damageDealt: body.damageDealt, position: body.position, summoned: body.summoned,
    }
    const profiles = await loadParticipantProfiles(battle.participants, live)
    return {
      battle: {
        id: battle.id, type: battle.type, status: battle.status, roundCount: battle.roundCount, maxRounds: battle.type === 'PVE_BOT' || battle.type === 'PVP_DUEL' ? BalanceConfig.battleRounds.duel : BalanceConfig.battleRounds.team,
        startedAt: battle.startedAt, finishedAt: battle.finishedAt,
        winnerSide: battle.participants.find(p => p.id === battle.winnerParticipantId)?.side ?? null,
        scene: await battleScene(battleId),
      },
      isMine: battle.participants.some(p => p.characterId === char.id),
      live: live && {
        roundNumber: live.roundNumber, roundDeadline: live.roundDeadline, arena: live.arena, obstacles: live.obstacles,
        participants: live.participants.map(p => ({
          participantId: p.participantId, side: p.side, hpCurrent: p.hpCurrent, hpMax: p.hpMax,
          isAlive: p.isAlive, isSurrendered: p.isSurrendered, hasActedThisRound: p.hasActedThisRound,
          damageDealt: p.damageDealt, damageReceived: p.damageReceived, position: p.position,
          wounds: p.wounds ?? {},
          helper: companion(p.helper), dog: companion(p.dog),
        })),
      },
      fighters: battle.participants.map(p => {
        const who = profiles.find(profile => profile.participantId === p.id)
        return {
          participantId: p.id, side: p.side, hpCurrent: p.hpCurrent, hpMax: p.hpMax,
          name: who?.name ?? 'Боец', level: who?.level ?? 0, rating: who?.rating ?? null, primaryHand: who?.primaryHand ?? null, secondaryHand: who?.secondaryHand ?? null,
          zoneArmor: who?.zoneArmor ?? null, endArmor: who?.endArmor ?? 0,
          damageDealt: p.damageDealt, damageReceived: p.damageReceived,
        }
      }),
    }
  },

  // -------------------------------------------------------
  // Submit action
  // -------------------------------------------------------
  async submitAction(
    userId: string,
    battleId: string,
    input: {
      action: string
      itemInstanceId?: string
      weaponHand?: AttackHand
      stance?: string
      attackZones?: string[]
      attackHands?: string[]
      blockZones?: string[]
      moveTo?: GridPosition
      targetParticipantId?: string
      /** Этап 4: переодевание в бою, часть обычного хода. */
      swapWeapon?: { hand: AttackHand; itemInstanceId: string }
      swapArmor?: { zone: BodyZone; itemInstanceId: string }
      /** Ход за бойца от таймера (battle-timeout.worker): из маршрута не приходит. */
      timeout?: boolean
    } | string,
    legacyTargetItemId?: string
  ) {
    // Обратная совместимость: поддерживаем и старую сигнатуру (action, itemId), и новый payload
    const payload = typeof input === 'string'
      ? { action: input, itemInstanceId: legacyTargetItemId }
      : input
    let action = payload.action
    const targetItemId = payload.itemInstanceId
    // Одна замена одной вещи за раунд (Дима 05.12): либо оружие, либо броня.
    if (typeof input !== 'string' && input.swapWeapon && input.swapArmor) {
      throw new AppError(ErrorCode.BATTLE_INVALID_ACTION, 'За раунд можно сменить одну вещь: оружие или броню', 400)
    }
    const weaponHand: AttackHand = payload.weaponHand ?? 'LEFT_HAND'

    const lockToken = await BattleRedis.acquireLock(battleId, BATTLE_LOCK_TTL_MS)
    if (!lockToken) throw new AppError(ErrorCode.BATTLE_LOCK_FAILED, 'Battle is processing, retry', 409)

    let lockLost = false
    const lockHeartbeat = setInterval(async () => {
      try {
        if (!(await BattleRedis.extendLock(battleId, lockToken, BATTLE_LOCK_TTL_MS))) lockLost = true
      } catch {
        lockLost = true
      }
    }, 5_000)
    lockHeartbeat.unref()

    try {
      const state = await BattleRedis.getState<LiveBattleState>(battleId)
      if (lockLost) throw new AppError(ErrorCode.BATTLE_LOCK_FAILED, 'Battle lock lost, retry', 409)
      if (!state) throw new AppError(ErrorCode.BATTLE_NOT_ACTIVE, 'Battle not found in state', 404)
      if (state.status !== 'active') throw new AppError(ErrorCode.BATTLE_NOT_ACTIVE, 'Battle is not active', 400)

      const char = await CharactersRepository.findByUserId(userId)
      if (!char || !char.stats) throw new AppError(ErrorCode.CHARACTER_NOT_FOUND, 'Персонаж не найден', 404)

      const playerPart = state.participants.find(p => p.characterId === char.id)
      if (!playerPart) throw new AppError(ErrorCode.BATTLE_NOT_PARTICIPANT, 'Not a participant', 403)
      if (!playerPart.isAlive) throw new AppError(ErrorCode.BATTLE_INVALID_ACTION, 'You are dead', 400)
      // Застигнутый засадой (№196) в первом раунде ходить не может, а сдаться может.
      const forcedIdle = playerPart.pendingAction === 'surprised'
      // Дима 24.12: замёрзший не сдаётся, стоит до конца боя. Иначе вышел из проигранного
      // боя и сразу вошёл в следующий.
      if (playerPart.frozen && action === 'surrender') {
        throw new AppError(ErrorCode.BATTLE_INVALID_ACTION, 'Вы замёрзли до конца боя: сдаться нельзя', 400)
      }
      if (playerPart.hasActedThisRound && !(action === 'surrender' && forcedIdle)) throw new AppError(ErrorCode.BATTLE_ACTION_TAKEN, 'Already acted this round', 400)

      // ── Anti-abuse: отслеживаем пропуски ────────────────
      // "block" без атаки — пассивный ход, считается как активный
      // Только явное бездействие (не block, attack, use_item, change_weapon, surrender) = пропуск
      // В текущей схеме все actions явные, поэтому skippedTurns не растёт здесь,
      // но обнуляем при любом активном действии для честности
      playerPart.skippedTurns = 0

      // ── Пропуск хода и заморозка (Дима 15.11) ───────────
      // Первый пропуск — стоит, второй за бой (даже не подряд) — замёрз до конца боя.
      const timedOut = typeof input !== 'string' && input.timeout === true
      if (playerPart.frozen && !timedOut) {
        throw new AppError(ErrorCode.BATTLE_INVALID_ACTION, 'Вы замёрзли до конца боя: пропущено два хода', 400)
      }
      // Новичок (задача 235): бот ждёт, пока тот разберётся, и не бьёт стоящего. 118 из
      // 316 новичков замерзали в первом бою, не выиграл ни один. Ушёл совсем — бой
      // сам закрывается поражением.
      if (timedOut && state.novice) {
        playerPart.missedTurns = (playerPart.missedTurns ?? 0) + 1
        if (playerPart.missedTurns < BalanceConfig.pve.novice.idleTurnsLimit) {
          state.roundDeadline = Date.now() + TURN_TIMEOUT_MS
          await BattleRedis.setState(battleId, state)
          return { waiting: true, roundNumber: state.roundNumber }
        }
        action = 'surrender'
      } else if (state.novice) playerPart.missedTurns = 0
      if (timedOut && !state.novice && !playerPart.frozen) {
        playerPart.missedTurns = (playerPart.missedTurns ?? 0) + 1
        if (playerPart.missedTurns >= FREEZE_AFTER_MISSED) playerPart.frozen = true
      }

      // ── Сдача ───────────────────────────────────────────
      if (action === 'surrender') {
        playerPart.isSurrendered = true
        playerPart.isAlive = false
        // Групповой бой сдача одного не заканчивает: он уходит с поля со своими
        // фигурами, остальные дерутся дальше. Раньше бой закрывался как дуэль с первым
        // попавшимся бойцом, даже своим.
        if (state.type === 'CLAN') {
          playerPart.pendingAction = undefined
          playerPart.pendingTurn = undefined
          if (playerPart.helper) playerPart.helper.summoned = false
          if (playerPart.dog) playerPart.dog.summoned = false
          await BattleRedis.setState(battleId, state)
          const over = teamOutcome(state as unknown as LiveTeamState).over
          if (over || state.participants.every(p => !p.isAlive || p.isSurrendered || p.hasActedThisRound)) {
            return await this._resolveRoundTeam(battleId, state)
          }
          return { waiting: true, surrendered: true, roundNumber: state.roundNumber }
        }
        state.status = 'finishing'
        await BattleRedis.setState(battleId, state)

        if (state.type === 'PVE_BOT') {
          const botPart = state.participants.find(p => p.botId)
          if (!botPart?.botId) throw AppError.internal('PvE opponent missing')
          const bot = await loadBotData(botPart.botId, botPart.botScale)
          const weapon = playerPart.weaponInstanceId
            ? await ItemsRepository.findInstanceById(playerPart.weaponInstanceId)
            : null
          const skill = await WeaponSkillsRepository.findOrCreate(
            char.id,
            (weapon?.template.weaponType ?? 'MELEE') as Parameters<typeof WeaponSkillsRepository.findOrCreate>[1],
          )
          return await this._finishPveBattle(
            battleId, state, char, bot, playerPart, botPart, null, weapon, skill.skillLevel,
          )
        }

        const opponentPart = state.participants.find(p => p.characterId && p.characterId !== char.id)
        if (!opponentPart?.characterId) throw AppError.internal('PvP opponent missing')
        const opponent = await CharactersRepository.findById(opponentPart.characterId)
        if (!opponent?.stats) throw AppError.internal('PvP opponent character missing')
        const [weapon1, weapon2] = await Promise.all([
          playerPart.weaponInstanceId ? ItemsRepository.findInstanceById(playerPart.weaponInstanceId) : Promise.resolve(null),
          opponentPart.weaponInstanceId ? ItemsRepository.findInstanceById(opponentPart.weaponInstanceId) : Promise.resolve(null),
        ])
        const [skill1, skill2] = await Promise.all([
          WeaponSkillsRepository.findOrCreate(char.id, (weapon1?.template.weaponType ?? 'MELEE') as Parameters<typeof WeaponSkillsRepository.findOrCreate>[1]),
          WeaponSkillsRepository.findOrCreate(opponent.id, (weapon2?.template.weaponType ?? 'MELEE') as Parameters<typeof WeaponSkillsRepository.findOrCreate>[1]),
        ])
        return await this._finishPvpBattle(
          battleId, state, char, opponent, playerPart, opponentPart, opponent.id,
          weapon1, weapon2, skill1.skillLevel, skill2.skillLevel,
        )
      }

      // ── Смена оружия ─────────────────────────────────────
      // Предмет из кармана в дуэли идёт общим путём ниже: он не тратит ход (№32).
      // В групповом бою смена тоже ждёт конца раунда: раньше она одна проматывала раунд всем.
      if (state.type !== 'PVE_BOT' && action === 'change_weapon') {
        if (!targetItemId) throw new AppError(ErrorCode.BATTLE_INVALID_ACTION, 'No item specified', 400)
        const item = await ItemsRepository.findInstanceById(targetItemId)
        if (!item || item.ownerId !== char.id) throw new AppError(ErrorCode.ITEM_NOT_OWNED, 'Not your item', 403)
        if (item.template.type !== 'WEAPON' || item.status === 'BROKEN' || item.helperId) {
          throw new AppError(ErrorCode.BATTLE_INVALID_ACTION, 'Invalid weapon', 400)
        }
        playerPart.pendingAction = `${action}:${weaponHand}:${targetItemId}`
        playerPart.pendingTurn = undefined
        playerPart.hasActedThisRound = true
        await BattleRedis.setState(battleId, state)
        const allActed = state.participants.every(p => !p.isAlive || p.isSurrendered || p.hasActedThisRound)
        if (allActed) {
          return state.type === 'CLAN' ? await this._resolveRoundTeam(battleId, state) : await this._resolveRoundPvp(battleId, state)
        }
        return { waiting: true, roundNumber: state.roundNumber }
      }

      if (action === 'change_weapon') {
        if (!targetItemId) throw new AppError(ErrorCode.BATTLE_INVALID_ACTION, 'No weapon specified', 400)
        const newWeapon = await ItemsRepository.findInstanceById(targetItemId)
        if (!newWeapon || newWeapon.ownerId !== char.id)
          throw new AppError(ErrorCode.ITEM_NOT_OWNED, 'Not your weapon', 403)
        if (newWeapon.status === 'BROKEN')
          throw new AppError(ErrorCode.ITEM_BROKEN, 'Weapon is broken', 400)
        if (newWeapon.helperId)
          throw new AppError(ErrorCode.BATTLE_INVALID_ACTION, 'Вещь надета на помощника', 400)
        if (newWeapon.template.type !== 'WEAPON')
          throw new AppError(ErrorCode.BATTLE_INVALID_ACTION, 'Not a weapon', 400)

        // Replace only the selected hand. A shield and a weapon share RIGHT_HAND.
        const occupied = await ItemsRepository.findEquippedBySlot(char.id, weaponHand)
        if (occupied && occupied.id !== targetItemId) await ItemsRepository.unequip(occupied.id)
        await ItemsRepository.equip(targetItemId, weaponHand)
        if (weaponHand === 'LEFT_HAND') {
          if (playerPart.rightWeaponInstanceId === targetItemId) playerPart.rightWeaponInstanceId = undefined
          playerPart.leftWeaponInstanceId = targetItemId
          playerPart.weaponInstanceId = targetItemId
        } else {
          if (playerPart.leftWeaponInstanceId === targetItemId || playerPart.weaponInstanceId === targetItemId) {
            playerPart.leftWeaponInstanceId = undefined
            playerPart.weaponInstanceId = undefined
          }
          playerPart.rightWeaponInstanceId = targetItemId
        }
        state.roundNumber++
      state.roundDeadline = Date.now() + TURN_TIMEOUT_MS

        await prisma.battleTurn.create({
          data: {
            battleId, roundNumber: state.roundNumber - 1,
            actorCharId: char.id, action: 'CHANGE_WEAPON' as BattleAction,
            weaponId: targetItemId,
            hit: false, dodge: false, block: false, crit: false,
            rawDamage: 0, finalDamage: 0,
            logLine: `${weaponHand === 'LEFT_HAND' ? 'Left hand' : 'Right hand'}: changed weapon to ${newWeapon.template.name}`,
          },
        })

        await BattleRedis.setState(battleId, state)
        return {
          roundNumber: state.roundNumber - 1,
          weaponChanged: true,
          newWeaponName: newWeapon.template.name,
          weaponHand,
          turns: [{ actor: 'player', action: 'change_weapon', hit: false, dodge: false, block: false, crit: false, rawDamage: 0, finalDamage: 0, logParts: [`Сменил оружие: ${newWeapon.template.name}`] }],
          playerHp: playerPart.hpCurrent,
          botHp: state.participants.find(p => p.botId)?.hpCurrent ?? 0,
          battleOver: false,
        }
      }

      // ── Использование предмета (расходник) ───────────────
      if (action === 'use_item') {
        if (!targetItemId) throw new AppError(ErrorCode.BATTLE_INVALID_ACTION, 'No item specified', 400)
        return await this._handleUseItem(battleId, state, char, playerPart, targetItemId)
      }

      // ── Зональный ход: стойка (2 удара / 1 блок+1 удар / 4 блока) + зоны ──
      const turn: ZonalTurnInput = timedOut
        ? normalizeTurn({ stance: 'defense4', idle: playerPart.frozen ? 'frozen' : 'skip' })
        : payload.stance || payload.moveTo
        ? normalizeTurn({
            stance: payload.stance as ZonalTurnInput['stance'],
            attackZones: (payload.attackZones ?? []) as BodyZone[],
            attackHands: (payload.attackHands ?? []) as AttackHand[],
            blockZones: (payload.blockZones ?? []) as BodyZone[],
            swapWeapon: payload.swapWeapon,
            swapArmor: payload.swapArmor,
            moveTo: payload.moveTo,
            targetParticipantId: payload.targetParticipantId,
          })
        : legacyActionToTurn(action)

      // ── PvE: авторазрешение раунда ─────────────────────
      if (state.type === 'PVE_BOT') {
        return await this._resolveRoundPve(battleId, state, char, turn)
      }

      // ── PvP: сохраняем ход, ждём противника ────────────
      // Чистое перемещение применяем сразу, не дожидаясь чужого хода:
      // шаг — это тактика, и противник должен видеть его немедленно,
      // иначе оба ходят вслепую. Удар по-прежнему ждёт конца раунда:
      // одновременный размен на то и одновременный.
      const pureMove = Boolean(turn.moveTo) && turn.attackZones.length === 0
      let movedNow: { fromX: number; fromY: number } | null = null
      if (pureMove) {
        movedNow = this._applyImmediateMove(state, playerPart, turn.moveTo!)
        // Ход уже совершён — убираем его из отложенного, иначе
        // разрешение раунда сдвинет фигуру второй раз.
        turn.moveTo = undefined
        turn.moved = true
        await prisma.battleTurn.create({
          data: {
            battleId, roundNumber: state.roundNumber,
            actorCharId: char.id, action: 'MOVE' as BattleAction,
            fromX: movedNow.fromX, fromY: movedNow.fromY,
            toX: playerPart.position.x, toY: playerPart.position.y,
            logLine: `Шаг в (${playerPart.position.x}, ${playerPart.position.y})`,
          },
        })
      }

      playerPart.pendingAction = action
      playerPart.pendingTurn = turn
      playerPart.hasActedThisRound = true
      await BattleRedis.setState(battleId, state)

      const allActed = state.participants.every(p => !p.isAlive || p.isSurrendered || p.hasActedThisRound)
      if (allActed) {
        return state.type === 'CLAN'
          ? await this._resolveRoundTeam(battleId, state)
          : await this._resolveRoundPvp(battleId, state)
      }
      return {
        waiting: true,
        roundNumber: state.roundNumber,
        ...(movedNow ? { moved: true, position: playerPart.position, distance: state.distance } : {}),
      }

    } finally {
      clearInterval(lockHeartbeat)
      await BattleRedis.releaseLock(battleId, lockToken)
    }
  },

  // -------------------------------------------------------
  // Handle use_item: consumable usage in battle
  // -------------------------------------------------------
  async _handleUseItem(
    battleId: string,
    state: LiveBattleState,
    char: CharacterWithStats,
    playerPart: LiveParticipant,
    itemInstanceId: string
  ) {
    if (!playerPart.pocketItemIds?.includes(itemInstanceId)) {
      throw new AppError(ErrorCode.BATTLE_INVALID_ACTION, 'Item is not in battle loadout', 400)
    }
    const item = await ItemsRepository.findInstanceById(itemInstanceId)
    if (!item) throw AppError.notFound('Item', itemInstanceId)
    if (item.ownerId !== char.id) throw new AppError(ErrorCode.ITEM_NOT_OWNED, 'Not your item', 403)
    if (item.template.type !== 'CONSUMABLE') {
      throw new AppError(ErrorCode.BATTLE_INVALID_ACTION, 'Item is not a consumable', 400)
    }
    if (item.status === 'CONSUMED' || item.status === 'DELETED') {
      throw new AppError(ErrorCode.BATTLE_INVALID_ACTION, 'Item already used', 400)
    }
    // №208: выставленное на рынок в бою не применяется.
    if (item.status === 'ON_MARKET') throw new AppError(ErrorCode.BATTLE_INVALID_ACTION, 'Вещь выставлена на рынок', 400)
    // Заказчик 05.11 (обращение №32): предмет не тратит ход. Применяется сразу,
    // удар этого раунда остаётся за игроком; предел прежний, один предмет за раунд.
    if (playerPart.itemRound === state.roundNumber) {
      throw new AppError(ErrorCode.BATTLE_INVALID_ACTION, 'В этом раунде предмет уже использован, следующий можно в новом раунде', 400)
    }

    // Apply effect: restore HP by hpBonus (used as hpRestore for consumables)
    const hpRestore = healAmount(item.template, playerPart.hpMax)
    const applied = await applyBattleEffect(state, playerPart, char, item.template)
    if (hpRestore <= 0 && !applied) throw new AppError(ErrorCode.BATTLE_INVALID_ACTION, 'Этот предмет пока нельзя применить', 400)
    const newHp = Math.min(playerPart.hpMax, playerPart.hpCurrent + hpRestore)
    // Вылеченное идёт в зачёт урона противника («Ревизия 2»); с №32 этот путь его терял.
    const healed = newHp - playerPart.hpCurrent
    playerPart.healedTotal += healed
    playerPart.hpCurrent = newHp

    // Consume the item — использованный расходник сразу удаляется из инвентаря
    // (soft-delete в DELETED: сохраняет аудит ItemLog, но убирает из findByOwner)
    await ItemsRepository.delete(itemInstanceId)

    // Log the action
    const roundNumber = state.roundNumber
    await prisma.battleTurn.create({
      data: {
        battleId, roundNumber,
        actorCharId: char.id, action: 'USE_ITEM' as BattleAction,
        hit: false, dodge: false, block: false, crit: false,
        rawDamage: 0, finalDamage: 0,
        logLine: hpRestore > 0
          ? `Использовал ${item.template.name}: +${healed} HP (теперь ${newHp}/${playerPart.hpMax})`
          : `Использовал ${item.template.name}: ${applied}`,
      },
    })

    playerPart.pocketItemIds = playerPart.pocketItemIds.filter(id => id !== itemInstanceId)
    playerPart.itemRound = roundNumber
    await BattleRedis.setState(battleId, state)

    const enemy = state.participants.find(p => p.isAlive && p.side !== playerPart.side)
    return {
      itemUsed: item.template.name,
      hpRestored: healed,
      playerHp: playerPart.hpCurrent,
      ...(enemy ? { botHp: enemy.hpCurrent } : {}),
      battleOver: false,
      turns: [{
        actor: 'player', action: 'use_item',
        hit: false, dodge: false, block: false, crit: false, lucky: false,
        rawDamage: 0, finalDamage: 0, counterDamage: 0,
        logParts: [`${item.template.name}: ${[hpRestore > 0 ? `+${healed} HP` : '', applied ?? ''].filter(Boolean).join(', ')}`],
      }],
    }
  },

  // -------------------------------------------------------
  // Resolve PvE round (зональная модель)
  // -------------------------------------------------------
  async _resolveRoundPve(
    battleId: string,
    state: LiveBattleState,
    char: CharacterWithStats,
    playerTurn: ZonalTurnInput
  ) {
    const playerPart = state.participants.find(p => p.characterId === char.id)!
    tickBattleEffects(state, playerPart, char)
    let botPart: LiveParticipant
    try {
      botPart = selectEnemyTarget(playerPart, state.participants, playerTurn.targetParticipantId)
    } catch {
      throw new AppError(ErrorCode.BATTLE_INVALID_ACTION, 'Invalid battle target', 400)
    }
    if (!botPart.botId) throw new AppError(ErrorCode.BATTLE_INVALID_ACTION, 'PvE target must be a bot', 400)
    // Переодевание применяется первым: подмена должна подействовать в
    // этом же ходу, её цена уже снята бюджетом.
    const swapNotes = await applyTurnSwaps(char.id, playerPart, playerTurn)

    const bot = await loadBotData(botPart.botId!, botPart.botScale)
    const botStats = bot.stats as Record<string, number>
    const botEquip = woundedBotEquip(botPart, bot.equipment as Record<string, unknown>)

    const [leftHeld, rightHeld] = await Promise.all([
      playerPart.leftWeaponInstanceId || playerPart.weaponInstanceId ? ItemsRepository.findInstanceById(playerPart.leftWeaponInstanceId ?? playerPart.weaponInstanceId!) : Promise.resolve(null),
      playerPart.rightWeaponInstanceId ? ItemsRepository.findInstanceById(playerPart.rightWeaponInstanceId) : Promise.resolve(null),
    ])
    // Выбитое тремя попаданиями оружие до конца боя не держится в руке.
    const leftWeapon = heldWeapon(playerPart, 'LEFT_HAND', leftHeld)
    const rightWeapon = heldWeapon(playerPart, 'RIGHT_HAND', rightHeld)
    const weapon = leftWeapon
    const leftSkill = await WeaponSkillsRepository.findOrCreate(char.id, (leftWeapon?.template.weaponType ?? 'MELEE') as Parameters<typeof WeaponSkillsRepository.findOrCreate>[1])
    const rightSkill = await WeaponSkillsRepository.findOrCreate(char.id, (rightWeapon?.template.weaponType ?? 'MELEE') as Parameters<typeof WeaponSkillsRepository.findOrCreate>[1])
    const skillRecord = leftSkill

    const equippedItems = await ItemsRepository.findEquipped(char.id)
    const equippedArmor = equippedItems.filter(i => (i.template.type === 'ARMOR' || (i.template.type === 'ACCESSORY' && i.durabilityCurrent > 0)))
    const playerArmorList = armorListFromEquipped(equippedArmor, char, [leftWeapon, rightWeapon])
    // Как в дуэли: выбитое из руки оружие своих прибавок до конца боя не даёт.
    const playerGear = gearOf([leftWeapon, rightWeapon, ...equippedArmor])

    const [leftAttackerSnap, rightAttackerSnap] = await Promise.all([
      buildAttackerSnapshotAsync(char, leftWeapon, leftSkill.skillLevel, equippedArmor, playerGear),
      buildAttackerSnapshotAsync(char, rightWeapon, rightSkill.skillLevel, equippedArmor, playerGear),
    ])
    const totalEquipmentWeight = equippedArmor.reduce((sum, item) => sum + item.weight, 0) + (leftWeapon?.weight ?? 0) + (rightWeapon?.weight ?? 0)
    leftAttackerSnap.equipmentWeight = totalEquipmentWeight
    rightAttackerSnap.equipmentWeight = totalEquipmentWeight
    const attackerSnap = leftAttackerSnap
    const defenderSnap = buildBotDefenderSnapshot(botStats, bot.battleLevel, playerGear)   // бот как защитник
    const botAttackSnap = buildBotAttackerSnapshot(botStats, botEquip, playerGear)
    const playerDefSnapFull = buildDefenderSnapshot(char, equippedArmor, playerGear)
    // 27.11: «резку 0,35» сняли ради боёв между игроками. Боты под неё
    // настроены: их удар по игроку режется по-старому, а HP ботов подняты
    // в сиде, и бой с ботом идёт как раньше.
    // Перевод в HP отдельным полем: ответка игрока (№283) считается от урона до него.
    const playerDefSnap = { ...playerDefSnapFull, hpDamageScale: BalanceConfig.pve.botDamageToHp }

    // Бот выбирает свою стойку и зоны
    const botTurn = botChooseTurn()

    // ── Движение / дистанция ──────────────────────────────
    const playerRange = Math.max(weaponRangeOf(leftWeapon), weaponRangeOf(rightWeapon))
    const botWeapon = botEquip.weapon as Record<string, number> | undefined
    const botRange = Math.max(1, botWeapon?.maxRange ?? 1)
    const playerFrom = { ...playerPart.position }
    const botFrom = { ...botPart.position }
    const playerMoved = applyRequestedMove(state, playerPart, playerTurn.moveTo)

    let projected = positionedParticipants(state)
    let gridPlayer = projected.find(p => p.participantId === playerPart.participantId)!
    let gridBot = projected.find(p => p.participantId === botPart.participantId)!
    let botMoved = false
    const botWantsAttack = botTurn.attackZones.length > 0
    // Дима 10.11: «помощников, собак тоже нужно, чтобы били». Бот идёт на ближайшую
    // вызванную фигуру, если она ближе хозяина; иначе бьёт хозяина, как раньше.
    const nearestCompanionCell = () => {
      const board = positionedParticipants(state)
      const me = board.find(p => p.participantId === botPart.participantId)!
      const toOwner = playerPart.isAlive ? gridDistance(me.position, playerPart.position) : Infinity
      return companionCells([playerPart as unknown as CompanionOwner])
        .filter(c => gridDistance(me.position, c.position) < toOwner)
        .sort((a, b) => gridDistance(me.position, a.position) - gridDistance(me.position, b.position))[0] ?? null
    }
    const botCompanionCell = botWantsAttack ? nearestCompanionCell() : null
    const botCompanionKind = botCompanionCell ? parseCompanionId(botCompanionCell.participantId)?.kind ?? null : null
    if (botCompanionCell && !canAttackTarget(gridBot, botCompanionCell, projected, botRange)) {
      const destination = stepTowardOrAround(gridBot.position, botCompanionCell.position).find(cell => canMoveTo(gridBot, cell, projected))
      if (destination) {
        botPart.position = destination
        botMoved = true
        projected = positionedParticipants(state)
        gridPlayer = projected.find(p => p.participantId === playerPart.participantId)!
        gridBot = projected.find(p => p.participantId === botPart.participantId)!
      }
    }
    if (!botCompanionCell && botWantsAttack && !canAttackTarget(gridBot, gridPlayer, projected, botRange)) {
      const candidates = botRange > 1 && gridDistance(gridBot.position, gridPlayer.position) <= 1
        ? stepAway(gridBot.position, gridPlayer.position)
        : stepTowardOrAround(gridBot.position, gridPlayer.position)
      const destination = candidates.find(cell => canMoveTo(gridBot, cell, projected))
      if (destination) {
        botPart.position = destination
        botMoved = true
        projected = positionedParticipants(state)
        gridPlayer = projected.find(p => p.participantId === playerPart.participantId)!
        gridBot = projected.find(p => p.participantId === botPart.participantId)!
      }
    }

    syncGridDistance(state)
    const playerWantsAttack = !playerMoved && playerTurn.attackZones.length > 0
    const playerAttackRanges = playerTurn.attackHands.map(hand => weaponRangeOf(hand === 'RIGHT_HAND' ? rightWeapon : leftWeapon))
    const doPlayerStrike = playerWantsAttack && playerAttackRanges.every(range => canAttackTarget(gridPlayer, gridBot, projected, range))
    const doBotStrike = !botCompanionCell && !botMoved && botWantsAttack && canAttackTarget(gridBot, gridPlayer, projected, botRange)

    let playerHp = playerPart.hpCurrent
    let botHp = botPart.hpCurrent

    type TurnRec = { actor: 'player' | 'bot'; r: HandStrikeResult; intercepted?: boolean; companion?: CompanionKind }
    const turns: TurnRec[] = []
    const helper = playerPart.helper
    const dressed = await loadDressed([playerPart])
    const outfit = dressed.get(playerPart.participantId)
    /** Чем помощник и собака бьют бота: свой удар вплотную, у одетого помощника ещё и вещи. */
    const figureOnBot = (kind: CompanionKind) => ({
      range: kind === 'helper' ? helperRange(outfit) : 1,
      hits: () => {
        const from = (kind === 'helper' ? playerPart.helper : playerPart.dog)!.position!
        const distance = gridDistance(from, botPart.position)
        const natural = distance <= 1 ? companionStrike(playerPart, kind) : null
        if (kind !== 'helper' || !outfit) return natural ? [natural] : []
        return bestHelperStrikes(natural, helperGearStrikes(helper!.tactic, outfit, {
          gear: EMPTY_GEAR, hp: botHp, blocked: botTurn.blockZones,
          armorOf: woundedArmor(botPart, zone => botArmorOfZone(botEquip, zone, defenderSnap.armor)),
          defence: attacker => buildBotDefenderSnapshot(botStats, bot.battleLevel, attacker),
        }, distance))
      },
    })
    /** Удар бота по вызванной фигуре хозяина: формулы те же, защита фигуры — как у бота её уровня. */
    const botStrikeCompanion = (kind: CompanionKind) => {
      const body = kind === 'helper' ? playerPart.helper : playerPart.dog
      if (!body?.summoned || !body.alive || !body.position) return
      // По помощнику и собаке бот бьёт сам по себе: вещи хозяина их не прикрывают, только свои.
      const target = figureTarget(playerPart, kind, kind === 'helper' ? outfit : undefined)
      const res = executeStrikes({
        attackerSnap: buildBotAttackerSnapshot(botStats, botEquip, target.gear),
        defenderSnap: target.defence(EMPTY_GEAR),
        zoneArmorFor: target.armorOf,
        attackZones: botShots(botTurn.attackZones, gridDistance(botPart.position, body.position)),
        blockedZones: [],
        defenderHp: body.hp,
        noCounter: true,
      })
      for (const r of res.results) {
        if (r.hit && !r.dodge && !r.block) {
          damageCompanion(body, r.finalDamage)
          if (kind === 'helper') outfit?.zones.push(r.zone)
          botPart.hitsLanded++
          botPart.damageDealt += r.finalDamage
        }
        turns.push({ actor: 'bot', r, companion: kind })
      }
    }
    const botHitZonesOnPlayer: BodyZone[] = []

    const playerStrike = () => {
      const res = executeStrikes({
        attackerSnap, attackerSnaps: { LEFT_HAND: leftAttackerSnap, RIGHT_HAND: rightAttackerSnap },
        weaponIds: { LEFT_HAND: leftWeapon?.id ?? null, RIGHT_HAND: rightWeapon?.id ?? null },
        defenderSnap,
        zoneArmorFor: woundedArmor(botPart, (zone) => botArmorOfZone(botEquip, zone, defenderSnap.armor)),
        attackZones: playerTurn.attackZones,
        attackHands: playerTurn.attackHands,
        blockedZones: botTurn.blockZones,
        counterReach: { distance: gridDistance(gridPlayer.position, gridBot.position), range: botRange },
        defenderHp: botHp,
      })
      for (const r of res.results) {
        if (r.hit && !r.dodge && !r.block) {
          // Оружие у бота одно, в левой руке: правая у него пустая (№205).
          const stripped = registerWound(botPart, r.zone, r.finalDamage, { LEFT_ARM: !!(bot.equipment as Record<string, unknown> | null)?.weapon, RIGHT_ARM: false })
          if (stripped) r.logParts.push(stripped)
          botHp = Math.max(0, botHp - r.finalDamage); playerPart.hitsLanded++; botPart.hitsTaken++
          recordWeaponDamage(playerPart, r.sourceHand === 'RIGHT_HAND' ? rightWeapon : leftWeapon, r.finalDamage)
        }
        turns.push({ actor: 'player', r })
      }
      playerPart.damageDealt += res.damageToDefender
      botPart.damageReceived += res.damageToDefender
      if (res.counterToAttacker > 0) {   // бот заблокировал и дал ответку
        playerHp = Math.max(0, playerHp - res.counterToAttacker)
        botPart.damageDealt += res.counterToAttacker
        playerPart.damageReceived += res.counterToAttacker
      }
    }

    const botStrike = () => {
      const res = executeStrikes({
        attackerSnap: botAttackSnap, defenderSnap: playerDefSnap,
        zoneArmorFor: woundedArmor(playerPart, (z) => armorOfZone(playerArmorList, z)),
        attackZones: botShots(botTurn.attackZones, gridDistance(gridBot.position, gridPlayer.position)),
        blockedZones: playerTurn.blockZones,
        counterReach: { distance: gridDistance(gridBot.position, gridPlayer.position), range: playerRange },
        defenderHp: playerHp,
        intercept: damage => {
          if (!helperIntercepts(helper, playerPart.position)) return false
          damageHelper(helper!, damage)
          return true
        },
      })
      let intercepted = 0
      for (const r of res.results) {
        // Обращение №69: ход с перемещением идёт без блоков, а в журнале выглядело как удар мимо блока.
        if (playerTurn.moveTo && r.hit && !r.dodge && !r.block) r.logParts.push('блока не было: ход ушёл на перемещение')
        if (r.intercepted) {
          // Помощник принял удар на себя: урон ушёл в него, не в хозяина.
          botPart.hitsLanded++; intercepted += r.finalDamage
          turns.push({ actor: 'bot', r, intercepted: true })
          continue
        }
        if (r.hit && !r.dodge && !r.block) {
          const stripped = registerWound(playerPart, r.zone, r.finalDamage, armsHolding(leftWeapon, rightWeapon))
          if (stripped) r.logParts.push(stripped)
          playerHp = Math.max(0, playerHp - r.finalDamage); botPart.hitsLanded++; playerPart.hitsTaken++
          botHitZonesOnPlayer.push(r.zone)
        }
        turns.push({ actor: 'bot', r })
      }
      botPart.damageDealt += res.damageToDefender
      playerPart.damageReceived += res.damageToDefender - intercepted
      if (res.counterToAttacker > 0) {   // игрок заблокировал и дал ответку
        botHp = Math.max(0, botHp - res.counterToAttacker)
        playerPart.damageDealt += res.counterToAttacker
        botPart.damageReceived += res.counterToAttacker
      }
    }

    // Дима 09.12: удары раунда идут в обе стороны, кто бы ни был быстрее.
    if (doPlayerStrike) playerStrike()
    if (doBotStrike && playerHp > 0) botStrike()
    if (botCompanionKind && botCompanionCell && !botMoved && botHp > 0
      && canAttackTarget(gridBot, botCompanionCell, positionedParticipants(state), botRange)) botStrikeCompanion(botCompanionKind)
    // Вызванные помощник и собака ходят сами, как боты (правка 28.10):
    // бот рядом — бьют, нет — шаг к нему.
    const dog = playerPart.dog
    // Дима 18.12: удар собаки и помощника ломает зону, как удар игрока: третье
    // попадание сбивает броню или выбивает оружие. Урон по боту прежний, без брони.
    const companionWoundsBot = (hit: CompanionStrike) => {
      const zone = hit.zone ?? randomZone()
      hit.zone = zone
      const stripped = registerWound(botPart, zone, hit.damage, { LEFT_ARM: !!(bot.equipment as Record<string, unknown> | null)?.weapon, RIGHT_ARM: false })
      if (stripped) hit.note = stripped
    }
    const companionEvents: CompanionEvent[] = []
    for (const kind of ['helper', 'dog'] as const) {
      if (botHp <= 0) break
      const event = companionTurn({
        owner: playerPart, kind,
        enemies: [{ id: botPart.participantId, side: botPart.side, position: botPart.position }],
        ownerTargetId: botPart.participantId,
        board: () => positionedParticipants(state),
        ...figureOnBot(kind),
        strike: (_targetId, hit) => {
          if (!hit.hit) return
          companionWoundsBot(hit)
          botHp = Math.max(0, botHp - hit.damage)
          const body = kind === 'helper' ? helper! : dog!
          body.damageDealt += hit.damage
          botPart.damageReceived += hit.damage
          botPart.hitsTaken++
        },
      })
      if (event) companionEvents.push(event)
    }

    // Хозяина выбили, а фигуры на поле живы — бой не обрывается (Дима 10.11:
    // «не заканчивался, пока всех не перебьют»): фигуры и бот доигрывают
    // сами, без хода игрока, все удары ложатся в журнал этого раунда.
    for (let extra = 0; playerHp <= 0 && botHp > 0 && extra < 12; extra++) {
      if (companionCells([playerPart as unknown as CompanionOwner]).length === 0) break
      for (const kind of ['helper', 'dog'] as const) {
        if (botHp <= 0) break
        const event = companionTurn({
          owner: { ...playerPart, isAlive: false } as unknown as LiveParticipant, kind,
          enemies: [{ id: botPart.participantId, side: botPart.side, position: botPart.position }],
          ownerTargetId: botPart.participantId,
          board: () => positionedParticipants(state),
          ...figureOnBot(kind),
          strike: (_targetId, hit) => {
            if (!hit.hit) return
            companionWoundsBot(hit)
            botHp = Math.max(0, botHp - hit.damage)
            const body = kind === 'helper' ? helper! : dog!
            body.damageDealt += hit.damage
            botPart.damageReceived += hit.damage
            botPart.hitsTaken++
          },
        })
        if (event) companionEvents.push(event)
      }
      if (botHp <= 0) break
      const cell = nearestCompanionCell()
      const kind = cell ? parseCompanionId(cell.participantId)?.kind : null
      if (!cell || !kind) break
      const board = positionedParticipants(state)
      const me = board.find(p => p.participantId === botPart.participantId)!
      if (canAttackTarget(me, cell, board, botRange)) botStrikeCompanion(kind)
      else {
        const destination = stepTowardOrAround(me.position, cell.position).find(c => canMoveTo(me, c, board))
        if (destination) { botPart.position = destination; botMoved = true }
      }
    }

    // Переодевание попадает в журнал первым событием раунда: игрок должен
    // видеть, за что он отдал очко хода.
    const swapEvents = swapNotes.map(note => ({
      actor: 'player', action: 'change_weapon', hit: false, dodge: false, block: false,
      crit: false, lucky: false, blockPierced: false,
      rawDamage: 0, finalDamage: 0, counterDamage: 0, logParts: [note],
    }))

    // Применяем сближение (дистанция уменьшается за каждого, кто двигался)
    const moveEvents = [
      ...(playerMoved ? [{ actor: 'player', action: 'move', to: playerPart.position, hit: false, dodge: false, block: false, crit: false, lucky: false, blockPierced: false, rawDamage: 0, finalDamage: 0, counterDamage: 0, logParts: [`Перемещение в (${playerPart.position.x}, ${playerPart.position.y})`] }] : []),
      ...(botMoved ? [{ actor: 'bot', action: 'move', to: botPart.position, hit: false, dodge: false, block: false, crit: false, lucky: false, blockPierced: false, rawDamage: 0, finalDamage: 0, counterDamage: 0, logParts: [`Противник переместился в (${botPart.position.x}, ${botPart.position.y})`] }] : []),
    ]

    playerPart.hpCurrent = playerHp
    botPart.hpCurrent = botHp
    playerPart.isAlive = playerHp > 0
    botPart.isAlive = botHp > 0

    const roundNumber = state.roundNumber

    // Износ оружия — если игрок нанёс хоть один реальный удар
    for (const handWeapon of [leftWeapon, rightWeapon]) {
      if (handWeapon && turns.some(t => t.actor === 'player' && t.r.weaponId === handWeapon.id && t.r.hit && !t.r.dodge && !t.r.block)) {
        const lost = rollWear(1, BalanceConfig.durability.weaponLossPerBattle)
        if (lost > 0) await ItemsRepository.updateDurability(handWeapon.id, Math.max(0, handWeapon.durabilityCurrent - lost))
      }
    }
    // Зональный износ брони — ломается то, во что бьют
    await applyZonalArmorWear(equippedArmor, botHitZonesOnPlayer)
    await wearDressed(dressed)

    const battleOver = !playerPart.isAlive || !botPart.isAlive || roundNumber >= BalanceConfig.battleRounds.duel

    const turnRecords = turns.map(t => ({
      battleId, roundNumber,
      actorCharId: t.actor === 'player' ? char.id : null,
      actorBotId:  t.actor === 'bot' ? botPart.botId : null,
      targetCharId: t.actor === 'bot' && !t.intercepted && !t.companion ? char.id : null,
      targetHelperId: t.intercepted || t.companion === 'helper' ? helper?.id ?? null : null,
      targetPetId: t.companion === 'dog' ? dog?.id ?? null : null,
      targetBotId:  t.actor === 'player' ? botPart.botId : null,
      action: 'ATTACK' as BattleAction,
      weaponId: t.actor === 'player' ? t.r.weaponId : null,
      sourceHand: t.actor === 'player' ? t.r.sourceHand : null,
      zone: t.r.zone,
      blockPierced: t.r.blockPierced,
      hit: t.r.hit, dodge: t.r.dodge, block: t.r.block, crit: t.r.crit,
      rawDamage: t.r.rawDamage, finalDamage: t.r.finalDamage,
      weaponDurLoss: t.actor === 'player' && t.r.hit ? 1 : 0,
      logLine: [...(t.intercepted ? [INTERCEPT_MARK] : []), ...t.r.logParts].join(', '),
    }))
    const moveRecords = [
      ...(playerMoved ? [{ battleId, roundNumber, actorCharId: char.id, action: 'MOVE' as BattleAction, fromX: playerFrom.x, fromY: playerFrom.y, toX: playerPart.position.x, toY: playerPart.position.y }] : []),
      ...(botMoved ? [{ battleId, roundNumber, actorBotId: botPart.botId, action: 'MOVE' as BattleAction, fromX: botFrom.x, fromY: botFrom.y, toX: botPart.position.x, toY: botPart.position.y }] : []),
    ]
    const companionRecords = companionEvents.flatMap(e => companionEventRecords(battleId, roundNumber, e, () => ({ targetBotId: botPart.botId })))
    const blockRecords = [
      ...(blockedOnly(playerTurn, playerMoved) ? [{ battleId, roundNumber, actorCharId: char.id, action: 'BLOCK' as BattleAction, ...idleNote(playerTurn) }] : []),
      ...(blockedOnly(botTurn, botMoved) ? [{ battleId, roundNumber, actorBotId: botPart.botId, action: 'BLOCK' as BattleAction }] : []),
    ]
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    await prisma.battleTurn.createMany({ data: [...moveRecords, ...blockRecords, ...turnRecords, ...companionRecords] as any })

    if (battleOver) {
      state.status = 'finishing'
      const winnerId = !botPart.isAlive ? char.id : null
      const finished = await this._finishPveBattle(battleId, state, char, bot, playerPart, botPart, winnerId, weapon, skillRecord.skillLevel)
      const helperResult = await awardCombatHelper(helper, winnerId !== null)
      return helperResult ? { ...finished, helper: { name: helper!.name, ...helperResult } } : finished
    }

    state.roundNumber++
    state.roundDeadline = Date.now() + TURN_TIMEOUT_MS
    playerPart.hasActedThisRound = false
    await BattleRedis.setState(battleId, state)

    return {
      roundNumber,
      botStance: botTurn.stance,
      botAttackZones: botTurn.attackZones,
      botBlockZones: botTurn.blockZones,
      distance: state.distance,
      playerRange,
      turns: [...swapEvents,
      ...moveEvents, ...turns.map(t => ({ actor: t.actor, action: 'attack', ...t.r, intercepted: t.intercepted ?? false, ...(t.companion ? { onCompanion: t.companion } : {}) })),
      ...companionEvents.flatMap(companionTurnEvents)],
      helper: helper ? { name: helper.name, hp: helper.hp, hpMax: helper.hpMax, alive: helper.alive, tactic: helper.tactic, level: helper.level } : null,
      playerHp,
      botHp,
      battleOver: false,
    }
  },

  // -------------------------------------------------------
  // Finish PvE battle
  // -------------------------------------------------------
  async _finishPveBattle(
    battleId: string,
    state: LiveBattleState,
    char: CharacterWithStats,
    bot: Awaited<ReturnType<typeof loadBotData>>,
    playerPart: LiveParticipant,
    botPart: LiveParticipant,
    winnerId: string | null,
    weapon: ItemWithTemplate | null,
    _weaponSkillLevel: number
  ) {
    const playerWon = winnerId === char.id
    const result = playerWon ? 'PVE_WIN' : 'PVE_LOSS'
    const levelDiff = Math.abs(char.battleLevel - bot.battleLevel)

    // Anti-abuse: пометить бой как подозрительный если разница уровней > 10
    // (высокоуровневый фармит слабых ботов)
    if (levelDiff > 10) {
      await prisma.battle.update({
        where: { id: battleId },
        data: { isSuspicious: true, suspicionReason: `level_diff_${levelDiff}` },
      })
    }

    // Anti-farm coefficient (ТЗ раздел 27.3). Дима 15.12: «опыт ботов лесных не
    // привязан к уличным, лесных ботов можно бить постоянно» — бой в пригороде
    // опыт не режет и в суточный счётчик уличных ботов не идёт.
    const forest = !!state.outskirts
    const dailyKills = forest ? 0 : await AntiFarmRedis.getPveKills(char.id)
    const antiFarmCoeff = forest ? 1 : AntiFarmRedis.calcPveAntiFarmCoeff(dailyKills)

    // Increment kill counter if won
    if (playerWon && !forest) {
      await AntiFarmRedis.incrementPveKills(char.id)
    }

    // Бонус Центра: +10% боевого опыта участникам клана-владельца.
    // Опыт, а не сила — потолок навыка тот же, до него доходят быстрее.
    // Множитель применяется ПОСЛЕ античита, а не вместо него: иначе
    // территория отменяла бы ограничение фарма.
    const battleExpBonus = ((await TerritoriesService.bonusesForCharacter(char.id)).BATTLE_EXP ?? 0)
      + await CityService.expBonus(char.id)
    // №114: одет сильнее среднего игрока своего уровня — опыта меньше, слабее — больше.
    const typical = await typicalRatingForLevel(char.battleLevel)
    const ratingCoeff = typical ? ratingExpCoeff(await characterRating(char.id), typical) : 1
    const expGain = Math.round(calcBattleExp({
      ratingCoeff,
      // Опыт идёт хозяину и за урон его помощника и собаки (Дима 4.11, обращения 13, 17).
      damageDealt: playerPart.damageDealt + companionDamage(playerPart),
      targetPower: bot.power,
      targetMaxHp: bot.hpMax,
      targetHealed: botPart.healedTotal,
      playerLevel: char.battleLevel,
      targetLevel: bot.battleLevel,
      result,
      antiFarmCoeff,   // Apply daily anti-farm
    }) * (1 + battleExpBonus) * injuryEffects(char).exp * (state.novice && playerWon ? BalanceConfig.pve.novice.winExpCoeff : 1))

    // Премиум ускоряет НАБОР навыка, но не поднимает его потолок:
    // подписчик доходит до той же границы быстрее и там останавливается
    // ровно там же, где все. Это и есть «время, а не сила».
    const skillMultiplier = await PremiumService.skillMultiplier(char.id)
    const weaponExpEntries = weaponExpByType(playerPart, weapon, bot.hpMax, playerWon, levelDiff, skillMultiplier)
    const weaponExpGain = weaponExpEntries.reduce((sum, entry) => sum + entry.exp, 0)

    return withTransaction(async (tx) => {
      // Update character HP, exp, level + stat points for level-up
      const progression = await applyBattleProgression(tx, char, {
        expGain,
        // Новичок выходит здоровым: ждать лечения 30 минут после первого поражения никто не станет.
        hpCurrentAfterBattle: state.novice ? Infinity : playerPart.hpCurrent,
        won: playerWon,
      })
      const newLevel = progression.newLevel

      // Денег за бой нет (документ Дмитрия 30.10): деньги — только премией
      // за новый уровень. Поле в ответе остаётся нулём для старых клиентов.
      const moneyReward = 0

      // Award each weapon family only for damage actually dealt with that hand.
      for (const entry of weaponExpEntries) {
        await saveWeaponSkillExp(tx as typeof prisma, char.id, entry.weaponType, entry.exp)
      }

      // Update battle record
      await tx.battle.update({
        where: { id: battleId },
        data: {
          status: 'FINISHED',
          winnerId,
          winnerParticipantId: playerWon ? playerPart.participantId : botPart.participantId,
          finishedAt: new Date(),
          roundCount: state.roundNumber,
        },
      })

      // Update participants
      await tx.battleParticipant.updateMany({
        where: { battleId, characterId: char.id },
        data: {
          hpCurrent: playerPart.hpCurrent,
          isAlive: playerPart.isAlive,
          // Сдавшийся — не погибший: журнал боя показывает их по-разному (№63).
          isSurrendered: playerPart.isSurrendered,
          damageDealt: playerPart.damageDealt,
          damageReceived: playerPart.damageReceived,
          hitsLanded: playerPart.hitsLanded,
          hitsTaken: playerPart.hitsTaken,
          expGained: expGain,
          moneyGained: moneyReward,
        },
      })
      // Итоги бота тоже в базу (раньше оставались стартовые: урон 0, HP полное,
      // и в журнале и статистике бот выглядел так, будто не бил вовсе).
      await tx.battleParticipant.updateMany({
        where: { battleId, botId: botPart.botId },
        data: {
          hpCurrent: Math.max(0, botPart.hpCurrent),
          isAlive: botPart.isAlive,
          damageDealt: botPart.damageDealt,
          damageReceived: botPart.damageReceived,
          hitsLanded: botPart.hitsLanded,
          hitsTaken: botPart.hitsTaken,
        },
      })

      // Clean Redis state
      await BattleRedis.deleteState(battleId)

      audit('battle.finished', {
        battleId, type: 'PVE_BOT', characterId: char.id,
        result, expGain, weaponExpGain, moneyReward,
      })

      return {
        battleOver: true,
        result,
        expGain,
        weaponExpGain,
        moneyReward,
        newLevel,
        levelsGained: progression.levelsGained,
        newBattleExp: progression.newExp,
        // Экрану итога новичка: здоровье полное и сколько опыта до следующего уровня.
        ...(state.novice ? { novice: { botCode: bot.code, expLeft: Math.max(0, getExpForLevel(newLevel + 1) - progression.newExp) } } : {}),
        playerHp: playerPart.hpCurrent,
        rounds: state.roundNumber,
      }
    })
  },

  // -------------------------------------------------------
  // Resolve PvP round (зональная модель, оба игрока сходили)
  // -------------------------------------------------------
  /**
   * Немедленный шаг в PvP. Двигаем одного бойца по актуальной доске,
   * а не по снимку начала раунда: второй игрок к этому моменту мог уже
   * сходить, и его клетка обязана считаться занятой.
   */
  _applyImmediateMove(state: LiveBattleState, part: LiveParticipant, destination: GridPosition) {
    ensureGridState(state)
    const from = { ...part.position }
    const board = positionedParticipants(state)
    const mover = board.find(p => p.participantId === part.participantId)
    if (!mover || !canMoveTo(mover, destination, board)) {
      throw new AppError(ErrorCode.BATTLE_INVALID_ACTION, 'Клетка занята или недоступна. Выберите соседнюю свободную клетку.', 400)
    }
    part.position = { ...destination }
    syncGridDistance(state)
    return { fromX: from.x, fromY: from.y }
  },

  /**
   * Раунд командного боя. Отличий от дуэли три: бойцов произвольное
   * число, цель у каждого своя, и удары идут по одному в порядке
   * инициативы, а не парой.
   */
  async _resolveRoundTeam(battleId: string, state: LiveBattleState): Promise<Record<string, unknown> & { battleOver: boolean }> {
    const teamState = state as unknown as LiveTeamState
    const fighters = state.participants.filter(p => p.characterId)

    // ── Контекст каждого бойца ─────────────────────────────
    const contexts = new Map<string, TeamFighterContext>()
    for (const part of fighters) {
      const char = await CharactersRepository.findById(part.characterId!)
      if (!char?.stats) continue
      tickBattleEffects(state, part, char)
      const utilityUsed = await applyPendingUtility(state, part, char)
      await applyPendingSwaps(battleId, state.roundNumber, part, char.id, utilityUsed)
      const [leftHeld, rightHeld] = await Promise.all([
        part.leftWeaponInstanceId || part.weaponInstanceId
          ? ItemsRepository.findInstanceById(part.leftWeaponInstanceId ?? part.weaponInstanceId!)
          : Promise.resolve(null),
        part.rightWeaponInstanceId ? ItemsRepository.findInstanceById(part.rightWeaponInstanceId) : Promise.resolve(null),
      ])
      const weaponLeft = heldWeapon(part, 'LEFT_HAND', leftHeld)
      const weaponRight = heldWeapon(part, 'RIGHT_HAND', rightHeld)
      const equipped = await ItemsRepository.findEquipped(char.id)
      const armor = equipped.filter(i => (i.template.type === 'ARMOR' || (i.template.type === 'ACCESSORY' && i.durabilityCurrent > 0)))
      const skill = await WeaponSkillsRepository.findOrCreate(
        char.id,
        (weaponLeft?.template.weaponType ?? 'MELEE') as Parameters<typeof WeaponSkillsRepository.findOrCreate>[1],
      )
      const weight = armor.reduce((sum, item) => sum + item.weight, 0)
        + (weaponLeft?.weight ?? 0) + (weaponRight?.weight ?? 0)
      contexts.set(part.participantId, {
        part: part as unknown as TeamFighterContext['part'],
        char,
        weaponLeft,
        weaponRight,
        armor,
        initiative: initiativeOf(char, skill.skillLevel, weight),
        turn: turnOfParticipant(part as unknown as TeamFighterContext['part'], utilityUsed),
      })
    }

    // ── Перемещения: все разом, как в дуэли ────────────────
    const before = new Map(fighters.map(p => [p.participantId, { ...p.position }]))
    const moveRequests = [...contexts.values()]
      .filter(ctx => ctx.turn.moveTo)
      .map(ctx => ({ participantId: ctx.part.participantId, destination: ctx.turn.moveTo! }))
    const moved = applyTeamMoves(teamState, moveRequests)
    syncGridDistance(state)

    // ── Удары по одному; бьют все, кто начал раунд живым ──────
    const roundTurns: Array<{ actor: LiveParticipant; target: LiveParticipant; r: HandStrikeResult; intercepted?: boolean }> = []
    // Удары бойцов по чужим помощникам и собакам на поле (правка 28.10).
    const companionHits: FigureHit[] = []
    const dressed = await loadDressed(state.participants)
    const hitZones = new Map<string, BodyZone[]>()

    // Дима 09.12: бьют все, кто начал раунд живым, — выбитый в этом раунде
    // свой удар всё равно наносит.
    const aliveAtStart = new Set(state.participants.filter(p => p.isAlive).map(p => p.participantId))
    for (const ctx of orderByInitiative([...contexts.values()])) {
      const actor = state.participants.find(p => p.participantId === ctx.part.participantId)!
      if (!aliveAtStart.has(actor.participantId) || actor.isSurrendered) continue
      if (moved.has(actor.participantId)) continue
      if (ctx.turn.attackZones.length === 0) continue

      // Цель — чужой помощник или собака на поле.
      const figureHits = await strikeFigure(state, actor, ctx, () => teamPositioned(teamState), dressed)
      if (figureHits) {
        companionHits.push(...figureHits)
        continue
      }

      const targetLite = pickTeamTarget(
        actor as unknown as TeamFighterContext['part'],
        teamState,
        ctx.turn.targetParticipantId,
      )
      if (!targetLite) continue
      const target = state.participants.find(p => p.participantId === targetLite.participantId)!
      const targetCtx = contexts.get(target.participantId)
      if (!targetCtx) continue

      const board = teamPositioned(teamState)
      // Выбитый раньше в этом же раунде свой удар наносит (Дима 09.12): для доски он ещё на ногах.
      const actorCell = { ...board.find(p => p.participantId === actor.participantId)!, isAlive: true }
      const targetCell = board.find(p => p.participantId === target.participantId)!
      const inRange = ctx.turn.attackHands.every(hand => canAttackTarget(
        actorCell, targetCell, board,
        weaponRangeOf(hand === 'RIGHT_HAND' ? ctx.weaponRight : ctx.weaponLeft),
      ))
      if (!inRange) continue

      const wtLeft = (ctx.weaponLeft?.template.weaponType ?? 'MELEE') as Parameters<typeof WeaponSkillsRepository.findOrCreate>[1]
      const wtRight = (ctx.weaponRight?.template.weaponType ?? 'MELEE') as Parameters<typeof WeaponSkillsRepository.findOrCreate>[1]
      const skillLeft = await WeaponSkillsRepository.findOrCreate(ctx.char.id, wtLeft)
      const skillRight = await WeaponSkillsRepository.findOrCreate(ctx.char.id, wtRight)
      const antiLeft = await WeaponSkillsRepository.findOrCreate(targetCtx.char.id, wtLeft)
      const antiRight = await WeaponSkillsRepository.findOrCreate(targetCtx.char.id, wtRight)
      const actorGear = gearOf([ctx.weaponLeft, ctx.weaponRight, ...ctx.armor])
      const targetGear = gearOf([targetCtx.weaponLeft, targetCtx.weaponRight, ...targetCtx.armor])
      const [atkLeft, atkRight] = await Promise.all([
        buildAttackerSnapshotAsync(ctx.char, ctx.weaponLeft, skillLeft.skillLevel, ctx.armor, actorGear, targetGear),
        buildAttackerSnapshotAsync(ctx.char, ctx.weaponRight, skillRight.skillLevel, ctx.armor, actorGear, targetGear),
      ])
      const defSnap = buildDefenderSnapshot(targetCtx.char, targetCtx.armor, targetGear, antiLeft.antiSkillLevel, targetCtx.weaponLeft, actorGear)
      const defArmorList = armorListFromEquipped(targetCtx.armor, targetCtx.char, [targetCtx.weaponLeft, targetCtx.weaponRight])

      const res = executeStrikes({
        attackerSnap: atkLeft,
        attackerSnaps: { LEFT_HAND: atkLeft, RIGHT_HAND: atkRight },
        weaponIds: { LEFT_HAND: ctx.weaponLeft?.id ?? null, RIGHT_HAND: ctx.weaponRight?.id ?? null },
        defenderSnap: defSnap,
        // Антимастерство цели — против оружия той руки, которая бьёт (как в дуэли).
        defenderSnaps: { LEFT_HAND: defSnap, RIGHT_HAND: { ...defSnap, antiSkillLevel: antiRight.antiSkillLevel } },
        zoneArmorFor: woundedArmor(target, z => armorOfZone(defArmorList, z)),
        attackZones: ctx.turn.attackZones,
        attackHands: ctx.turn.attackHands,
        blockedZones: targetCtx.turn.blockZones,
        defenderHp: target.hpCurrent,
        counterReach: {
          distance: gridDistance(actor.position, target.position),
          range: Math.max(weaponRangeOf(heldWeapon(target, 'LEFT_HAND', targetCtx.weaponLeft)), weaponRangeOf(heldWeapon(target, 'RIGHT_HAND', targetCtx.weaponRight))),
        },
        intercept: damage => {
          if (!helperIntercepts(target.helper, target.position)) return false
          damageHelper(target.helper!, damage)
          return true
        },
      })
      let intercepted = 0
      for (const r of res.results) {
        if ((targetCtx.turn.moveTo || targetCtx.turn.moved) && r.hit && !r.dodge && !r.block) r.logParts.push('блока не было: ход ушёл на перемещение')
        if (r.intercepted) {
          // Помощник цели принял удар на себя.
          actor.hitsLanded++; intercepted += r.finalDamage
          roundTurns.push({ actor, target, r, intercepted: true })
          continue
        }
        if (r.hit && !r.dodge && !r.block) {
          const stripped = registerWound(target, r.zone, r.finalDamage, armsHolding(targetCtx.weaponLeft, targetCtx.weaponRight))
          if (stripped) r.logParts.push(stripped)
          target.hpCurrent = Math.max(0, target.hpCurrent - r.finalDamage)
          actor.hitsLanded++
          target.hitsTaken++
          const zones = hitZones.get(target.participantId) ?? []
          zones.push(r.zone)
          hitZones.set(target.participantId, zones)
          recordWeaponDamage(actor, r.sourceHand === 'RIGHT_HAND' ? ctx.weaponRight : ctx.weaponLeft, r.finalDamage)
        }
        roundTurns.push({ actor, target, r })
      }
      actor.damageDealt += res.damageToDefender
      target.damageReceived += res.damageToDefender - intercepted
      if (res.counterToAttacker > 0) {
        actor.hpCurrent = Math.max(0, actor.hpCurrent - res.counterToAttacker)
        target.damageDealt += res.counterToAttacker
        actor.damageReceived += res.counterToAttacker
      }
      target.isAlive = target.hpCurrent > 0
      actor.isAlive = actor.hpCurrent > 0
    }

    // ── Помощники и собаки на поле ходят сами, как боты (правка 28.10) ──
    const companionEvents = figuresAct(
      state,
      orderByInitiative([...contexts.values()]).map(ctx => state.participants.find(p => p.participantId === ctx.part.participantId)!),
      contexts, hitZones, () => teamPositioned(teamState), dressed,
    )
    await wearDressed(dressed)

    // Сдавшийся здоров, но на поле не возвращается.
    for (const part of fighters) part.isAlive = part.hpCurrent > 0 && !part.isSurrendered

    // ── Журнал и износ ─────────────────────────────────────
    const roundNumber = state.roundNumber
    const moveRecords = teamMoveRecords(battleId, roundNumber, moved, before, teamState)
    const turnRecords = roundTurns.map(t => ({
      battleId,
      roundNumber,
      actorCharId: t.actor.characterId ?? null,
      targetCharId: t.intercepted ? null : t.target.characterId ?? null,
      targetHelperId: t.intercepted ? t.target.helper?.id ?? null : null,
      action: 'ATTACK' as BattleAction,
      weaponId: t.r.weaponId,
      sourceHand: t.r.sourceHand,
      zone: t.r.zone,
      blockPierced: t.r.blockPierced,
      hit: t.r.hit, dodge: t.r.dodge, block: t.r.block, crit: t.r.crit,
      rawDamage: t.r.rawDamage, finalDamage: t.r.finalDamage,
      logLine: [...(t.intercepted ? [INTERCEPT_MARK] : []), ...t.r.logParts].join(', '),
    }))
    const figureRecords = figureTurnRecords(battleId, state, companionHits, companionEvents)
    const blockRecords = [...contexts.values()]
      // Только те, кто сходил: выбитые раньше раунд за раундом «уходили в защиту».
      .filter(ctx => aliveAtStart.has(ctx.part.participantId) && ctx.part.hasActedThisRound)
      .filter(ctx => blockedOnly(ctx.turn, moved.has(ctx.part.participantId)))
      .map(ctx => ({ battleId, roundNumber, actorCharId: ctx.char.id, action: 'BLOCK' as BattleAction, ...idleNote(ctx.turn) }))
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    await prisma.battleTurn.createMany({ data: [...moveRecords, ...blockRecords, ...turnRecords, ...figureRecords] as any })
    for (const [participantId, zones] of hitZones) {
      const ctx = contexts.get(participantId)
      if (ctx) await applyZonalArmorWear(ctx.armor, zones)
    }

    // ── Итог ───────────────────────────────────────────────
    const peopleLeft = state.participants.some(p => p.isAlive && !p.isSurrendered)
    state.figuresOnly = peopleLeft ? 0 : (state.figuresOnly ?? 0) + 1
    const settled = teamOutcome(teamState)
    const outcome = settled.over || state.figuresOnly <= FIGURES_ONLY_ROUNDS ? settled : { over: true, winnerSide: null }
    if (outcome.over) {
      state.status = 'finishing'
      await BattleRedis.setState(battleId, state)
      const finished = await finishTeamBattle(battleId, teamState, outcome.winnerSide, contexts)
      for (const part of state.participants) {
        if (part.helper) await awardCombatHelper(part.helper, outcome.winnerSide !== null && outcome.winnerSide === part.side)
      }
      await BattleRedis.deleteState(battleId)
      return finished
    }

    state.roundNumber++
    state.roundDeadline = Date.now() + TURN_TIMEOUT_MS
    for (const part of state.participants) {
      part.hasActedThisRound = false
      part.pendingAction = undefined
      part.pendingTurn = undefined
    }
    await BattleRedis.setState(battleId, state)
    // Людей на поле не осталось, стоят только помощники и собаки: ходить некому, и бой
    // зависал навсегда. Доигрывают сами, пока одна сторона не выбита или не вышли раунды.
    if (!peopleLeft) return await this._resolveRoundTeam(battleId, state)

    return {
      roundNumber,
      battleOver: false,
      participants: state.participants.map(p => ({
        participantId: p.participantId,
        characterId: p.characterId,
        side: p.side,
        hpCurrent: p.hpCurrent,
        isAlive: p.isAlive,
        position: p.position,
        helper: p.helper ? { name: p.helper.name, hp: p.helper.hp, hpMax: p.helper.hpMax, alive: p.helper.alive, tactic: p.helper.tactic, level: p.helper.level } : null,
      })),
      turns: [
        ...roundTurns.map(t => ({
          actor: t.actor.characterId, target: t.target.characterId, action: 'attack',
          hit: t.r.hit, dodge: t.r.dodge, block: t.r.block, crit: t.r.crit, lucky: t.r.lucky,
          zone: t.r.zone, sourceHand: t.r.sourceHand,
          rawDamage: t.r.rawDamage, finalDamage: t.r.finalDamage, counterDamage: 0,
          logParts: t.r.logParts,
        })),
        ...companionEvents.flatMap(companionTurnEvents),
      ],
    }
  },

  async _resolveRoundPvp(battleId: string, state: LiveBattleState): Promise<Record<string, unknown> & { battleOver?: boolean }> {
    const [part1, part2] = state.participants.filter(p => p.characterId)
    if (!part1 || !part2) {
      logger.error({ battleId }, 'PvP round resolve: cannot find two character participants')
      return { roundNumber: state.roundNumber, waiting: false }
    }

    const [char1, char2] = await Promise.all([
      CharactersRepository.findById(part1.characterId!),
      CharactersRepository.findById(part2.characterId!),
    ])
    if (!char1 || !char2) {
      logger.error({ battleId }, 'PvP round resolve: character not found')
      return { roundNumber: state.roundNumber, waiting: false }
    }

    tickBattleEffects(state, part1, char1)
    tickBattleEffects(state, part2, char2)
    const utility1 = await applyPendingUtility(state, part1, char1)
    const utility2 = await applyPendingUtility(state, part2, char2)
    await applyPendingSwaps(battleId, state.roundNumber, part1, char1.id, utility1)
    await applyPendingSwaps(battleId, state.roundNumber, part2, char2.id, utility2)

    const [held1Left, held1Right, held2Left, held2Right] = await Promise.all([
      part1.leftWeaponInstanceId || part1.weaponInstanceId ? ItemsRepository.findInstanceById(part1.leftWeaponInstanceId ?? part1.weaponInstanceId!) : Promise.resolve(null),
      part1.rightWeaponInstanceId ? ItemsRepository.findInstanceById(part1.rightWeaponInstanceId) : Promise.resolve(null),
      part2.leftWeaponInstanceId || part2.weaponInstanceId ? ItemsRepository.findInstanceById(part2.leftWeaponInstanceId ?? part2.weaponInstanceId!) : Promise.resolve(null),
      part2.rightWeaponInstanceId ? ItemsRepository.findInstanceById(part2.rightWeaponInstanceId) : Promise.resolve(null),
    ])
    const weapon1Left = heldWeapon(part1, 'LEFT_HAND', held1Left)
    const weapon1Right = heldWeapon(part1, 'RIGHT_HAND', held1Right)
    const weapon2Left = heldWeapon(part2, 'LEFT_HAND', held2Left)
    const weapon2Right = heldWeapon(part2, 'RIGHT_HAND', held2Right)
    const weapon1 = weapon1Left
    const weapon2 = weapon2Left

    const [equippedItems1, equippedItems2] = await Promise.all([
      ItemsRepository.findEquipped(char1.id),
      ItemsRepository.findEquipped(char2.id),
    ])
    const armor1 = equippedItems1.filter(i => (i.template.type === 'ARMOR' || (i.template.type === 'ACCESSORY' && i.durabilityCurrent > 0)))
    const armor2 = equippedItems2.filter(i => (i.template.type === 'ARMOR' || (i.template.type === 'ACCESSORY' && i.durabilityCurrent > 0)))
    const armorList1 = armorListFromEquipped(armor1, char1, [weapon1Left, weapon1Right])
    const armorList2 = armorListFromEquipped(armor2, char2, [weapon2Left, weapon2Right])

    const wtype1 = (weapon1Left?.template.weaponType ?? 'MELEE') as Parameters<typeof WeaponSkillsRepository.findOrCreate>[1]
    const wtype2 = (weapon2Left?.template.weaponType ?? 'MELEE') as Parameters<typeof WeaponSkillsRepository.findOrCreate>[1]
    const skill1 = await WeaponSkillsRepository.findOrCreate(char1.id, wtype1)
    const skill1Right = await WeaponSkillsRepository.findOrCreate(char1.id, (weapon1Right?.template.weaponType ?? 'MELEE') as Parameters<typeof WeaponSkillsRepository.findOrCreate>[1])
    const skill2 = await WeaponSkillsRepository.findOrCreate(char2.id, wtype2)
    const skill2Right = await WeaponSkillsRepository.findOrCreate(char2.id, (weapon2Right?.template.weaponType ?? 'MELEE') as Parameters<typeof WeaponSkillsRepository.findOrCreate>[1])
    const wtype1Right = (weapon1Right?.template.weaponType ?? 'MELEE') as Parameters<typeof WeaponSkillsRepository.findOrCreate>[1]
    const wtype2Right = (weapon2Right?.template.weaponType ?? 'MELEE') as Parameters<typeof WeaponSkillsRepository.findOrCreate>[1]
    const antiSkill1vs2 = await WeaponSkillsRepository.findOrCreate(char1.id, wtype2)
    const antiSkill1vs2Right = await WeaponSkillsRepository.findOrCreate(char1.id, wtype2Right)
    const antiSkill2vs1 = await WeaponSkillsRepository.findOrCreate(char2.id, wtype1)
    const antiSkill2vs1Right = await WeaponSkillsRepository.findOrCreate(char2.id, wtype1Right)

    const gear1 = gearOf([weapon1Left, weapon1Right, ...armor1])
    const gear2 = gearOf([weapon2Left, weapon2Right, ...armor2])
    const [snap1Atk, snap1RightAtk, snap2Atk, snap2RightAtk] = await Promise.all([
      buildAttackerSnapshotAsync(char1, weapon1Left, skill1.skillLevel, armor1, gear1, gear2),
      buildAttackerSnapshotAsync(char1, weapon1Right, skill1Right.skillLevel, armor1, gear1, gear2),
      buildAttackerSnapshotAsync(char2, weapon2Left, skill2.skillLevel, armor2, gear2, gear1),
      buildAttackerSnapshotAsync(char2, weapon2Right, skill2Right.skillLevel, armor2, gear2, gear1),
    ])
    const weight1 = armor1.reduce((sum, item) => sum + item.weight, 0) + (weapon1Left?.weight ?? 0) + (weapon1Right?.weight ?? 0)
    const weight2 = armor2.reduce((sum, item) => sum + item.weight, 0) + (weapon2Left?.weight ?? 0) + (weapon2Right?.weight ?? 0)
    snap1Atk.equipmentWeight = weight1; snap1RightAtk.equipmentWeight = weight1
    snap2Atk.equipmentWeight = weight2; snap2RightAtk.equipmentWeight = weight2
    const snap1Def = buildDefenderSnapshot(char1, armor1, gear1, antiSkill1vs2.antiSkillLevel, weapon1, gear2)
    const snap1DefRight = buildDefenderSnapshot(char1, armor1, gear1, antiSkill1vs2Right.antiSkillLevel, weapon1, gear2)
    const snap2Def = buildDefenderSnapshot(char2, armor2, gear2, antiSkill2vs1.antiSkillLevel, weapon2, gear1)
    const snap2DefRight = buildDefenderSnapshot(char2, armor2, gear2, antiSkill2vs1Right.antiSkillLevel, weapon2, gear1)

    // Выбитый раньше уже не ходит: за него дерутся его помощник и собака на поле.
    const turn1 = utility1 || !part1.isAlive
      ? normalizeTurn({ stance: 'defense4', attackZones: [], blockZones: [] })
      : part1.pendingTurn ?? legacyActionToTurn(part1.pendingAction ?? 'attack')
    const turn2 = utility2 || !part2.isAlive
      ? normalizeTurn({ stance: 'defense4', attackZones: [], blockZones: [] })
      : part2.pendingTurn ?? legacyActionToTurn(part2.pendingAction ?? 'attack')
    const [stood1, stood2] = [part1.isAlive, part2.isAlive]
    // Цель — помощник или собака соперника; выбита — удар идёт по самому сопернику.
    const figureTarget1 = enemyFigure(state, part1, turn1.targetParticipantId)
    const figureTarget2 = enemyFigure(state, part2, turn2.targetParticipantId)
    try {
      for (const [part, turn] of [[part1, turn1], [part2, turn2]] as const) {
        if (part1.isAlive && part2.isAlive) selectEnemyTarget(part, state.participants, parseCompanionId(turn.targetParticipantId) ? undefined : turn.targetParticipantId)
      }
    } catch {
      throw new AppError(ErrorCode.BATTLE_INVALID_ACTION, 'Invalid battle target', 400)
    }

    let hp1 = part1.hpCurrent
    let hp2 = part2.hpCurrent

    type TurnRec = { actorPart: LiveParticipant; defenderPart: LiveParticipant; r: HandStrikeResult; intercepted?: boolean }
    const roundTurns: TurnRec[] = []
    const hitZonesOn1: BodyZone[] = []
    const hitZonesOn2: BodyZone[] = []

    const doStrike = (
      atkPart: LiveParticipant, atkSnap: AttackerSnapshot, atkSnaps: Record<AttackHand, AttackerSnapshot>, weaponIds: Record<AttackHand, string | null>, atkTurn: ZonalTurnInput,
      defPart: LiveParticipant, defSnap: DefenderSnapshot, defSnaps: Record<AttackHand, DefenderSnapshot>, defArmorList: EquipArmorLike[], defTurn: ZonalTurnInput
    ) => {
      const defHp = defPart === part1 ? hp1 : hp2
      const res = executeStrikes({
        attackerSnap: atkSnap, attackerSnaps: atkSnaps, weaponIds, defenderSnap: defSnap, defenderSnaps: defSnaps,
        zoneArmorFor: woundedArmor(defPart, (z) => armorOfZone(defArmorList, z)),
        attackZones: atkTurn.attackZones,
        attackHands: atkTurn.attackHands,
        blockedZones: defTurn.blockZones,
        defenderHp: defHp,
        counterReach: {
          distance: gridDistance(part1.position, part2.position),
          range: defPart === part1
            ? Math.max(weaponRangeOf(heldWeapon(part1, 'LEFT_HAND', weapon1Left)), weaponRangeOf(heldWeapon(part1, 'RIGHT_HAND', weapon1Right)))
            : Math.max(weaponRangeOf(heldWeapon(part2, 'LEFT_HAND', weapon2Left)), weaponRangeOf(heldWeapon(part2, 'RIGHT_HAND', weapon2Right))),
        },
        intercept: damage => {
          if (!helperIntercepts(defPart.helper, defPart.position)) return false
          damageHelper(defPart.helper!, damage)
          return true
        },
      })
      let intercepted = 0
      for (const r of res.results) {
        if ((defTurn.moveTo || defTurn.moved) && r.hit && !r.dodge && !r.block) r.logParts.push('блока не было: ход ушёл на перемещение')
        if (r.intercepted) {
          // Помощник цели принял удар на себя.
          atkPart.hitsLanded++; intercepted += r.finalDamage
          roundTurns.push({ actorPart: atkPart, defenderPart: defPart, r, intercepted: true })
          continue
        }
        if (r.hit && !r.dodge && !r.block) {
          const stripped = registerWound(defPart, r.zone, r.finalDamage, defPart === part1 ? armsHolding(weapon1Left, weapon1Right) : armsHolding(weapon2Left, weapon2Right))
          if (stripped) r.logParts.push(stripped)
          if (defPart === part1) { hp1 = Math.max(0, hp1 - r.finalDamage); hitZonesOn1.push(r.zone) }
          else { hp2 = Math.max(0, hp2 - r.finalDamage); hitZonesOn2.push(r.zone) }
          atkPart.hitsLanded++; defPart.hitsTaken++
          const strikeWeapon = r.sourceHand === 'RIGHT_HAND'
            ? (atkPart === part1 ? weapon1Right : weapon2Right)
            : (atkPart === part1 ? weapon1Left : weapon2Left)
          recordWeaponDamage(atkPart, strikeWeapon, r.finalDamage)
        }
        roundTurns.push({ actorPart: atkPart, defenderPart: defPart, r })
      }
      atkPart.damageDealt += res.damageToDefender
      defPart.damageReceived += res.damageToDefender - intercepted
      if (res.counterToAttacker > 0) {   // защитник заблокировал и дал ответку
        if (atkPart === part1) hp1 = Math.max(0, hp1 - res.counterToAttacker)
        else hp2 = Math.max(0, hp2 - res.counterToAttacker)
        defPart.damageDealt += res.counterToAttacker
        atkPart.damageReceived += res.counterToAttacker
      }
    }

    // ── Движение / дистанция ──────────────────────────────
    const from1 = { ...part1.position }
    const from2 = { ...part2.position }
    const [moved1, moved2] = applySimultaneousDuelMoves(
      state,
      part1,
      turn1.moveTo,
      part2,
      turn2.moveTo,
    )
    syncGridDistance(state)
    const projected = positionedParticipants(state)
    const gridPart1 = projected.find(p => p.participantId === part1.participantId)!
    const gridPart2 = projected.find(p => p.participantId === part2.participantId)!
    const doStrike1 = part2.isAlive && !figureTarget1 && !moved1 && turn1.attackZones.length > 0
      && turn1.attackHands.every(hand => canAttackTarget(gridPart1, gridPart2, projected, weaponRangeOf(hand === 'RIGHT_HAND' ? weapon1Right : weapon1Left)))
    const doStrike2 = part1.isAlive && !figureTarget2 && !moved2 && turn2.attackZones.length > 0
      && turn2.attackHands.every(hand => canAttackTarget(gridPart2, gridPart1, projected, weaponRangeOf(hand === 'RIGHT_HAND' ? weapon2Right : weapon2Left)))

    // №229, Дима 09.12: инициативы нет, удары раунда идут в обе стороны. Выбитый
    // этим раундом свой удар всё равно наносит; ничья, если упали оба.
    if (doStrike1) doStrike(part1, snap1Atk, { LEFT_HAND: snap1Atk, RIGHT_HAND: snap1RightAtk }, { LEFT_HAND: weapon1Left?.id ?? null, RIGHT_HAND: weapon1Right?.id ?? null }, turn1, part2, snap2Def, { LEFT_HAND: snap2Def, RIGHT_HAND: snap2DefRight }, armorList2, turn2)
    if (doStrike2) doStrike(part2, snap2Atk, { LEFT_HAND: snap2Atk, RIGHT_HAND: snap2RightAtk }, { LEFT_HAND: weapon2Left?.id ?? null, RIGHT_HAND: weapon2Right?.id ?? null }, turn2, part1, snap1Def, { LEFT_HAND: snap1Def, RIGHT_HAND: snap1DefRight }, armorList1, turn1)

    // Удары по чужим помощнику и собаке, потом ходят сами фигуры (Дима 02.01), всё как в групповом бою.
    const fighters = new Map<string, RoundFighter>([
      [part1.participantId, { char: char1, weaponLeft: weapon1Left, weaponRight: weapon1Right, armor: armor1, turn: turn1 }],
      [part2.participantId, { char: char2, weaponLeft: weapon2Left, weaponRight: weapon2Right, armor: armor2, turn: turn2 }],
    ])
    const figureHits: FigureHit[] = []
    const dressed = await loadDressed([part1, part2])
    for (const [part, turn, hasMoved] of [[part1, turn1, moved1], [part2, turn2, moved2]] as const) {
      if (hasMoved || turn.attackZones.length === 0) continue
      figureHits.push(...await strikeFigure(state, part, fighters.get(part.participantId)!, () => positionedParticipants(state), dressed) ?? [])
    }
    for (const [part, hp] of [[part1, hp1], [part2, hp2]] as const) { part.hpCurrent = hp; part.isAlive = hp > 0 }
    const figureEvents = figuresAct(state, [part1, part2], fighters,
      new Map([[part1.participantId, hitZonesOn1], [part2.participantId, hitZonesOn2]]), () => positionedParticipants(state), dressed)
    await wearDressed(dressed)
    hp1 = part1.hpCurrent
    hp2 = part2.hpCurrent

    const moveEvents = [
      ...(moved1 ? [{ actor: part1.characterId, action: 'move', from: null, to: part1.position, hit: false, dodge: false, block: false, crit: false, lucky: false, blockPierced: false, rawDamage: 0, finalDamage: 0, counterDamage: 0, logParts: [`Перемещение в (${part1.position.x}, ${part1.position.y})`] }] : []),
      ...(moved2 ? [{ actor: part2.characterId, action: 'move', from: null, to: part2.position, hit: false, dodge: false, block: false, crit: false, lucky: false, blockPierced: false, rawDamage: 0, finalDamage: 0, counterDamage: 0, logParts: [`Перемещение в (${part2.position.x}, ${part2.position.y})`] }] : []),
    ]

    const roundNumber = state.roundNumber

    // Износ оружия
    for (const handWeapon of [weapon1Left, weapon1Right, weapon2Left, weapon2Right]) {
      if (handWeapon && [...roundTurns, ...figureHits].some(t => t.r.weaponId === handWeapon.id && t.r.hit && !t.r.dodge && !t.r.block)) {
        const lost = rollWear(1, BalanceConfig.durability.weaponLossPerBattle)
        if (lost > 0) await ItemsRepository.updateDurability(handWeapon.id, Math.max(0, handWeapon.durabilityCurrent - lost))
      }
    }
    // Зональный износ брони — ломается то, во что бьют
    await applyZonalArmorWear(armor1, hitZonesOn1)
    await applyZonalArmorWear(armor2, hitZonesOn2)

    const turnRecords = roundTurns.map(t => ({
      battleId, roundNumber,
      actorCharId: t.actorPart.characterId ?? null,
      targetCharId: t.intercepted ? null : t.defenderPart.characterId ?? null,
      targetHelperId: t.intercepted ? t.defenderPart.helper?.id ?? null : null,
      action: 'ATTACK' as BattleAction,
      weaponId: t.r.weaponId,
      sourceHand: t.r.sourceHand,
      zone: t.r.zone,
      blockPierced: t.r.blockPierced,
      hit: t.r.hit, dodge: t.r.dodge, block: t.r.block, crit: t.r.crit,
      rawDamage: t.r.rawDamage, finalDamage: t.r.finalDamage,
      logLine: [...(t.intercepted ? [INTERCEPT_MARK] : []), ...t.r.logParts].join(', '),
    }))
    const moveRecords = [
      ...(moved1 ? [{ battleId, roundNumber, actorCharId: part1.characterId, action: 'MOVE' as BattleAction, fromX: from1.x, fromY: from1.y, toX: part1.position.x, toY: part1.position.y }] : []),
      ...(moved2 ? [{ battleId, roundNumber, actorCharId: part2.characterId, action: 'MOVE' as BattleAction, fromX: from2.x, fromY: from2.y, toX: part2.position.x, toY: part2.position.y }] : []),
    ]
    const blockRecords = [
      ...(stood1 && blockedOnly(turn1, moved1) ? [{ battleId, roundNumber, actorCharId: part1.characterId, action: 'BLOCK' as BattleAction, ...idleNote(turn1) }] : []),
      ...(stood2 && blockedOnly(turn2, moved2) ? [{ battleId, roundNumber, actorCharId: part2.characterId, action: 'BLOCK' as BattleAction, ...idleNote(turn2) }] : []),
    ]
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    await prisma.battleTurn.createMany({ data: [...moveRecords, ...blockRecords, ...turnRecords, ...figureTurnRecords(battleId, state, figureHits, figureEvents)] as any })

    const p1Dead = !part1.isAlive
    const p2Dead = !part2.isAlive
    // Правило групповых боёв и боёв с ботом (Дима 10.11: «пока всех не перебьют»): хозяина
    // выбили, а его помощник или собака на поле — бой идёт дальше. Вышли раунды — по людям.
    const holds1 = !p1Dead || companionCells([part1]).length > 0
    const holds2 = !p2Dead || companionCells([part2]).length > 0
    state.figuresOnly = p1Dead && p2Dead ? (state.figuresOnly ?? 0) + 1 : 0
    const outOfRounds = roundNumber >= BalanceConfig.battleRounds.duel || state.figuresOnly > FIGURES_ONLY_ROUNDS
    const battleOver = !holds1 || !holds2 || outOfRounds

    if (battleOver) {
      state.status = 'finishing'
      const [up1, up2] = holds1 && holds2 ? [!p1Dead, !p2Dead] : [holds1, holds2]
      const winnerId = up1 && !up2 ? char1.id : up2 && !up1 ? char2.id : null
      await BattleRedis.setState(battleId, state)
      return this._finishPvpBattle(battleId, state, char1, char2, part1, part2, winnerId, weapon1, weapon2, skill1.skillLevel, skill2.skillLevel)
    }

    state.roundNumber++
    state.roundDeadline = Date.now() + TURN_TIMEOUT_MS
    part1.hasActedThisRound = false
    part2.hasActedThisRound = false
    part1.pendingAction = undefined
    part2.pendingAction = undefined
    part1.pendingTurn = undefined
    part2.pendingTurn = undefined
    await BattleRedis.setState(battleId, state)

    // Людей на поле не осталось: помощники и собаки доигрывают сами.
    if (p1Dead && p2Dead) return await this._resolveRoundPvp(battleId, state)

    return {
      roundNumber,
      distance: state.distance,
      turns: [
      ...moveEvents, ...roundTurns.map(t => ({ actor: t.actorPart.characterId, action: 'attack', ...t.r })),
      ...figureHits.map(t => ({ actor: t.actor.characterId, action: 'attack', ...t.r })),
      ...figureEvents.flatMap(companionTurnEvents)],
      player1Hp: hp1,
      player2Hp: hp2,
      battleOver: false,
    }
  },

  // -------------------------------------------------------
  // Finish PvP battle
  // -------------------------------------------------------
  async _finishPvpBattle(
    battleId: string,
    state: LiveBattleState,
    char1: CharacterWithStats,
    char2: CharacterWithStats,
    part1: LiveParticipant,
    part2: LiveParticipant,
    winnerId: string | null,
    weapon1: ItemWithTemplate | null,
    weapon2: ItemWithTemplate | null,
    skill1Level: number,
    skill2Level: number
  ) {
    const levelDiff = Math.abs(char1.battleLevel - char2.battleLevel)

    const result1 = winnerId === char1.id ? 'PVP_WIN' : winnerId === char2.id ? 'PVP_LOSS' : 'DRAW'
    const result2 = winnerId === char2.id ? 'PVP_WIN' : winnerId === char1.id ? 'PVP_LOSS' : 'DRAW'

    const bonus1 = ((await TerritoriesService.bonusesForCharacter(char1.id)).BATTLE_EXP ?? 0) + await CityService.expBonus(char1.id)
    const bonus2 = ((await TerritoriesService.bonusesForCharacter(char2.id)).BATTLE_EXP ?? 0) + await CityService.expBonus(char2.id)
    // Мощность цели — рейтинговая («Ревизия 2»): рейтинг статов вместе с
    // надетыми вещами (то же правило, что в досье) + половина суммы уровней
    // + навык. До 28.10 вещи в мощность не входили, и победа над хорошо
    // одетым соперником стоила столько же, сколько над голым.
    const [gear1, gear2] = await Promise.all([char1.id, char2.id].map(ownerId => prisma.itemInstance.findMany({
      where: { ownerId, isEquipped: true, status: { not: 'DELETED' } }, include: { template: true },
    })))
    const power1 = calcRatingPower({
      battleLevel: char1.battleLevel, economicLevel: char1.economicLevel, productionLevel: char1.productionLevel,
      weaponSkillLevel: skill1Level, baseRating: calcCharacterRating(char1.stats!, gear1),
    })
    const power2 = calcRatingPower({
      battleLevel: char2.battleLevel, economicLevel: char2.economicLevel, productionLevel: char2.productionLevel,
      weaponSkillLevel: skill2Level, baseRating: calcCharacterRating(char2.stats!, gear2),
    })
    // №114: опыт от того, насколько ты сильнее противника (со всем надетым).
    const [rating1, rating2] = await Promise.all([characterRating(char1.id), characterRating(char2.id)])
    // Урон помощника и собаки идёт хозяину в зачёт, как в остальных боях.
    const exp1 = calcBattleExp({
      ratingCoeff: ratingExpCoeff(rating1, rating2),
      damageDealt: part1.damageDealt + companionDamage(part1), targetPower: power2, targetMaxHp: char2.hpMax,
      targetHealed: part2.healedTotal,
      playerLevel: char1.battleLevel, targetLevel: char2.battleLevel,
      result: result1 as 'PVP_WIN' | 'PVP_LOSS' | 'DRAW',
    }) * (1 + bonus1) * injuryEffects(char1).exp
    const exp2 = calcBattleExp({
      ratingCoeff: ratingExpCoeff(rating2, rating1),
      damageDealt: part2.damageDealt + companionDamage(part2), targetPower: power1, targetMaxHp: char1.hpMax,
      targetHealed: part1.healedTotal,
      playerLevel: char2.battleLevel, targetLevel: char1.battleLevel,
      result: result2 as 'PVP_WIN' | 'PVP_LOSS' | 'DRAW',
    }) * (1 + bonus2) * injuryEffects(char2).exp

    const wskEntries1 = weaponExpByType(part1, weapon1, char2.hpMax, winnerId === char1.id, levelDiff)
    const wskEntries2 = weaponExpByType(part2, weapon2, char1.hpMax, winnerId === char2.id, levelDiff)
    const wskExp1 = wskEntries1.reduce((sum, entry) => sum + entry.exp, 0)
    const wskExp2 = wskEntries2.reduce((sum, entry) => sum + entry.exp, 0)

    const finished = await withTransaction(async (tx) => {
      // Повторный бой той же пары за сутки даёт четверть опыта. Основная и
      // самая мягкая мера против договорных боёв: друзья, честно
      // подравшиеся дважды, теряют немного, а пара, гоняющая двадцать боёв
      // подряд, не получает почти ничего. Бан за это не выдаётся —
      // договорной бой от дружеского отличается только намерением.
      //
      // Текущий бой уже записан участниками, поэтому вычитаем его: пара
      // «первый бой за сутки» иначе считалась бы повторной.
      const pairToday = Math.max(0, (await pairBattlesToday(tx, char1.id, char2.id)) - 1)
      const repeatCoeff = repeatBattleCoeff(pairToday)

      // В журнал и ответ идёт ровно то, что начислено: раньше там стоял опыт без повтора.
      const gained1 = Math.round(exp1 * repeatCoeff)
      const gained2 = Math.round(exp2 * repeatCoeff)
      const progression1 = await applyBattleProgression(tx, char1, {
        expGain: gained1,
        hpCurrentAfterBattle: part1.hpCurrent,
        won: winnerId === char1.id,
      })

      const progression2 = await applyBattleProgression(tx, char2, {
        expGain: gained2,
        hpCurrentAfterBattle: part2.hpCurrent,
        won: winnerId === char2.id,
      })

      // Травмы v8: дуэль со Стрелок — обычные шансы травм. Ничья травм не даёт.
      // Засада (№196): проигравший в критическое (второе за сутки — кома),
      // победитель без травм.
      if (winnerId && state.ambush) {
        const loser = winnerId === char1.id ? char2 : char1
        const winner = winnerId === char1.id ? char1 : char2
        const tier = await knockOut(tx, loser.id)
        const attackerWon = winner.id === state.ambush.attackerId
        await tx.gameNotice.create({ data: {
          characterId: winner.id,
          text: attackerWon
            ? `Засада удалась: ${loser.nickname} повержен(а)${tier ? ' и в реанимации' : ''}.`
            : `Вы отбились от засады: ${loser.nickname} повержен(а)${tier ? ' и в реанимации' : ''}.`,
        } })
      } else if (winnerId) {
        for (const char of [char1, char2]) await recordFairInjury(tx, char.id, { won: winnerId === char.id })
      }

      // Weapon skill exp follows the hand and weapon family that produced damage.
      for (const entry of wskEntries1) await saveWeaponSkillExp(tx as typeof prisma, char1.id, entry.weaponType, entry.exp)
      for (const entry of wskEntries2) await saveWeaponSkillExp(tx as typeof prisma, char2.id, entry.weaponType, entry.exp)

      // Update battle
      await tx.battle.update({
        where: { id: battleId },
        data: {
          status: 'FINISHED',
          winnerId,
          winnerParticipantId:
            winnerId === char1.id ? part1.participantId :
            winnerId === char2.id ? part2.participantId : null,
          finishedAt: new Date(),
          roundCount: state.roundNumber,
        },
      })

      // Update participants
      for (const [part, char] of [[part1, char1], [part2, char2]] as const) {
        await tx.battleParticipant.updateMany({
          where: { battleId, characterId: char.id },
          data: {
            hpCurrent: part.hpCurrent, isAlive: part.isAlive, isSurrendered: part.isSurrendered,
            damageDealt: part.damageDealt, damageReceived: part.damageReceived,
            hitsLanded: part.hitsLanded, hitsTaken: part.hitsTaken,
            expGained: char.id === char1.id ? gained1 : gained2,
            moneyGained: 0,
          },
        })
      }

      // Anti-abuse: пометить бой как подозрительный если один из игроков
      // нанёс 0 урона (возможно договорной бой)
      const isSuspicious = [part1, part2].some(part => part.damageDealt + companionDamage(part) === 0)
      if (isSuspicious) {
        await tx.battle.update({
          where: { id: battleId },
          data: { isSuspicious: true, suspicionReason: 'zero_damage_participant' },
        })
      }

      await BattleRedis.deleteState(battleId)

      audit('battle.finished', {
        battleId, type: 'PVP_DUEL', winnerId,
        char1: { id: char1.id, exp: gained1, wskExp: wskExp1 },
        char2: { id: char2.id, exp: gained2, wskExp: wskExp2 },
      })

      return {
        battleOver: true,
        winnerId,
        char1: { expGain: gained1, weaponExpGain: wskExp1, newLevel: progression1.newLevel, levelsGained: progression1.levelsGained, hp: Math.max(1, part1.hpCurrent) },
        char2: { expGain: gained2, weaponExpGain: wskExp2, newLevel: progression2.newLevel, levelsGained: progression2.levelsGained, hp: Math.max(1, part2.hpCurrent) },
        rounds: state.roundNumber,
        repeatCoeff,
      }
    })
    // Повторный бой той же пары режет и опыт помощника, иначе его качали бы с другом.
    for (const [part, char] of [[part1, char1], [part2, char2]] as const) {
      await awardCombatHelper(part.helper, winnerId === char.id, finished.repeatCoeff)
    }
    // Пригород (Дима 08.12): проигравший отдаёт мешок победителю.
    await settleDuel(battleId, winnerId).catch(err => logger.warn({ err, battleId }, '[outskirts] мешок после дуэли не поделён'))
    return finished
  },

  async _finishBattle(battleId: string, state: LiveBattleState, winnerId: string | null) {
    // Update battle status
    await prisma.battle.update({
      where: { id: battleId },
      data: { status: 'FINISHED', winnerId, finishedAt: new Date(), roundCount: state.roundNumber },
    })

    // CRITICAL FIX: unlock ALL character participants back to ACTIVE
    // Without this, characters stay IN_BATTLE forever after surrender/disconnect
    const characterIds = state.participants
      .filter(p => p.characterId)
      .map(p => p.characterId!)
    if (characterIds.length > 0) {
      await prisma.character.updateMany({
        where: { id: { in: characterIds } },
        data: { status: 'ACTIVE' },
      })
    }

    await BattleRedis.deleteState(battleId)
    return { battleOver: true, winnerId }
  },

  // -------------------------------------------------------
  // List open PvP duels
  // -------------------------------------------------------
  async listOpenDuels(userId: string) {
    const char = await CharactersRepository.findByUserId(userId)
    const charLevel = char?.battleLevel ?? 1

    const battles = await prisma.battle.findMany({
      where: {
        type: 'PVP_DUEL',
        status: 'WAITING_PLAYERS',
        createdAt: { gt: new Date(Date.now() - 30 * 60 * 1000) }, // не старше 30 мин
      },
      include: {
        participants: {
          include: { character: { select: { nickname: true, battleLevel: true, archetype: true } } },
          take: 1,
        },
      },
      orderBy: { createdAt: 'desc' },
      take: 50,
    })

    return battles.map(b => {
      const creator = b.participants[0]
      return {
        battleId: b.id,
        levelMin: b.levelMin,
        levelMax: b.levelMax,
        createdAt: b.createdAt,
        creator: creator?.character
          ? { nickname: creator.character.nickname, level: creator.character.battleLevel, archetype: creator.character.archetype }
          : null,
        canJoin: charLevel >= b.levelMin && charLevel <= b.levelMax && char?.status === 'ACTIVE',
      }
    })
  },

  // -------------------------------------------------------
  // Battle history
  // -------------------------------------------------------
  async getBattleHistory(userId: string, page: number, limit: number) {
    const char = await CharactersRepository.findByUserId(userId)
    if (!char) throw new AppError(ErrorCode.CHARACTER_NOT_FOUND, 'Персонаж не найден', 404)
    return this.historyOf(char, page, limit)
  },

  /** История чужого бойца по нику (обещание игрокам 22.10: «анализ логов
   *  соперников обязателен»). Невидимок не показываем. */
  async getHistoryByNickname(nickname: string, page: number, limit: number) {
    const char = await prisma.character.findFirst({ where: { nickname: { equals: nickname.trim(), mode: 'insensitive' } } })
    if (!char || char.isInvisible) throw new AppError(ErrorCode.CHARACTER_NOT_FOUND, 'Боец с таким ником не найден', 404)
    return { nickname: char.nickname, ...(await this.historyOf(char, page, limit)) }
  },

  async historyOf(char: { id: string }, page: number, limit: number) {
    const skip = (page - 1) * limit

    const [battles, total] = await Promise.all([
      prisma.battle.findMany({
        where: {
          status: 'FINISHED',
          participants: { some: { characterId: char.id } },
        },
        include: {
          participants: {
            include: {
              character: { select: { nickname: true, battleLevel: true } },
              bot: { select: { name: true, battleLevel: true } },
            },
          },
        },
        orderBy: { finishedAt: 'desc' },
        skip,
        take: limit,
      }),
      prisma.battle.count({
        where: {
          status: 'FINISHED',
          participants: { some: { characterId: char.id } },
        },
      }),
    ])

    const items = battles.map(b => {
      const myPart = b.participants.find(p => p.characterId === char.id)
      const oppPart = b.participants.find(p => p.characterId !== char.id || p.botId)
      const won = b.winnerParticipantId === myPart?.id
      const result = b.winnerParticipantId === null ? 'draw' : won ? 'win' : 'lose'
      const opponent = oppPart?.character?.nickname ?? oppPart?.bot?.name ?? '?'
      const opponentLevel = oppPart?.character?.battleLevel ?? oppPart?.bot?.battleLevel ?? 0
      return {
        id: b.id,
        type: b.type,
        result,
        opponent,
        opponentLevel,
        expGain: myPart?.expGained ?? 0, // expGain хранится в Character.battleExp, не в BattleParticipant
        moneyGain: myPart?.moneyGained ?? 0,
        rounds: b.roundCount,
        finishedAt: b.finishedAt,
      }
    })

    return { items, total, page, limit, pages: Math.ceil(total / limit) }
  },
}
