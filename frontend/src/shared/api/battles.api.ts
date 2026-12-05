import { api } from './client'
import type { Battle, LiveBattleState, LiveParticipant, BattleAction } from '../types/api.types'

interface StartPveResponse {
  battleId: string
  state: LiveBattleState
}

// Ноги разведены на левую и правую, как руки: так они нарисованы в
// макете боевого экрана. Правка заказчика 22.10: ноги снова одна зона
// LEGS («руки разные — из них выбивают оружие, а ноги одни»); раздельные
// ноги остались в истории старых боёв.
export type BodyZone =
  | 'HEAD' | 'CHEST' | 'RIGHT_ARM' | 'LEFT_ARM' | 'RIGHT_LEG' | 'LEFT_LEG'
  | 'LEGS'
export type AttackHand = 'LEFT_HAND' | 'RIGHT_HAND'
export type Stance = 'attack2' | 'mixed' | 'defense4'

export interface GridPosition { x: number; y: number }

export interface BattleParticipantProfile {
  participantId: string
  name: string
  level: number
  /** Рейтинг бойца (статы + надетое), null у ботов (обращение №121). */
  rating?: number | null
  avatar: string | null
  gender: 'MALE' | 'FEMALE' | null
  primaryHand: string | null
  secondaryHand: string | null
  primaryWeaponCode: string | null
  secondaryWeaponCode: string | null
  primaryWeaponType: string | null
  secondaryWeaponType: string | null
  primaryRange: number
  secondaryRange: number
  /** Броня по зонам тела (HEAD, CHEST, RIGHT_ARM, LEFT_ARM, LEGS), Дима 17.11. */
  zoneArmor?: Partial<Record<string, number>>
  /** Броня от выносливости: ложится на каждую зону сверх брони вещей (№219). */
  endArmor?: number
  stats: { str: number; agi: number; rea: number; acc: number; end: number; luck: number; agr: number } | null
}

/** Бой глазами зрителя: только публичные поля, без выбранных ходов. */
/** Где идёт бой: осада Дома бригад — на поле «ПБ 3» (Дима 29.11), остальные на общем. */
export type BattleScene = 'HOUSE_SIEGE' | null

export interface BattleWatchView {
  battle: {
    id: string; type: string; status: 'ACTIVE' | 'FINISHED'; roundCount: number; maxRounds: number
    startedAt: string | null; finishedAt: string | null; winnerSide: number | null
    scene?: BattleScene
  }
  isMine: boolean
  live: {
    roundNumber: number; roundDeadline?: number
    arena?: { x0: number; x1: number; y0: number; y1: number } | null
    obstacles?: { x: number; y: number }[]
    participants: LiveParticipant[]
  } | null
  fighters: {
    participantId: string; side: number; hpCurrent: number; hpMax: number
    name: string; level: number; rating?: number | null; primaryHand: string | null; secondaryHand: string | null
    zoneArmor?: Partial<Record<string, number>> | null; endArmor?: number
    damageDealt?: number; damageReceived?: number
  }[]
}

export interface SubmitActionOpts {
  itemInstanceId?: string
  weaponHand?: AttackHand
  stance?: Stance
  attackZones?: BodyZone[]
  attackHands?: AttackHand[]
  blockZones?: BodyZone[]
  moveTo?: GridPosition
  targetParticipantId?: string
  /** Переодевание в бою: одна вещь за раунд (Дима 05.12). */
  swapWeapon?: { hand: AttackHand; itemInstanceId: string }
  swapArmor?: { zone: BodyZone; itemInstanceId: string }
}

interface ActionResponse {
  roundNumber?: number
  playerHp?: number
  botHp?: number
  battleOver?: boolean
  result?: string
  expGain?: number
  weaponExpGain?: number
  moneyReward?: number
  newLevel?: number
  waiting?: boolean
  botStance?: Stance
  botAttackZones?: BodyZone[]
  botBlockZones?: BodyZone[]
  distance?: number
  playerRange?: number
  turns?: Array<{
    actor: "player" | "enemy" | string
    action: string; hit: boolean; dodge: boolean; block: boolean
    crit: boolean; lucky?: boolean; blockPierced?: boolean; zone?: BodyZone
    counterDamage?: number
    sourceHand?: AttackHand
    rawDamage: number; finalDamage: number; logParts: string[]
  }>
}


export interface BattleHistoryItem {
  id: string
  type: string
  result: 'win' | 'lose' | 'draw'
  opponent: string
  opponentLevel: number
  expGain: number
  moneyGain: number
  rounds: number
  finishedAt: string | null
}

export type JournalKind = 'hit' | 'crit' | 'lucky' | 'critlucky' | 'idle' | 'dodge' | 'block' | 'move' | 'item' | 'weapon' | 'surrender'
export interface BattleJournalLine {
  id: string; round: number; at: string; actor: string; target: string | null
  side: number; kind: JournalKind; text: string
}
export interface BattleJournalPage {
  battle: {
    id: string; type: string; status: string; rounds: number; startedAt: string | null; finishedAt: string | null; winner: string | null
    /** Итог законченного боя (№63). */
    fighters?: { name: string; side: number; alive: boolean; surrendered: boolean; exp: number; damage: number }[]
  }
  items: BattleJournalLine[]; page: number; pages: number; total: number
}

