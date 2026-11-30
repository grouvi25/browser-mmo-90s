import { request } from './client'

export interface ResourceStackView {
  id: string
  amount: number
  reservedAmount: number
  availableAmount: number
  template: { id: string; code: string; name: string; tier: number; basePrice: number; weight: number; category: string }
}
export interface ResourcesResponse {
  items: ResourceStackView[]; totalWeight: number
  /** Доля базовой цены при сдаче государству и предел одной продажи. */
  sellRate?: number; sellMax?: number
}
/** Выручка за сдачу сырья — та же формула, что на сервере (calcGovernmentResourcePayout). */
export function governmentPayout(amount: number, basePrice: number, rate: number): number {
  if (!Number.isInteger(amount) || amount <= 0 || basePrice < 0) return 0
  return Math.floor(amount * basePrice * rate)
}

export const resourcesApi = {
  list: () => request<ResourcesResponse>('/api/resources'),
  sell: (resourceCode: string, amount: number) => request<{ payout: number; newBalance: number; amount: number }>('/api/resources/sell', {
    method: 'POST', body: { resourceCode, amount }, headers: { 'Idempotency-Key': crypto.randomUUID() },
  }),
}
