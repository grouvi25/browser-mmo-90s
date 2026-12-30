import { GRID_COLS, GRID_ROWS, hexDistance, isNeighbour } from '../../shared/lib/hex'
import type { LiveParticipant, LiveBattleState } from '../../shared/types/api.types'
import type { BattleParticipantProfile, AttackHand, BodyZone, GridPosition, Stance } from '../../shared/api/battles.api'

// caption — подпись на ячейке зоны. Отдельно от label: «Правая рука» не влезает
// в колонку и переносится на вторую строку, сдвигая ячейки руки вниз.
// Сокращения взяты из макета от 22.08.
export const BATTLE_ZONES: readonly { key: BodyZone; label: string; short: string; caption: string }[] = [
  { key: 'HEAD', label: 'Голова', short: 'голова', caption: 'Голова' },
  { key: 'CHEST', label: 'Корпус', short: 'корпус', caption: 'Корпус' },
  { key: 'LEFT_ARM', label: 'Левая рука', short: 'левая рука', caption: 'Л.рука' },
  { key: 'RIGHT_ARM', label: 'Правая рука', short: 'правая рука', caption: 'П.рука' },
  // Ноги — одна зона (правка заказчика 22.10): руки делятся, потому что
  // из них выбивают оружие, а ногам это незачем.
  { key: 'LEGS', label: 'Ноги', short: 'ноги', caption: 'Ноги' },
]

export const BATTLE_STANCES: readonly {
  key: Stance
  label: string
  attacks: number
  blocks: number
  hint: string
}[] = [
  { key: 'attack2', label: '2 удара', attacks: 2, blocks: 0, hint: 'Максимальная атака, без блоков' },
  { key: 'mixed', label: '1 удар + 2 блока', attacks: 1, blocks: 2, hint: 'Сбалансированный ход' },
  { key: 'defense4', label: '4 блока', attacks: 0, blocks: 4, hint: 'Полная защита, без атаки' },
]

export const ZONE_LABEL = Object.fromEntries(BATTLE_ZONES.map(zone => [zone.key, zone.short])) as Record<BodyZone, string>

export function getActionBudget(stance: Stance) {
  return BATTLE_STANCES.find(item => item.key === stance) ?? BATTLE_STANCES[0]
}

export function toggleZone(selected: BodyZone[], zone: BodyZone, limit: number): BodyZone[] {
  if (selected.includes(zone)) return selected.filter(item => item !== zone)
  if (selected.length >= limit) return selected
  return [...selected, zone]
}

export function appendAttackZone(selected: BodyZone[], zone: BodyZone, limit: number): BodyZone[] {
  if (selected.length >= limit) return selected
  return [...selected, zone]
}

export function removeAttackZone(selected: BodyZone[], index: number): BodyZone[] {
  return selected.filter((_, itemIndex) => itemIndex !== index)
}


export interface AutomaticTurnPlan {
  stance: Stance
  attackZones: BodyZone[]
  attackHands: AttackHand[]
  blockZones: BodyZone[]
}

const HAND_ORDER: readonly AttackHand[] = ['LEFT_HAND', 'RIGHT_HAND']

function deriveAutomaticPlan(attackHands: AttackHand[], attackZones: BodyZone[], blockZones: BodyZone[]): AutomaticTurnPlan {
  if (attackHands.length >= 2) return { stance: 'attack2', attackHands: attackHands.slice(0, 2), attackZones: attackZones.slice(0, 2), blockZones: [] }
  if (attackHands.length === 1) return { stance: 'mixed', attackHands, attackZones, blockZones: blockZones.slice(0, 2) }
  return { stance: 'defense4', attackHands: [], attackZones: [], blockZones: blockZones.slice(0, 4) }
}

/** The player selects intent on the two silhouettes. The stance is derived and
 * never chosen separately. Conflicting clicks are ignored instead of erasing a
 * choice the player already made. */
