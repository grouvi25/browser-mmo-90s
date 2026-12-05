// Свалка (Caesar №215): порыться в куче — сырьё или изредка сломанная вещь.
import { api } from './client'

export interface DumpLoot { code: string; name: string; min: number; max: number; chance: number }
export interface DumpHeap { key: string; name: string; loot: DumpLoot[] }
export interface DumpFind {
  kind: 'RESOURCE' | 'ITEM'
  code: string
  name: string
  amount: number
  itemId?: string
  durability?: number
  durabilityMax?: number
}
export interface DumpStatus {
  perDay: number
  left: number
  readyAt: string | null
  cooldownSec: number
  brokenChance: number
  scavenger: { level: number; exp: number } | null
  bonusScavenger: number
  /** Серия дней со всей нормой (Дима 05.12). */
  streak: {
    days: number
    todayFull: boolean
    steps: Array<{ days: number; rub: number }>
    next: { day: number; rub: number; left: number } | null
  }
  heaps: DumpHeap[]
  recent: Array<{ heap: string; kind: 'RESOURCE' | 'ITEM'; code: string; name: string; amount: number; at: string }>
}
export interface DumpDigResult {
  heap: string
  found: DumpFind
  profession: { level: number; exp: number; levelUp: boolean } | null
  /** Норма дня добита этой раскопкой: день в серии и премия, ₽. */
  streak: { days: number; reward: number } | null
  left: number
  readyAt: string
}

export const dumpApi = {
  status: () => api.get<DumpStatus>('/api/dump'),
  dig: (heap: string) => api.post<DumpDigResult>('/api/dump/dig', { heap }, { headers: { 'Idempotency-Key': crypto.randomUUID() } }),
}
