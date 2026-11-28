import { request } from './client'
import type { ItemInstance } from '../types/api.types'

export type Currency = 'RUB' | 'USD'
export interface TraderStatus { traderLevel: number; shopNumber: number | null; canSellResourcesForUsd: boolean; prices: { level1PriceRub: number; level2PriceUsd: number } }
export interface ShopOwner { id: string; nickname: string; traderLevel: number; shopNumber: number }

export interface MarketListingView {
  id: string
  type: 'ITEM' | 'RESOURCE'
  status: string
  itemInstanceId: string | null
  resourceTemplateId: string | null
  resourceAmount: number | null
  price: number
  currency?: Currency
  finalPrice?: number
  canBuyPart?: boolean
  listingFee: number
  sellerCharacterId: string
  sellerNickname: string
  sellerUrl: string
  expiresAt: string
  /** detail: вещь целиком, как на Складе (Дима 19.11: в лотах не было видно статов и описания). */
  item: { name: string; code: string; type: string; weaponType: string | null; levelReq: number; quality: string; detail?: ItemInstance } | null
  resource: { name: string; code: string; tier: number } | null
}

export interface MarketFilters {
  mine?: boolean
  type?: 'ITEM' | 'RESOURCE'
  combat?: 'MELEE' | 'RANGED'
  level?: number
  search?: string
  priceMin?: number
  priceMax?: number
  sort?: 'NEWEST' | 'PRICE_ASC' | 'PRICE_DESC'
  page?: number
  limit?: number
}

export interface MarketListingsResponse {
  items: MarketListingView[]
  total: number
  page: number
  limit: number
  totalPages: number
}

export interface MarketQuote {
  amount: number
  available: number
  revision: number
  finalPrice: number
  currency: Currency
}

/** Скупка (Дима 23.11, 27.11): заявка покупателя на ресурс. */
export interface BuyOrderView {
  id: string
  status: 'ACTIVE' | 'FILLED' | 'CANCELLED' | 'EXPIRED'
  unitPrice: number
  amountTotal: number
  amountFilled: number
  remaining: number
  revision: number
  expiresAt: string
  createdAt: string
  resource: { id: string; code: string; name: string; tier: number } | null
  buyerNickname: string | null
  mine: boolean
  /** Сколько зритель может сдать: остаток заявки и свободное на складе. */
  canSell: number
}
export interface BuyOrdersBoard {
  orders: BuyOrderView[]
  mine: BuyOrderView[]
  resources: Array<{ id: string; code: string; name: string; tier: number }>
}

export const marketApi = {
  buyOrders: () => request<BuyOrdersBoard>('/api/market/buy-orders'),
  createBuyOrder: (resourceTemplateId: string, unitPrice: number, amount: number) =>
    request<{ newBalance: number }>('/api/market/buy-orders', { method: 'POST', body: { resourceTemplateId, unitPrice, amount }, headers: { 'Idempotency-Key': crypto.randomUUID() } }),
  fillBuyOrder: (id: string, amount: number, revision: number, key: string) =>
    request<{ amount: number; payout: number; tax: number; remaining: number; what: string }>(`/api/market/buy-orders/${id}/fill`, {
      method: 'POST', body: { amount, revision }, headers: { 'Idempotency-Key': key },
    }),
  cancelBuyOrder: (id: string) => request<{ refunded: number }>(`/api/market/buy-orders/${id}/cancel`, { method: 'POST' }),
  /** Пределы цены крафтового сырья за штуку в рублях (Дима 15.11); null — без пределов. */
  priceBounds: (resourceTemplateId: string) => request<{ bounds: { cost: number; min: number; max: number } | null }>(`/api/market/price-bounds/${resourceTemplateId}`),
  list: (filters: MarketFilters = {}) => {
    const query = new URLSearchParams()
    if (filters.mine) query.set('mine', 'true')
    if (filters.type) query.set('type', filters.type)
    if (filters.combat) query.set('combat', filters.combat)
    if (filters.level !== undefined) query.set('level', String(filters.level))
    if (filters.search) query.set('search', filters.search)
    if (filters.priceMin !== undefined) query.set('priceMin', String(filters.priceMin))
    if (filters.priceMax !== undefined) query.set('priceMax', String(filters.priceMax))
    if (filters.sort) query.set('sort', filters.sort)
    if (filters.page !== undefined) query.set('page', String(filters.page))
    if (filters.limit !== undefined) query.set('limit', String(filters.limit))
    return request<MarketListingsResponse>(`/api/market/listings?${query}`)
  },
  createItem: (itemInstanceId: string, price: number, currency: Currency = 'RUB') => request('/api/market/listings', { method: 'POST', body: { listingType: 'ITEM', itemInstanceId, price, currency }, headers: { 'Idempotency-Key': crypto.randomUUID() } }),
  createResource: (resourceTemplateId: string, amount: number, price: number, currency: Currency = 'RUB') => request('/api/market/listings', { method: 'POST', body: { listingType: 'RESOURCE', resourceTemplateId, amount, price, currency }, headers: { 'Idempotency-Key': crypto.randomUUID() } }),
  trader: () => request<TraderStatus>('/api/market/trader'),
  buyTraderLevel: (level: 1 | 2) => request<{ traderLevel: number; shopNumber: number }>('/api/market/trader', { method: 'POST', body: { level } }),
  shops: () => request<{ items: Array<ShopOwner & { listings: number }> }>('/api/market/shops'),
  shop: (shopNumber: number) => request<{ owner: ShopOwner; listings: MarketListingsResponse }>(`/api/market/shops/${shopNumber}`),
  quote: (id: string, amount: number) => request<MarketQuote>(`/api/market/listings/${id}/quote?amount=${amount}`),
  buy: (id: string, { amount, revision, finalPrice }: MarketQuote, key: string) =>
    request<{ amount: number; remainingAmount: number }>(`/api/market/listings/${id}/buy`, {
      method: 'POST', body: { amount, revision, finalPrice }, headers: { 'Idempotency-Key': key },
    }),
  cancel: (id: string) => request(`/api/market/listings/${id}/cancel`, { method: 'POST' }),
  updatePrice: (id: string, price: number) => request<{ feeCharged: number }>(`/api/market/listings/${id}/price`, { method: 'POST', body: { price } }),
}
