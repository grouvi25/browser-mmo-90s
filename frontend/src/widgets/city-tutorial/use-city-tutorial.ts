import { useQuery } from '@tanstack/react-query'
import { useAuth } from '../../app/providers/auth-provider'
import { api } from '../../shared/api/client'

export interface TutorialProgress {
  active: boolean
  completed: boolean
  letterPending: boolean
  lesson?: 'buy' | 'equip' | 'allocate' | 'stats' | 'fight' | 'armor-buy' | 'armor-equip' | 'armor-allocate' | 'fight2' | 'level' | 'profession' | 'tool' | 'work' | 'claim' | 'finish' | 'unavailable'
  /** Урок брони (Дима 02.12): что купить, надеть и настроить перед вторым боем. */
  armor?: { id: string; itemId?: string; name: string; armorSlot: string | null; price?: number; canAfford?: boolean }
  /** До Училища и Промзоны: нужен боевой уровень, сколько опыта набрано. */
  level?: { target: number; exp: number; needExp: number }
  /** После первого боя (02.12, №215): какую профессию советуем и сколько стоит. */
  profession?: { code: string; name: string; price: number; canAfford: boolean }
  /** Куда выйти на первую смену и какой инструмент для неё нужен. */
  job?: { id: string; name: string; profession: { code: string; name: string }; toolName: string | null; minutes: number }
  /** Идущая смена: когда её можно забрать. */
  shift?: { id: string; endsAt: string }
  weapon?: {
    id: string
    itemId?: string
    name: string
    weaponType: string | null
    price?: number
    canAfford?: boolean
  }
  reward: { rubles: number; dollars: number }
}

export const tutorialKey = (userId: string | null) => ['character', 'tutorial', userId] as const
const route = '/api/characters/tutorial'
const ranged = new Set(['PISTOL', 'SHOTGUN', 'SMG', 'RIFLE', 'SNIPER', 'HEAVY', 'THROWN'])
export const tutorialWeaponTab = (type?: string | null) => ranged.has(type ?? '') ? 'ranged' : 'melee'
/** Раздел Госмагазина и вкладка Склада для слота брони урока. */
export const ARMOR_SHOP_TAB: Record<string, string> = {
  CHEST: 'BODY', HEAD: 'HEAD', LEGS: 'PANTS', FEET: 'FEET', GLOVES: 'BRACERS', HANDS: 'BRACERS', BELT: 'BELT', BACK: 'BRACELETS', ACCESSORY: 'NECK', RING: 'RINGS',
}
export const ARMOR_INVENTORY_TAB: Record<string, string> = {
  CHEST: 'armor', HEAD: 'caps', LEGS: 'pants', FEET: 'boots', GLOVES: 'bracers', HANDS: 'bracers', BELT: 'belts', BACK: 'cloaks', ACCESSORY: 'amulets', RING: 'rings',
}
export const updateTutorial = (action: 'complete' | 'dismiss-letter') => api.post<TutorialProgress>(route, { action })

export function useCityTutorial() {
  const { userId } = useAuth()
  return useQuery({
    queryKey: tutorialKey(userId), queryFn: () => api.get<TutorialProgress>(route),
    enabled: !!userId, retry: false, staleTime: 10_000,
  })
}
