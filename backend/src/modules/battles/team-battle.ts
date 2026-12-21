import { BalanceConfig } from '../../config/balance.config'
/**
 * Командный бой: N против N на той же сетке и по тем же зонам, что и дуэль.
 *
 * Дуэльный резолвер написан на ровно двух бойцов — переменные part1/part2
 * идут через весь расчёт. Разворачивать его на команды означало бы
 * переписать заново уже работающий и оттестированный код, поэтому здесь
 * лежит отдельный проход по списку участников, а формулы удара, брони и
 * опыта переиспользуются как есть.
 */
import type { BattleAction } from '@prisma/client'
import type { BodyZone } from '@prisma/client'
import { prisma } from '../../shared/db/prisma'
import { AppError } from '../../shared/errors/app-error'
import { ErrorCode } from '../../shared/errors/error-codes'
import { withTransaction } from '../../shared/db/transaction'
import { audit } from '../../shared/logger/audit-logger'
import { CharactersRepository, type CharacterWithStats } from '../characters/characters.repository'
import { ItemsRepository, type ItemWithTemplate } from '../items/item-instance.repository'
import { WeaponSkillsRepository, saveWeaponSkillExp } from '../weapon-skills/weapon-skills.repository'
import { applyBattleProgression } from '../experience/progression'
import { calcBattleExp, calcCharacterRating, calcRatingPower, typicalTargetPower } from '../stats/stats.formulas'
import { CityService } from '../city/city.service'
import { TerritoriesService } from '../territories/territories.service'
import { calcInitiative, weaponExpByType } from './battle.formulas'
import { companionCells, companionDamage, type CompanionOwner } from './companions'
import { injuryEffects } from './injuries.formulas'
import { recordFairInjury } from './hospital.service'
import { normalizeTurn, type ZonalTurnInput } from './zones'
import {
  arenaBlockers,
  canAttackTarget,
  gridDistance,
  resolveSimultaneousMoves,
  type Arena,
  type GridPosition,
  type PositionedParticipant,
} from './grid'

/** Больше десяти на сторону сетка не разводит: спавнов ровно по высоте поля. */
export const TEAM_MAX_PER_SIDE = 10
/** Страховка от вечного группового боя (BalanceConfig.battleRounds.team, Дима 03.12). */
export const teamRoundLimit = () => BalanceConfig.battleRounds.team

export interface TeamFighterContext {
  part: LiveTeamParticipant
  char: CharacterWithStats
  weaponLeft: ItemWithTemplate | null
  weaponRight: ItemWithTemplate | null
  armor: ItemWithTemplate[]
  initiative: number
  turn: ZonalTurnInput
}

/** Минимум состояния, который нужен командному проходу. */
export interface LiveTeamParticipant {
  participantId: string
  characterId?: string
  hpCurrent: number
  hpMax: number
  side: number
  isAlive: boolean
  isSurrendered: boolean
  hasActedThisRound: boolean
  pendingAction?: string
  pendingTurn?: ZonalTurnInput
  weaponInstanceId?: string
  leftWeaponInstanceId?: string
  rightWeaponInstanceId?: string
  pocketItemIds?: string[]
  damageDealt: number
  damageReceived: number
  /** HP, восстановленные аптечками за бой: входят в зачёт урона (Ревизия 2). */
  healedTotal: number
  hitsTaken: number
  hitsLanded: number
  skippedTurns: number
  position: GridPosition
}

export interface LiveTeamState {
  battleId: string
  type: string
  roundNumber: number
  status: 'active' | 'finishing'
  participants: LiveTeamParticipant[]
  roundDeadline?: number
  distance?: number
  grid?: { width: number; height: number }
  /** Полоса боя один на один и преграды: бочки, забор осады. */
  arena?: Arena | null
  obstacles?: GridPosition[]
}

export function aliveOfSide(state: LiveTeamState, side: number): LiveTeamParticipant[] {
  return state.participants.filter(p => p.side === side && p.isAlive && !p.isSurrendered)
}