export function selectAutomaticAttack(plan: AutomaticTurnPlan, hand: AttackHand, zone: BodyZone): AutomaticTurnPlan {
  const choices = new Map<AttackHand, BodyZone>(plan.attackHands.map((value, index) => [value, plan.attackZones[index]]))
  if (choices.get(hand) === zone) choices.delete(hand)
  else if (choices.has(hand)) choices.set(hand, zone)
  else {
    if (plan.blockZones.length >= 3 || plan.attackHands.length >= 2) return plan
    if (plan.blockZones.length > 0 && plan.attackHands.length >= 1) return plan
    choices.set(hand, zone)
  }
  const ordered = HAND_ORDER.flatMap(value => choices.has(value) ? [{ hand: value, zone: choices.get(value)! }] : [])
  return deriveAutomaticPlan(ordered.map(item => item.hand), ordered.map(item => item.zone), plan.blockZones)
}

/** Сколько блоков принимает одна зона — зеркало MAX_BLOCKS_PER_ZONE сервера. */
export const MAX_BLOCKS_PER_ZONE = 2

export function blocksOnZone(plan: AutomaticTurnPlan, zone: BodyZone): number {
  return plan.blockZones.filter(value => value === zone).length
}

/**
 * Блок ставится в одну из двух ячеек зоны — как удар ставится в одну из
 * двух рук. Повторный клик по занятой ячейке снимает блок. Второй блок
 * на зоне держит удачный удар, который одиночный пропускает.
 */
export function toggleAutomaticBlockSlot(
  plan: AutomaticTurnPlan, zone: BodyZone, slot: number,
): AutomaticTurnPlan {
  if (plan.attackHands.length >= 2) return plan
  const limit = plan.attackHands.length === 1 ? 2 : 4
  const count = blocksOnZone(plan, zone)

  let blockZones: BodyZone[]
  if (count > slot) {
    const last = plan.blockZones.lastIndexOf(zone)
    blockZones = plan.blockZones.filter((_, index) => index !== last)
  } else {
    if (plan.blockZones.length >= limit || count >= MAX_BLOCKS_PER_ZONE) return plan
    blockZones = [...plan.blockZones, zone]
  }
  return deriveAutomaticPlan(plan.attackHands, plan.attackZones, blockZones)
}

export function removeAutomaticAttack(plan: AutomaticTurnPlan, index: number): AutomaticTurnPlan {
  return deriveAutomaticPlan(
    plan.attackHands.filter((_, itemIndex) => itemIndex !== index),
    removeAttackZone(plan.attackZones, index),
    plan.blockZones,
  )
}

export function getTurnPlanText(input: {
  stance: Stance
  attackZones: BodyZone[]
  blockZones: BodyZone[]
  selectedMove?: GridPosition | null
}): string {
  if (input.selectedMove) return `Движение: клетка ${input.selectedMove.x}:${input.selectedMove.y}`
  const budget = getActionBudget(input.stance)
  const attacks = input.attackZones.map(zone => ZONE_LABEL[zone]).join(', ')
  const blocks = input.blockZones.map(zone => ZONE_LABEL[zone]).join(', ')
  if (input.attackZones.length === 0 && input.blockZones.length === 0) return 'План не заполнен'
  if (budget.attacks > 0 && budget.blocks > 0) {
    return `${budget.attacks} удар: ${attacks || 'не выбрано'} · ${budget.blocks} блока: ${blocks || 'не выбрано'}`
  }
  if (budget.attacks > 0) return `${budget.attacks} удара: ${attacks || 'не выбрано'}`
  return `${budget.blocks} блока: ${blocks || 'не выбрано'}`
}

export type TurnPlanValidation = {
  valid: boolean
  reason: string
}

