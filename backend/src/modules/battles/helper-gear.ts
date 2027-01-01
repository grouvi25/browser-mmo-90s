// =============================================================
// Одетый боевой помощник (Дима 02.01.2027: «одевать нужно так же, как
// оригиналов. Шмот такой же можно использовать»).
//
// Свои числа помощника от уровня остаются, вещи добавляются сверху по тем же
// формулам, что у игрока: здоровье, броня по зонам, обереги, мастерства, урон и
// дальность оружия. Поэтому одетый никогда не слабее раздетого, а раздетый бьёт
// ровно как раньше. Удар и защита собираются в battles.service.ts.
// =============================================================
import { prisma } from '../../shared/db/prisma'
import type { CharacterWithStats } from '../characters/characters.repository'
import type { ItemWithTemplate } from '../items/item-instance.repository'
import { isTwoHanded } from '../items/hands'
import { gearOf, type GearBonuses } from '../items/gear-bonuses'
import { BalanceConfig } from '../../config/balance.config'
import { helperBaseStats, helperHpMax } from './combat-helper'
import { roundHp } from './combat-hp'

export interface DressedHelper {
  /** Помощник глазами формул удара: характеристики от уровня, как у фигуры на поле. */
  char: CharacterWithStats
  weaponLeft: ItemWithTemplate | null
  weaponRight: ItemWithTemplate | null
  armor: ItemWithTemplate[]
  gear: GearBonuses
}

function findWorn(helperId: string): Promise<ItemWithTemplate[]> {
  return prisma.itemInstance.findMany({ where: { helperId, status: 'EQUIPPED', durabilityCurrent: { gt: 0 } }, include: { template: true }, orderBy: { createdAt: 'asc' } })
}

/** Помощник с надетым: вещи читаются каждый раунд, сломанная посреди боя уже не считается. */
export async function loadDressedHelper(helperId: string, level: number): Promise<DressedHelper | null> {
  const worn = await findWorn(helperId)
  if (worn.length === 0) return null
  const hand = (slot: string) => worn.find(item => item.template.type === 'WEAPON' && item.armorSlot === slot) ?? null
  const weaponLeft = hand('LEFT_HAND')
  const weaponRight = weaponLeft && isTwoHanded(weaponLeft.template) ? null : hand('RIGHT_HAND')
  const armor = worn.filter(item => item.template.type === 'ARMOR' || item.template.type === 'ACCESSORY')
  return {
    char: {
      battleLevel: level, pets: [], activeEffects: [], alcoholLevel: 0, alcoholUpdatedAt: null, barBuffExpiresAt: null,
      injuryTier: null, injuryUntil: null, injuryTreatedAt: null, injuryCriticalAt: null,
      stats: { ...helperBaseStats(level), str: 0, acc: 1, agr: 1, aluck: 0 },
    } as unknown as CharacterWithStats,
    weaponLeft, weaponRight, armor,
    gear: gearOf([weaponLeft, weaponRight, ...armor]),
  }
}

/** Здоровье помощника с вещами: выносливость и здоровье с вещи идут, как у хозяина. */
export async function helperBody(helperId: string, level: number): Promise<{ hpMax: number; dressed: boolean }> {
  const dressed = await loadDressedHelper(helperId, level)
  const base = helperHpMax(level)
  if (!dressed) return { hpMax: base, dressed: false }
  const end = helperBaseStats(level).end
  const fromGear = Math.max(0, end + dressed.gear.stats.end) - end
  return { hpMax: Math.max(base, roundHp(base + dressed.gear.hp + fromGear * BalanceConfig.character.hpPerGearEnd)), dressed: true }
}
