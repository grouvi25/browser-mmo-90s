/**
 * Подарок на Новый год (Дима 30.12): полный комплект именных вещей ЦУМа на 30 дней.
 * 17 вещей это все места на персонаже: семь вещей одежды, амулет, восемь колец и двуручный автомат.
 */
import { randomUUID } from 'crypto'
import { prisma } from '../../shared/db/prisma'
import { withTransaction } from '../../shared/db/transaction'
import { NoticesService } from '../chat/notices.service'
import { PushService } from '../push/push.service'

export const NEW_YEAR_GIFT = 'new-year-2027'
export const GIFT_DAYS = 30
export const GIFT_SIZE = 17
const CLOTHES = ['HEAD', 'CHEST', 'LEGS', 'FEET', 'BELT', 'BACK', 'GLOVES', 'ACCESSORY'] as const
const RINGS = 8

/** Комплект с витрины ЦУМа: по вещи на каждое место. Чего-то нет — не раздаём ничего. */
export async function giftSet() {
  const shop = await prisma.dollarShopItem.findMany({
    where: { shop: 'TSUM', isAvailable: true, template: { isActive: true } }, include: { template: true }, orderBy: { sortOrder: 'asc' },
  })
  const templates = shop.map(row => row.template)
  const pick = (what: string, found: (typeof templates)[number] | undefined) => {
    if (!found) throw new Error(`В ЦУМе нет вещи: ${what}`)
    return found
  }
  const ring = pick('кольцо', templates.find(t => t.armorSlot === 'RING'))
  return [
    ...CLOTHES.map(slot => pick(slot, templates.find(t => t.armorSlot === slot))),
    ...Array.from({ length: RINGS }, () => ring),
    pick('автомат', templates.find(t => t.weaponType === 'RIFLE')),
  ]
}

/** Выдать комплект игроку. Повторный вызов ничего не добавит. */
export async function grantNewYearGift(characterId: string, set: Awaited<ReturnType<typeof giftSet>>, expiresAt: Date): Promise<boolean> {
  const granted = await withTransaction(async tx => {
    const had = await tx.itemLog.findFirst({
      where: { characterId, actionCode: 'CREATED_BY_ADMIN', details: { path: ['gift'], equals: NEW_YEAR_GIFT } }, select: { id: true },
    })
    if (had) return false
    const items = set.map(template => ({ id: randomUUID(), template }))
    await tx.itemInstance.createMany({ data: items.map(({ id, template }) => ({
      id, templateId: template.id, ownerId: characterId, quality: template.qualityBase, sourceType: 'ADMIN' as const,
      durabilityCurrent: template.durabilityMax, durabilityMax: template.durabilityMax, weight: template.weight,
      freePoints: template.allocationMode === 'PLAYER' ? template.statBudget : 0, expiresAt,
    })) })
    await tx.itemLog.createMany({ data: items.map(({ id, template }) => ({
      itemId: id, characterId, actionCode: 'CREATED_BY_ADMIN' as const, details: { gift: NEW_YEAR_GIFT, templateName: template.name },
    })) })
    return true
  })
  if (!granted) return false
  const text = `Полный комплект именных вещей на ${GIFT_DAYS} дней, ${set.length} штук, уже на Складе. Нажмите «Настроить», раскидайте очки и надевайте.`
  await NoticesService.push(characterId, `Подарок на Новый год! ${text}`)
  await PushService.toCharacter(characterId, { title: 'Подарок на Новый год', body: text, url: '/inventory', kind: 'support' })
  return true
}
