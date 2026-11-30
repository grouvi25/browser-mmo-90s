/**
 * Охранная грамота (Дима 30.11: «раз есть нападения, добавьте в гос бумагу —
 * иммунитет к нападениям на 3 часа, по 300 ₽»). Расходник госмагазина:
 * применяется со склада, 3 часа на игрока нельзя напасть. Напал сам — грамота сгорает.
 */
import type { PrismaClient } from '@prisma/client'

export const AMBUSH_SHIELD_CODE = 'gov_ambush_shield'
export const AMBUSH_SHIELD_MINUTES = 180
export const AMBUSH_SHIELD_PRICE = 300

export async function seedAmbushShield(prisma: PrismaClient) {
  const useEffect = { minutes: AMBUSH_SHIELD_MINUTES, ambushShield: true }
  const saved = await prisma.itemTemplate.upsert({
    where: { code: AMBUSH_SHIELD_CODE },
    update: { useEffect },
    create: {
      code: AMBUSH_SHIELD_CODE, name: 'Охранная грамота', type: 'CONSUMABLE', sourceType: 'GOVERNMENT', isEquippable: false, isSellable: false,
      description: '3 часа на вас нельзя напасть. Если нападёте сами, грамота сгорает.',
      priceBase: AMBUSH_SHIELD_PRICE, weight: 0.05, durabilityMax: 1, useEffect,
    },
  })
  await prisma.governmentShopItem.upsert({ where: { templateId: saved.id }, update: {}, create: { templateId: saved.id } })
  console.log('  Охранная грамота: госмагазин')
}
