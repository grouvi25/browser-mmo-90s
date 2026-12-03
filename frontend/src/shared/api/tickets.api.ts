// Билетик дня (Caesar №215): 1 в сутки, с подпиской 2, призы по честным шансам.
import { api } from './client'

export type TicketPrizeKind = 'RUB' | 'USD' | 'SUB_DAYS'
export interface TicketRow { slot: number; kind: TicketPrizeKind; amount: number; at: string }
export interface TicketStatus {
  perDay: number
  perDayPremium: number
  premium: boolean
  left: number
  today: TicketRow[]
  nextAt: string
  odds: Array<{ kind: TicketPrizeKind; amount: number; chance: number }>
}

export const ticketsApi = {
  status: () => api.get<TicketStatus>('/api/tickets'),
  scratch: () => api.post<{ ticket: TicketRow; left: number }>('/api/tickets/scratch', {}, { headers: { 'Idempotency-Key': crypto.randomUUID() } }),
}

/** Приз словами: «500 ₽», «20 $», «3 дня подписки». */
export function prizeText(row: { kind: TicketPrizeKind; amount: number }): string {
  if (row.kind === 'RUB') return `${row.amount.toLocaleString('ru-RU')} ₽`
  if (row.kind === 'USD') return `${row.amount.toLocaleString('ru-RU')} $`
  const n = row.amount % 100
  const word = n % 10 === 1 && n !== 11 ? 'день' : [2, 3, 4].includes(n % 10) && ![12, 13, 14].includes(n) ? 'дня' : 'дней'
  return `${row.amount} ${word} подписки`
}
