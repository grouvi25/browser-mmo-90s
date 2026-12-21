import { api } from './client'

export type OutskirtsPoint = { x: number; y: number }
/** look — персонаж на карте: m1–m3, w1–w3 (сервер выбирает по полу). */
/** away — свернул игру или потерял связь: стоит на месте (Дима 13.12). */
/** battle — дерётся с ботом, бой можно смотреть (Дима 13.12). */
export type OutskirtsWalker = { id: string; nick: string; level: number; look?: string; path: OutskirtsPoint[]; at: number; away?: boolean; battle?: string | null; /** Инструмент за плечом: wood — топор, stone — кирка. */ tool?: string | null }
export type OutskirtsNode = { id: string; kind: string; x: number; y: number; sprite: number; name: string; busyBy?: string | null }
/** x, y — место бота; route/pause/at — прогулка вокруг него (strollAt в outskirts-geo). */
export type OutskirtsMob = { id: string; kind: string; x: number; y: number; name: string; stronger: boolean; route?: OutskirtsPoint[]; pause?: number; at?: number }
export type OutskirtsState = {
  now: number
  speed: number
  reach: number
  me: string
  players: OutskirtsWalker[]
  nodes: OutskirtsNode[]
  mobs: OutskirtsMob[]
  /** null — лимита находок нет */
  quota: { perDay: number; left: number } | null
  /** Ворота: у них кнопка «В город», в safeRadius не нападают. */
  gate: { x: number; y: number; radius: number; safeRadius: number }
  bag: OutskirtsBagItem[]
  /** Сколько секунд добывать одну находку. */
  mineSec: number
  mining: OutskirtsMining | null
  /** Инструмент под каждую находку и сколько добыч им осталось. */
  tools: OutskirtsTool[]
}
export type OutskirtsMining = { nodeId: string; until: number }
export type OutskirtsTool = { kind: string; find: string; code: string; name: string; usesLeft: number }
export type OutskirtsBagItem = { code: string; name: string; amount: number }
export type OutskirtsFound = {
  nodeId: string; code: string; name: string; amount: number; left: number | null; bag: OutskirtsBagItem[]; tool: { name: string; usesLeft: number }
  /** Задача 202: на добытчика напал бот, бой уже идёт. */
  ambush?: { battleId: string; bot: { name: string; level: number } } | null
}
/** Добыча: либо началась / ещё идёт, либо готова. */
export type OutskirtsCollect = { mining: OutskirtsMining; now: number } | OutskirtsFound

/** Пригород (Дима 08.12): ходьба — через сокет, подобрать и подраться — здесь. */
export const outskirtsApi = {
  state: () => api.get<OutskirtsState>('/api/outskirts'),
  collect: (nodeId: string) => api.post<OutskirtsCollect>('/api/outskirts/collect', { nodeId }),
  /** Выйти откуда угодно: мешок пропадает. */
  /** «Прекратить» добычу (№230). */
  stopMining: () => api.post<{ ok: boolean }>('/api/outskirts/stop'),
  abandon: () => api.post<{ lost: OutskirtsBagItem[] }>('/api/outskirts/abandon'),
  fight: (mobId: string) => api.post<{ battleId: string; bot: { code: string; name: string; level: number } }>('/api/outskirts/fight', { mobId }),
  /** У ворот: мешок на склад и в город. */
  home: () => api.post<{ stored: OutskirtsBagItem[]; total: number }>('/api/outskirts/home'),
  attack: (characterId: string) => api.post<{ battleId: string; target: string }>('/api/outskirts/attack', { characterId }),
}
