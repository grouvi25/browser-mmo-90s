import { api } from './client'

export type OutskirtsPoint = { x: number; y: number }
export type OutskirtsWalker = { id: string; nick: string; level: number; path: OutskirtsPoint[]; at: number }
export type OutskirtsNode = { id: string; kind: string; x: number; y: number; sprite: number; name: string }
export type OutskirtsMob = { id: string; kind: string; x: number; y: number; name: string; stronger: boolean }
export type OutskirtsState = {
  now: number
  speed: number
  reach: number
  me: string
  players: OutskirtsWalker[]
  nodes: OutskirtsNode[]
  mobs: OutskirtsMob[]
  quota: { perDay: number; left: number }
  /** Ворота: у них кнопка «В город», в safeRadius не нападают. */
  gate: { x: number; y: number; radius: number; safeRadius: number }
  bag: OutskirtsBagItem[]
}
export type OutskirtsBagItem = { code: string; name: string; amount: number }
export type OutskirtsFound = { nodeId: string; code: string; name: string; amount: number; left: number; bag: OutskirtsBagItem[] }

/** Пригород (Дима 08.12): ходьба — через сокет, подобрать и подраться — здесь. */
export const outskirtsApi = {
  state: () => api.get<OutskirtsState>('/api/outskirts'),
  collect: (nodeId: string) => api.post<OutskirtsFound>('/api/outskirts/collect', { nodeId }),
  fight: (mobId: string) => api.post<{ battleId: string; bot: { code: string; name: string; level: number } }>('/api/outskirts/fight', { mobId }),
  /** У ворот: мешок на склад и в город. */
  home: () => api.post<{ stored: OutskirtsBagItem[]; total: number }>('/api/outskirts/home'),
  attack: (characterId: string) => api.post<{ battleId: string; target: string }>('/api/outskirts/attack', { characterId }),
}
