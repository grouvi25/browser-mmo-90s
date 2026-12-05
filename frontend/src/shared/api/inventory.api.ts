import { api } from './client'
import type { ItemBonuses, ItemInstance, ItemStatKey } from '../types/api.types'

export interface MoneyMove { id: string; amount: number; balanceAfter: number; label: string; at: string }

export const inventoryApi = {
  /** Кошелёк (№133): новые сверху; after — id последней показанной строки. */
  moneyLog: (after?: string) =>
    api.get<{ items: MoneyMove[]; hasMore: boolean }>(`/api/inventory/money-log${after ? `?after=${encodeURIComponent(after)}` : ''}`),
  outfits: () => api.get<{ slots: number; items: { slot: number; name: string; count: number }[] }>('/api/inventory/outfits'),
  saveOutfit: (slot: number, name?: string) => api.post<{ slot: number; name: string; count: number }>(`/api/inventory/outfits/${slot}/save`, { name }),
  wearOutfit: (slot: number) => api.post<{ equipped: number; skipped: string[] }>(`/api/inventory/outfits/${slot}/wear`, {}),

  getItems: () =>
    api.get<ItemInstance[]>('/api/inventory'),

  equip: (itemInstanceId: string, hand?: 'LEFT_HAND' | 'RIGHT_HAND') =>
    api.post<{ message: string; itemId: string }>('/api/inventory/equip', { itemInstanceId, hand }),

  unequip: (itemInstanceId: string) =>
    api.post<{ message: string; itemId: string }>('/api/inventory/unequip', { itemInstanceId }),

  // Использовать расходник вне боя
  useItem: (itemInstanceId: string) =>
    api.post<{ hpRestored: number; newHp: number; itemName: string; alcoholLeft: number | null; effectText?: string | null }>('/api/inventory/use-item', { itemInstanceId }),

  /** Столбики именной вещи: весь расклад одним сохранением (правка 31.10). */
  configure: (itemInstanceId: string, own: Partial<Record<ItemStatKey, number>>, bonuses: ItemBonuses) =>
    api.post<{ itemId: string; freePoints: number; budget: number }>('/api/inventory/configure', { itemInstanceId, own, bonuses }),

  /** Обручальное кольцо (30.11): один раз выгравировать имя второй половины. */
  armorZone: (id: string, zone: string | null) => api.put<{ itemId: string; armorZone: string | null }>(`/api/inventory/items/${id}/armor-zone`, { zone }),
  engrave: (id: string, nickname: string) => api.post<{ itemId: string; engravedFor: string }>(`/api/inventory/items/${id}/engrave`, { nickname }),

  levelUp: (id: string) =>
    api.post<{ namedLevel: number; freePoints: number; dollars: number }>(`/api/inventory/items/${id}/level-up`, {}, { headers: { 'Idempotency-Key': crypto.randomUUID() } }),

  setIcon: (id: string, dataUrl: string) => api.put<{ iconVersion: number }>(`/api/inventory/items/${id}/icon`, { dataUrl }),
  iconUrl: (id: string, version: number) => `${(import.meta as ImportMeta & { env: Record<string, string> }).env.VITE_API_BASE_URL || ''}/api/inventory/items/${id}/icon?v=${version}`,
}
