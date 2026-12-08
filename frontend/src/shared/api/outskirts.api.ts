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
}
export type OutskirtsFound = { nodeId: string; code: string; name: string; amount: number; left: number }

/** Пригород (Дима 08.12): ходьба — через сокет, подобрать и подраться — здесь. */
export const outskirtsApi = {
  state: () => api.get<OutskirtsState>('/api/outskirts'),
  collect: (nodeId: string) => api.post<OutskirtsFound>('/api/outskirts/collect', { nodeId }),
  fight: (mobId: string) => api.post<{ battleId: string; bot: { code: string; name: string; level: number } }>('/api/outskirts/fight', { mobId }),
  attack: (characterId: string) => api.post<{ battleId: string; target: string }>('/api/outskirts/attack', { characterId }),
}