export function validateTurnPlan(input: {
  stance: Stance
  attackZones: BodyZone[]
  attackHands?: AttackHand[]
  blockZones: BodyZone[]
  targetParticipantId?: string | null
  targetInRange: boolean
  selectedMove?: GridPosition | null
}): TurnPlanValidation {
  if (input.selectedMove) return { valid: true, reason: '' }
  const budget = getActionBudget(input.stance)
  if (budget.attacks > 0 && !input.targetParticipantId) return { valid: false, reason: 'Выберите цель' }
  if (budget.attacks > 0 && !input.targetInRange) return { valid: false, reason: 'Цель вне досягаемости' }
  if (input.attackZones.length < budget.attacks) {
    const left = budget.attacks - input.attackZones.length
    return { valid: false, reason: `Выберите ещё ${left} ${left === 1 ? 'зону удара' : 'зоны удара'}` }
  }
  const hands = input.attackHands ?? []
  if (budget.attacks > 0 && hands.length < budget.attacks) return { valid: false, reason: 'Выберите руку для каждого удара' }
  if (input.stance === 'attack2' && new Set(hands).size !== 2) return { valid: false, reason: 'Для двух ударов нужны обе руки' }
  if (input.blockZones.length < budget.blocks) {
    const left = budget.blocks - input.blockZones.length
    return { valid: false, reason: `Выберите ещё ${left} ${left === 1 ? 'зону блока' : 'зоны блока'}` }
  }
  return { valid: true, reason: '' }
}


/** Готовый ход новичка: бей или подойди. null — подсказать нечего. */
export type NoviceTurn = { kind: 'strike'; plan: AutomaticTurnPlan } | { kind: 'move'; to: GridPosition }

/**
 * Первые бои с ботом (задача 235): ход уже собран, новичку остаётся нажать кнопку.
 * Достаёт — удар в голову и два блока (голова, корпус); далеко — шаг к цели.
 */
export function noviceTurn(input: {
  player: Pick<LiveParticipant, 'position' | 'isAlive' | 'hasActedThisRound'>
  enemy: Pick<LiveParticipant, 'position'>
  participants: Pick<LiveParticipant, 'isAlive' | 'position'>[]
  /** Дальность каждой руки; armed — в руке оружие, а не кулак. */
  hands: { hand: AttackHand; range: number; armed: boolean }[]
}): NoviceTurn | null {
  const distance = hexDistance(input.player.position, input.enemy.position)
  const reach = input.hands.filter(item => item.range >= distance)
  const hand = reach.find(item => item.armed) ?? reach[0]
  if (hand) return { kind: 'strike', plan: { stance: 'mixed', attackHands: [hand.hand], attackZones: ['HEAD'], blockZones: ['HEAD', 'CHEST'] } }
  const { x, y } = input.player.position
  const cells = [-1, 0, 1].flatMap(dy => [-1, 0, 1].map(dx => ({ x: x + dx, y: y + dy })))
    .filter(cell => cell.x >= 0 && cell.x < GRID_COLS && cell.y >= 0 && cell.y < GRID_ROWS)
    .filter(cell => canSelectBattleMove(input.player, cell, input.participants))
    .map(cell => ({ cell, left: hexDistance(cell, input.enemy.position) }))
    .filter(item => item.left < distance)
    .sort((a, b) => a.left - b.left)
  return cells[0] ? { kind: 'move', to: cells[0].cell } : null
}

/** Одна строка под полем: чем кончился прошлый удар и что нажать сейчас. */
export function noviceHint(input: {
  strike: { hit: boolean; dodge: boolean; block: boolean; finalDamage: number } | null
  moving: boolean
  ready: boolean
  attacking: boolean
  reason: string
}): string {
  const { strike } = input
  const past = !strike ? '' : strike.block ? 'Удар попал в блок. ' : strike.dodge || !strike.hit ? 'Противник увернулся. '
    : strike.finalDamage > 0 ? `Попадание: −${strike.finalDamage} HP. ` : 'Удар не пробил броню. '
  if (input.moving) return past + 'Противник далеко: нажми «Подойти».'
  if (!input.ready) return `${past}${input.reason}.`
  if (!input.attacking) return past + 'Защита выбрана: нажми «Закрыться».'
  if (!strike) return 'Удар и блоки уже выбраны: нажми «Ударить». Бот подождёт.'
  return past + (strike.block ? 'Выбери другую зону удара или бей ещё раз.' : 'Бей дальше: нажми «Ударить».')
}

