// =============================================================
// Клиент стратегического слоя — Этап 4.
//
// Территории, заявки, налёты на объекты, премиум и помощники.
// Все причины отказа сервер отдаёт словами: в стратегическом слое отказ —
// половина игры, и клиент не должен ничего вычислять сам. Поэтому
// blockedReason приходит с сервера, а не считается здесь.
// =============================================================
import { api } from './client'

const idem = () => ({ headers: { 'Idempotency-Key': crypto.randomUUID() } })

// ── Территории ───────────────────────────────────────────────
export type TerritoryStatus = 'NEUTRAL' | 'CONTROLLED' | 'CONTESTED' | 'UNDER_ATTACK' | 'PROTECTED'

export type ClaimBlockedReason =
  | 'NO_PERMISSION' | 'NO_CLAN' | 'PROTECTED' | 'CONTESTED' | 'LIMIT_REACHED'
  | 'NOT_ENOUGH_AUTHORITY' | 'NOT_ENOUGH_MONEY' | 'CLAN_COOLDOWN' | 'ALLY_OWNED'

export interface TerritoryRow {
  code: string
  name: string
  status: TerritoryStatus
  owner: { clanId: string; name: string; tag: string } | null
  bonus: { code: string; value: number; text: string }
  objectCount: number
  protectedUntil: string | null
  activeClaim: { id: string; attackerTag: string; battleStartsAt: string } | null
  myClan: { canClaim: boolean; blockedReason: ClaimBlockedReason | null }
}

export interface TerritoryCard extends TerritoryRow {
  upkeep?: { tier: number; perDay: number; debt: number; bonusSuspended: boolean }
  objects: { id: string; name: string; type: string; ownerTag: string | null; status: string }[]
  history: { at: string; event: string; clanTag: string }[]
}

export type ClaimStatus = 'PENDING' | 'BATTLE' | 'WON' | 'LOST' | 'CANCELLED' | 'EXPIRED'

export interface ClaimSide {
  clanTag: string
  name: string
  roster: { nickname: string; battleLevel: number }[]
}

/** Ответ на подачу заявки: подтверждение списаний, а не карточка боя. */
export interface ClaimFiled {
  id: string
  status: ClaimStatus
  battleStartsAt: string
  feePaid: number
  authoritySpent: number
}

export interface ClaimView {
  id: string
  territory: { code: string; name: string }
  status: ClaimStatus
  battleStartsAt: string
  battleId: string | null
  walkover: boolean
  /** Смотрящий уже стоит в составе одной из сторон. */
  inRoster?: boolean
  attacker: ClaimSide
  defender: ClaimSide | null
}

export const territoriesApi = {
  list: () => api.get<{ items: TerritoryRow[]; upkeepPerDay?: number }>('/api/territories'),
  card: (code: string) => api.get<TerritoryCard>(`/api/territories/${code}`),
  claim: (code: string, roster: string[]) =>
    api.post<{ claim: ClaimFiled }>(`/api/territories/${code}/claims`, { roster }, idem()),
  defence: (code: string, claimId: string, roster: string[]) =>
    api.post<{ roster: unknown[] }>(`/api/territories/${code}/claims/${claimId}/defence`, { roster }, idem()),
  leave: (code: string) => api.post<{ code: string }>(`/api/territories/${code}/leave`, {}),
  joinClaim: (code: string, claimId: string) =>
    api.post<{ claimId: string; side: number }>(`/api/territories/${code}/claims/${claimId}/join`, {}),
  claimView: (code: string, claimId: string) =>
    api.get<ClaimView>(`/api/territories/${code}/claims/${claimId}`),
  cancelClaim: (code: string, claimId: string) =>
    api.delete<{ status: string; feeRefunded: boolean }>(`/api/territories/${code}/claims/${claimId}`),
  clanTerritories: (clanId: string) =>
    api.get<{ items: TerritoryRow[]; limit: number; upkeepPerDay: number; totalDebt: number }>(
      `/api/clans/${clanId}/territories`),
  clanWars: (clanId: string) =>
    api.get<{ items: { at: string; territoryCode: string; role: 'ATTACK' | 'DEFENCE'; result: string; authorityDelta: number; battleId: string | null }[] }>(
      `/api/clans/${clanId}/wars`),
  authority: (clanId: string) =>
    api.get<{ current: number; log: { at: string; amount: number; reason: string; balanceAfter: number }[] }>(
      `/api/clans/${clanId}/authority`),
}