export interface BattleHistoryResponse {
  items: BattleHistoryItem[]
  total: number
  page: number
  limit: number
  pages: number
}


/** Заявка на бой: висит в общем списке до startsAt, потом бой открывается сам. */
export type ApplicationKind = 'DUEL' | 'GROUP' | 'CHAOTIC'
export interface ApplicationFighter { id: string | null; nickname: string; level: number }
export interface BattleApplication {
  battleId: string
  kind: ApplicationKind
  teamSize: number
  levelMin: number
  levelMax: number
  startsAt: string
  creator: ApplicationFighter
  isMine: boolean
  isCreator: boolean
  /** У хаотичной заявки одна общая сторона 0: стороны решает жребий на старте. */
  sides: Array<{ side: number; members: ApplicationFighter[] }>
  canJoin: Array<{ side: number; ok: boolean }>
}
export interface RunningBattle {
  battleId: string
  kind: ApplicationKind | 'SIEGE'
  startedAt: string | null
  sides: Array<{ side: number; members: ApplicationFighter[] }>
}
export interface ApplicationsResponse {
  serverTime: string
  applications: BattleApplication[]
  active: RunningBattle[]
}

export interface PveBot { code: string; name: string; battleLevel: number; moneyRewardMin: number; moneyRewardMax: number }

export const battlesApi = {
  bots: () => api.get<{ items: PveBot[] }>('/api/battles/bots'),
  startPve: (botCode = 'training_bandit') =>
    api.post<StartPveResponse>('/api/battles/pve/start', { botCode }),

  listApplications: () =>
    api.get<ApplicationsResponse>('/api/battles/applications'),

  createApplication: (input: { kind: ApplicationKind; delayMinutes: number; teamSize?: number; levelMin?: number; levelMax?: number }) =>
    api.post<{ battleId: string; status: string; startsAt: string }>('/api/battles/applications', input),

  joinApplication: (battleId: string, side?: 1 | 2) =>
    api.post<{ battleId: string; side: number; started?: boolean }>(`/api/battles/applications/${battleId}/join`, side ? { side } : {}),

  leaveApplication: (battleId: string) =>
    api.post<{ battleId: string; cancelled: boolean }>(`/api/battles/applications/${battleId}/leave`, {}),

  current: () =>
    api.get<{ battleId: string | null; application: { battleId: string; startsAt: string } | null }>('/api/battles/me/current'),

  /** Вызвать помощника или собаку на поле: встаёт справа от хозяина. */
  summon: (battleId: string, kind: 'helper' | 'dog') =>
    api.post<{ kind: string; position: { x: number; y: number }; hp: number; hpMax: number }>(`/api/battles/${battleId}/summon`, { kind }),

  setHelperTactic: (battleId: string, tactic: 'ATTACK' | 'STANDARD' | 'DEFENSIVE') =>
    api.post<{ tactic: string }>(`/api/battles/${battleId}/helper-tactic`, { tactic }),

  getJournal: (battleId: string, page = 1) =>
    api.get<BattleJournalPage>(`/api/battles/${battleId}/journal?page=${page}`),

  getBattleHistory: (page = 1, limit = 20) =>
    api.get<BattleHistoryResponse>(`/api/battles/me/history?page=${page}&limit=${limit}`),

  getHistoryOf: (nickname: string, page = 1, limit = 20) =>
    api.get<BattleHistoryResponse & { nickname: string }>(`/api/battles/history/${encodeURIComponent(nickname)}?page=${page}&limit=${limit}`),

  searchPlayers: (q: string) =>
    api.get<{ items: { nickname: string; level: number; battles: number; wins: number; clan: string | null }[] }>(`/api/characters/search?q=${encodeURIComponent(q)}`),

  submitAction: (battleId: string, action: BattleAction, opts?: SubmitActionOpts) =>
    api.post<ActionResponse>(`/api/battles/${battleId}/action`, {
      action,
      itemInstanceId: opts?.itemInstanceId,
      weaponHand: opts?.weaponHand,
      stance: opts?.stance,
      attackZones: opts?.attackZones,
      attackHands: opts?.attackHands,
      blockZones: opts?.blockZones,
      moveTo: opts?.moveTo,
      targetParticipantId: opts?.targetParticipantId,
      // Без этих полей выбранная замена до сервера не доходила вовсе
      // (Дима 05.12: «выбрал шмот на замену, и все. ничего не происходит»).
      swapWeapon: opts?.swapWeapon,
      swapArmor: opts?.swapArmor,
    }),

  getBattle: (battleId: string) =>
    api.get<{ battle: Battle; liveState: LiveBattleState | null; participantProfiles: BattleParticipantProfile[]; scene?: BattleScene }>(`/api/battles/${battleId}`),

  watchBattle: (battleId: string) => api.get<BattleWatchView>(`/api/battles/${battleId}/watch`),
}