export interface BattleActionSnapshot {
  receivedAt: number
  targetId?: string
  roundNumber?: number
  waiting?: boolean
  battleOver?: boolean
  playerHp?: number
  botHp?: number
  distance?: number
  playerRange?: number
}

/** Action feedback lasts only until the next authoritative battle snapshot.
 * Distances are target-specific: the legacy live.distance describes only one pair. */
export function battleDisplayState(input: {
  live?: Pick<LiveBattleState, 'roundNumber' | 'distance'> | null
  player?: Pick<LiveParticipant, 'position' | 'hpCurrent'>
  enemy?: Pick<LiveParticipant, 'participantId' | 'position' | 'hpCurrent'>
  profile?: Pick<BattleParticipantProfile, 'primaryRange' | 'secondaryRange'>
  dataUpdatedAt: number
  action?: BattleActionSnapshot | null
}) {
  const action = input.action && input.action.receivedAt >= input.dataUpdatedAt ? input.action : null
  const sameTarget = action?.targetId === input.enemy?.participantId
  return {
    round: action?.roundNumber != null
      ? action.roundNumber + (action.waiting || action.battleOver ? 0 : 1)
      : input.live?.roundNumber ?? 1,
    distance: (sameTarget ? action?.distance : undefined)
      ?? (input.player && input.enemy ? hexDistance(input.player.position, input.enemy.position) : input.live?.distance)
      ?? 0,
    range: action?.playerRange ?? (input.profile ? Math.max(input.profile.primaryRange, input.profile.secondaryRange) : null),
    playerHp: action?.playerHp ?? input.player?.hpCurrent,
    enemyHp: (sameTarget ? action?.botHp : undefined) ?? input.enemy?.hpCurrent,
  }
}

export function canSelectBattleMove(
  player: Pick<LiveParticipant, 'position' | 'isAlive' | 'hasActedThisRound'> | undefined,
  destination: GridPosition,
  participants: Pick<LiveParticipant, 'isAlive' | 'position'>[],
): boolean {
  return !!player && player.isAlive && !player.hasActedThisRound
    && isNeighbour(player.position, destination)
    && !participants.some(part => part.isAlive && part.position.x === destination.x && part.position.y === destination.y)
}

export type BattleOutcome = 'win' | 'lose' | 'draw'

/** Итог для экрана после боя. №299: ничья показывалась как «ПОРАЖЕНИЕ». */
export function battleOutcome(
  result: { result?: string; winnerId?: string | null; winnerSide?: number | null },
  me: { characterId?: string; side?: number; isBotBattle: boolean },
): BattleOutcome {
  if (result.result === 'PVE_WIN' || result.result === 'PVP_WIN'
    || (!!result.winnerId && result.winnerId === me.characterId)
    || (result.winnerSide != null && result.winnerSide === me.side)) return 'win'
  if (result.result === 'DRAW') return 'draw'
  // С ботом ничьей нет: предел раундов — поражение. В дуэли и группе ничья — это бой без победителя.
  return !me.isBotBattle && !result.result && !result.winnerId && result.winnerSide == null ? 'draw' : 'lose'
}

/** Код «бой занят расчётом»: сервер отказал до обработки хода, повтор безопасен. */
const BATTLE_BUSY = 'BATTLE_008'

/** №299: ход, попавший на расчёт раунда, отправляем ещё раз сами, а не теряем. */
export async function submitWithRetry<T>(send: () => Promise<T>, attempts = 4, pauseMs = 400): Promise<T> {
  for (let attempt = 1; ; attempt++) {
    try {
      return await send()
    } catch (err) {
      if ((err as { code?: string }).code !== BATTLE_BUSY || attempt >= attempts) throw err
      await new Promise(resolve => setTimeout(resolve, pauseMs))
    }
  }
}