/**
 * Бой закончен, когда у одной из сторон не осталось никого на поле. Вызванные
 * помощник и собака тоже держат сторону (Дима 10.11: «бой не заканчивался, пока
 * всех не перебьют»): хозяина выбили — его фигуры дерутся дальше сами.
 */
export function teamOutcome(state: LiveTeamState): { over: boolean; winnerSide: number | null } {
  const sides = [...new Set(state.participants.map(p => p.side))]
  const standing = sides.filter(side => aliveOfSide(state, side).length > 0
    || companionCells((state.participants as unknown as CompanionOwner[]).filter(p => p.side === side)).length > 0)
  if (standing.length <= 1) return { over: true, winnerSide: standing[0] ?? null }
  if (state.roundNumber >= teamRoundLimit()) return { over: true, winnerSide: null }
  return { over: false, winnerSide: null }
}

export function teamPositioned(state: LiveTeamState): PositionedParticipant[] {
  return [
    // Без преград через забор осады стреляли, а фигуры вставали прямо на него.
    ...arenaBlockers(state.arena ?? undefined, state.obstacles),
    ...state.participants.map(p => ({
      participantId: p.participantId,
      side: p.side,
      isAlive: p.isAlive,
      position: p.position,
    })),
    // Вызванные помощник и собака занимают клетки (companions.ts).
    ...companionCells(state.participants as unknown as CompanionOwner[]),
  ]
}

/**
 * Перемещения всей команды разом. Дуэльный вариант принимал ровно двух
 * бойцов, здесь запросы собираются со всех, кто заказал шаг.
 */