// ── Налёты на объекты ────────────────────────────────────────
export type AttackBlockedReason =
  | 'NO_CLAN' | 'NO_PERMISSION' | 'COOLDOWN' | 'NOT_AT_WAR'
  | 'OWNER_SOLO' | 'TOO_POOR' | 'NO_AUTHORITY' | 'OWN_OBJECT'

export interface AttackTarget {
  objectId: string
  name: string
  type: string
  districtCode: string | null
  status: string
  /** Полосой, а не суммой: точный баланс чужого объекта — разведка. */
  balanceBand: 'LOW' | 'NORMAL' | 'HIGH'
  cooldownUntil: string | null
  canSabotage: boolean
  canRob: boolean
  blockedReason: AttackBlockedReason | 'TOO_POOR' | null
}

export const objectWarApi = {
  attackable: () =>
    api.get<{ items: AttackTarget[]; blockedReason?: string }>('/api/objects/attackable'),
  sabotage: (id: string) =>
    api.post<{ durabilityLost: number; newDurability: number; status: string; cancelledCycleId: string | null; authoritySpent: number }>(
      `/api/objects/${id}/sabotage`, {}, idem()),
  rob: (id: string) =>
    api.post<{ moneyTaken: number; treasuryAfter: number; authoritySpent: number }>(
      `/api/objects/${id}/rob`, {}, idem()),
  history: (id: string) =>
    api.get<{ items: { at: string; type: string; attackerTag: string; durabilityLost: number; moneyTaken: number }[] }>(
      `/api/objects/${id}/attacks`),
  transferPreview: (id: string) =>
    api.get<{ objectName: string; balanceMovedToTreasury: number; clanObjects: number; clanObjectLimit: number; territories: number; irreversible: true; canTransfer: boolean;
      blockedReason: 'NO_CLAN' | 'NOT_OWNER' | 'DAMAGED' | 'NO_PERMISSION' | 'LIMIT_REACHED' | null }>(
      `/api/objects/${id}/transfer-preview`),
  transferToClan: (id: string) =>
    api.post<{ objectId: string; clanId: string; balanceMoved: number; treasuryAfter: number; limit: number }>(
      `/api/objects/${id}/transfer-to-clan`, {}, idem()),
}

// ── Premium ──────────────────────────────────────────────────
export interface PremiumState {
  isPremium: boolean
  expiresAt: string | null
  benefits: { skillMultiplier: number; helperSlots: number; dailyShiftCap: number; loadoutSlots: number }
  dailyShiftCap: number
}

export interface PremiumProduct {
  code: string
  name: string
  description: string
  kind: 'TIME' | 'COSMETIC' | 'CONVENIENCE'
  priceRub: number
  priceDollars: number
  grantCode: string
}

export const premiumApi = {
  me: () => api.get<PremiumState>('/api/premium/me'),
  shop: () => api.get<{ items: PremiumProduct[]; renewDiscount?: number; subscriptionLimits: { personalBase: number; perHelper: number } }>('/api/premium/shop'),
  purchases: () =>
    api.get<{ items: { at: string; code: string; name: string; kind: string; priceRub: number; priceDollars: number; byAdmin: boolean }[] }>(
      '/api/premium/purchases'),
  buy: (productCode: string) =>
    api.post<{ productCode: string; isPremium: boolean; expiresAt: string | null; dollars: number }>(
      '/api/premium/buy', { productCode }, idem()),
}

