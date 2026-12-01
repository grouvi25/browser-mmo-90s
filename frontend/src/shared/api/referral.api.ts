import { api } from './client'

export type PayoutStatus = 'PENDING' | 'PAID' | 'REJECTED'

export interface ReferralSummary {
  code: string
  sharePercent: number
  minPayout: number
  /** Вывод на карту включён (Дима 02.12: временно скрыт). */
  payoutEnabled?: boolean
  invited: number
  /** Те из пришедших, у кого уже есть персонаж. */
  referrals: { nickname: string; level: number }[]
  earned: number
  /** Реферальный счёт: отсюда на персонажа или на вывод. */
  balance: number
  payouts: { id: string; amount: number; status: PayoutStatus; adminNote: string | null; createdAt: string; processedAt: string | null }[]
}

export interface AdminPayout {
  id: string
  characterId: string
  nickname: string
  amount: number
  details: string
  status: PayoutStatus
  adminNote: string | null
  createdAt: string
  processedAt: string | null
}

export const referralApi = {
  me: () => api.get<ReferralSummary>('/api/referral/me'),
  claim: (amount: number) =>
    api.post<{ amount: number; dollars: number }>('/api/referral/claim', { amount }, { headers: { 'Idempotency-Key': crypto.randomUUID() } }),
  requestPayout: (amount: number, details: string) =>
    api.post<{ id: string; amount: number; status: PayoutStatus }>(
      '/api/referral/payouts', { amount, details }, { headers: { 'Idempotency-Key': crypto.randomUUID() } }),
}