export function applyTeamMoves(
  state: LiveTeamState,
  requests: Array<{ participantId: string; destination: GridPosition }>,
): Set<string> {
  if (requests.length === 0) return new Set()
  try {
    const resolved = resolveSimultaneousMoves(teamPositioned(state), requests)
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
  return new Set(requests.map(r => r.participantId))
}

/**
 * Цель бойца: явно выбранная, иначе ближайший живой враг.
 *
 * В дуэли цель одна и выбирать нечего, в команде — нет: без запасного
 * правила боец с невалидной целью просто пропускал бы раунд.
 */
export function pickTeamTarget(
  actor: LiveTeamParticipant,
  state: LiveTeamState,
  requestedId?: string,
): LiveTeamParticipant | null {
  const enemies = state.participants.filter(p => p.side !== actor.side && p.isAlive && !p.isSurrendered)
  if (enemies.length === 0) return null
  if (requestedId) {
    const requested = enemies.find(p => p.participantId === requestedId)
    if (requested) return requested
  }
  return enemies.reduce((closest, candidate) => {
    // Поле шестиугольное: «ближайший» — по шагам, а не по разнице столбцов и рядов.
    return gridDistance(actor.position, candidate.position) < gridDistance(actor.position, closest.position) ? candidate : closest
  })
}

/** Порядок ударов в раунде — по инициативе, как в дуэли. */
export function orderByInitiative(contexts: TeamFighterContext[]): TeamFighterContext[] {
  return [...contexts].sort((a, b) => b.initiative - a.initiative)
}

export function turnOfParticipant(part: LiveTeamParticipant, utilityUsed: boolean): ZonalTurnInput {
  if (utilityUsed) return normalizeTurn({ stance: 'defense4', attackZones: [], blockZones: [] })
  return part.pendingTurn ?? normalizeTurn({ stance: 'defense4', attackZones: [], blockZones: [] })
}

export function initiativeOf(char: CharacterWithStats, skillLevel: number, weight: number): number {
  return calcInitiative(char.stats!.rea, char.stats!.agi, skillLevel, weight)
}

export function canReach(
  actor: PositionedParticipant,
  target: PositionedParticipant,
  board: PositionedParticipant[],
  range: number,
): boolean {
  return canAttackTarget(actor, target, board, range)
}

/**
 * Начисление за командный бой. Опыт считается той же формулой, что и в
 * дуэли, но точкой отсчёта берётся средний уровень вражеской стороны:
 * иначе награда прыгала бы от того, кого именно поставили первым.
 */
/** Надетое бойца для рейтинга: оружие в обеих руках и броня, без повторов. */
function wornBy(ctx: TeamFighterContext): ItemWithTemplate[] {
  const all = [ctx.weaponLeft, ctx.weaponRight, ...ctx.armor].filter((item): item is ItemWithTemplate => !!item)
  return [...new Map(all.map(item => [item.id, item])).values()]
}

export async function finishTeamBattle(
  battleId: string,
  state: LiveTeamState,
  winnerSide: number | null,
  contexts: Map<string, TeamFighterContext>,
) {
  const sides = [...new Set(state.participants.map(p => p.side))]
  const averageLevel = (side: number) => {
    const members = state.participants.filter(p => p.side === side)
    if (members.length === 0) return 1
    const total = members.reduce((sum, p) => {
      const ctx = contexts.get(p.participantId)
      return sum + (ctx?.char.battleLevel ?? 1)
    }, 0)
    return Math.max(1, Math.round(total / members.length))
  }
  const enemySideOf = (side: number) => sides.find(s => s !== side) ?? side
  const averageHp = (side: number) => {
    const members = state.participants.filter(p => p.side === side)
    if (members.length === 0) return 1
    return Math.max(1, Math.round(members.reduce((sum, p) => sum + p.hpMax, 0) / members.length))
  }

  const payouts = state.participants.map(part => {
    const ctx = contexts.get(part.participantId)
    const enemySide = enemySideOf(part.side)
    const enemyLevel = averageLevel(enemySide)
    const levelDiff = Math.abs((ctx?.char.battleLevel ?? 1) - enemyLevel)
    const result = winnerSide === null ? 'DRAW' : winnerSide === part.side ? 'PVP_WIN' : 'PVP_LOSS'
    // Мощность стороны противника — средняя рейтинговая («Ревизия 2»):
    // по игрокам из их статов и надетого (с 28.10), по тем, кого не успели
    // загрузить, — типовая.
    const enemies = state.participants.filter(p => p.side === enemySide)
    const enemyPower = enemies.length === 0 ? typicalTargetPower(enemyLevel)
      : enemies.reduce((sum, p) => {
          const ectx = contexts.get(p.participantId)
          return sum + (ectx
            ? calcRatingPower({
                battleLevel: ectx.char.battleLevel, economicLevel: ectx.char.economicLevel,
                productionLevel: ectx.char.productionLevel, weaponSkillLevel: 1,
                baseRating: calcCharacterRating(ectx.char.stats!, wornBy(ectx)),
              })
            : typicalTargetPower(averageLevel(enemySide)))
        }, 0) / enemies.length
    const enemyHealed = enemies.length === 0 ? 0
      : Math.round(enemies.reduce((sum, p) => sum + (p.healedTotal ?? 0), 0) / enemies.length)
    const exp = calcBattleExp({
      // Опыт идёт хозяину и за урон его помощника и собаки (Дима 4.11, обращения 13, 17).
      damageDealt: part.damageDealt + companionDamage(part as unknown as CompanionOwner),
      targetPower: enemyPower,
      targetMaxHp: averageHp(enemySide),
      targetHealed: enemyHealed,
      playerLevel: ctx?.char.battleLevel ?? 1,
      targetLevel: enemyLevel,
      result: result as 'PVP_WIN' | 'PVP_LOSS' | 'DRAW',
    })
    return {
      part, ctx, exp, levelDiff,
      enemyHp: averageHp(enemySide),
      won: winnerSide !== null && winnerSide === part.side,
    }
  })

  // Бонус района к боевому опыту. Считается до транзакции: у каждого бойца
  // свой клан, и бонус у сторон разный. Раньше бонус применялся только в бою
  // с ботом — то есть не работал в войне за район, ради которой и заведён.
  const expBonus = new Map<string, number>()
  for (const payout of payouts) {
    if (!payout.ctx) continue
    const bonuses = await TerritoriesService.bonusesForCharacter(payout.ctx.char.id)
    expBonus.set(payout.ctx.char.id, (bonuses.BATTLE_EXP ?? 0) + await CityService.expBonus(payout.ctx.char.id))
  }

  return withTransaction(async tx => {
    // Травмы v8 — только бои со Стрелок: осада дома, налёт на жильё и
    // война за район тоже групповые, но у них свои последствия.
    const fairFight = winnerSide !== null
      && !(await tx.houseSiege.count({ where: { battleId } }))
      && !(await tx.homeRaid.count({ where: { battleId } }))
      && !(await tx.territoryClaim.count({ where: { battleId } }))
    const progress: Record<string, { expGain: number; newLevel: number; hp: number }> = {}
    for (const payout of payouts) {
      if (!payout.ctx) continue
      payout.exp = Math.round(payout.exp * (1 + (expBonus.get(payout.ctx.char.id) ?? 0)) * injuryEffects(payout.ctx.char).exp)
      if (fairFight) {
        await recordFairInjury(tx, payout.ctx.char.id, { won: payout.won })
      }
      // Опыт оружия — тем же кодом, что в дуэли: командный бой не начислял
      // его вовсе, и бой за район не качал навык ни одному участнику.
      const weaponEntries = weaponExpByType(
        payout.part,
        payout.ctx.weaponLeft?.template.weaponType ?? null,
        payout.enemyHp,
        payout.won,
        payout.levelDiff,
      )
      for (const entry of weaponEntries) {
        await saveWeaponSkillExp(tx as typeof prisma, payout.ctx.char.id, entry.weaponType, entry.exp)
      }
      const applied = await applyBattleProgression(tx, payout.ctx.char, {
        expGain: payout.exp,
        hpCurrentAfterBattle: payout.part.hpCurrent,
        won: payout.won,
      })
      progress[payout.ctx.char.id] = {
        expGain: payout.exp,
        newLevel: applied.newLevel,
        hp: Math.max(1, payout.part.hpCurrent),
      }
      await tx.battleParticipant.updateMany({
        where: { battleId, characterId: payout.ctx.char.id },
        data: {
          hpCurrent: payout.part.hpCurrent,
          isAlive: payout.part.isAlive,
          isSurrendered: payout.part.isSurrendered,
          damageDealt: payout.part.damageDealt,
          damageReceived: payout.part.damageReceived,
          hitsLanded: payout.part.hitsLanded,
          hitsTaken: payout.part.hitsTaken,
          expGained: payout.exp,
          moneyGained: 0,
        },
      })
    }

    // Победителем в БД пишем одного бойца выигравшей стороны: колонка
    // рассчитана на дуэль, а сторона целиком в неё не помещается.
    const winnerPart = winnerSide === null
      ? null
      : state.participants.find(p => p.side === winnerSide && p.characterId)
    await tx.battle.update({
      where: { id: battleId },
      data: {
        status: 'FINISHED',
        winnerId: winnerPart?.characterId ?? null,
        winnerParticipantId: winnerPart?.participantId ?? null,
        finishedAt: new Date(),
        roundCount: state.roundNumber,
      },
    })

    audit('battle.finished', {
      battleId,
      type: 'CLAN',
      winnerSide,
      participants: payouts.map(p => ({ id: p.ctx?.char.id, exp: p.exp, won: p.won })),
    })

    return {
      battleOver: true,
      winnerSide,
      rounds: state.roundNumber,
      rewards: progress,
    }
  })
}

/** Записи ходов раунда для журнала боя. */
export function teamMoveRecords(
  battleId: string,
  roundNumber: number,
  moved: Set<string>,
  before: Map<string, GridPosition>,
  state: LiveTeamState,
) {
  return state.participants
    .filter(p => moved.has(p.participantId) && p.characterId)
    .map(p => ({
      battleId,
      roundNumber,
      actorCharId: p.characterId!,
      action: 'MOVE' as BattleAction,
      fromX: before.get(p.participantId)?.x ?? p.position.x,
      fromY: before.get(p.participantId)?.y ?? p.position.y,
      toX: p.position.x,
      toY: p.position.y,
    }))
}

export type { BodyZone }
export { CharactersRepository, ItemsRepository, WeaponSkillsRepository, prisma }