// ── Помощники ────────────────────────────────────────────────
export interface Helper {
  id: string
  name: string
  professionName?: string
  kind?: 'WORK' | 'COMBAT'
  status: 'ACTIVE' | 'DORMANT'
  /** Почему спит: нет подписки, не оплачена аренда первого помощника, усыпил админ. */
  sleepReason?: 'subscription' | 'rent' | 'admin' | null
  /** Аренда первого помощника (Дима 15.11): оплачено до этого срока. */
  rent?: { paidUntil: string | null; priceRub: number; days: number } | null
  professionCode: string
  professionLevel: number
  professionExp: number
  professionExpNext?: number | null
  skillCap: number
  activeShift: { id: string; productionObjectId: string; endsAt: string; status: string } | null
  /** Смен за сегодня и суточная норма (обращение №75). */
  shiftsToday?: number
  dailyShiftCap?: number
  /** Когда суточная норма помощника обнулится (№110). */
  shiftsResetAt?: string
  /** Боевой помощник: тактика, уровень, опыт, здоровье в бою. */
  tactic?: 'ATTACK' | 'STANDARD' | 'DEFENSIVE'
  combatLevel?: number
  combatExp?: number
  combatExpToNext?: number
  combatHpMax?: number
}

/** Объект, на который помощника пустят. Список считает сервер. */
export interface HelperObject {
  id: string
  name: string
  requiredProfessionCode: string
  requiredProfessionLevel: number
  ownerType: 'PRIVATE' | 'CLAN' | 'SYSTEM'
  workerSlots: number
  shiftDurationMinutes: number
  salary?: number
  requiredToolName?: string | null
  /** Что добывают или делают на месте (обращение №85). */
  producesName?: string | null
}

export const helpersApi = {
  list: () => api.get<{ items: Helper[]; dailyShiftCap: number; slots: { used: number; total: number }; hirePrice?: { amount: number; currency: 'RUB' | 'USD'; days: number | null }; professions?: { code: string; name: string }[] }>('/api/helpers'),
  objects: () => api.get<{ items: HelperObject[] }>('/api/helpers/objects'),
  hire: (name: string, professionCode: string, kind: 'WORK' | 'COMBAT' = 'WORK') =>
    api.post<Helper>('/api/helpers', { name, kind, ...(kind === 'WORK' ? { professionCode } : {}) }, idem()),
  renew: (id: string) => api.post<{ id: string; rentPaidUntil: string; newBalance: number }>(`/api/helpers/${id}/renew`, {}, idem()),
  /** Одежда боевого помощника: надеть вещь со склада или с себя, снять обратно в сумку. */
  wear: (id: string, itemInstanceId: string, hand?: 'LEFT_HAND' | 'RIGHT_HAND') =>
    api.post<{ itemId: string }>(`/api/helpers/${id}/wear`, { itemInstanceId, hand }),
  takeOff: (id: string, itemInstanceIds: string[]) =>
    api.post<{ taken: number }>(`/api/helpers/${id}/take-off`, { itemInstanceIds }),
  dismiss: (id: string) => api.delete<{ dismissed: string }>(`/api/helpers/${id}`),
  setTactic: (id: string, tactic: 'ATTACK' | 'STANDARD' | 'DEFENSIVE') =>
    api.patch<{ id: string; tactic: string }>(`/api/helpers/${id}/tactic`, { tactic }),
  work: (id: string, objectId: string) =>
    api.post<{ shiftId: string; endsAt: string; baseSalary: number }>(
      `/api/helpers/${id}/work`, { objectId }, idem()),
  claim: (id: string) =>
    api.post<{ shiftId: string; salary: number; newBalance: number; helper: { professionExp: number; professionLevel: number } }>(
      `/api/helpers/${id}/claim`, {}, idem()),
}
