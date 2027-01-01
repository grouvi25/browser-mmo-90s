// =============================================================
// Надеть и снять вещь: на себя или на боевого помощника.
//
// Дима 02.01.2027: «помощников боевых одевать нужно так же, как оригиналов.
// Шмот такой же можно использовать. Надеть на себя или на помощника». Места,
// руки и требования общие: что проходит хозяину, то можно дать и помощнику.
// Вещь в одном экземпляре, поэтому надета либо здесь, либо там.
// =============================================================
import type { Prisma } from '@prisma/client'
import { AppError } from '../../shared/errors/app-error'
import { ErrorCode } from '../../shared/errors/error-codes'
import { isTwoHanded, otherHand } from './hands'
import { itemLevelReq } from './temporary'

const RING_SLOTS = ['RING', 'RING_2', 'RING_3', 'RING_4', 'RING_5', 'RING_6', 'RING_7', 'RING_8'] as const

type Tx = Prisma.TransactionClient
type CharWithStats = Prisma.CharacterGetPayload<{ include: { stats: true } }>
type ItemWithTemplate = Prisma.ItemInstanceGetPayload<{ include: { template: true } }>

/** Можно ли надеть вещь: своя, цела, не надета, проходят требования. */
export async function assertEquippable(tx: Tx, char: CharWithStats, item: ItemWithTemplate): Promise<void> {
  if (item.ownerId !== char.id) throw new AppError(ErrorCode.ITEM_NOT_OWNED, 'Not your item', 403)
  if (item.status === 'BROKEN') throw new AppError(ErrorCode.ITEM_BROKEN, 'Item is broken, repair first', 400)
  // №208: вещь на рынке надеть нельзя — сначала снять с продажи.
  if (item.status === 'ON_MARKET') throw new AppError(ErrorCode.CONFLICT, 'Вещь выставлена на рынок: сначала снимите её с продажи', 409)
  if (item.status === 'DELETED' || item.status === 'CONSUMED') {
    throw new AppError(ErrorCode.ITEM_NOT_AVAILABLE, 'Этой вещи больше нет', 409)
  }
  if (item.isEquipped) throw new AppError(ErrorCode.ITEM_ALREADY_EQUIPPED, 'Already equipped', 400)
  // Обращение №44: код магазина превращался на экране в «Товара нет в продаже».
  if (!item.template.isEquippable) {
    throw new AppError(ErrorCode.ITEM_CANNOT_EQUIP, item.template.type === 'TOOL' ? 'Инструмент не надевают: смена берёт его со склада сама' : 'Эту вещь нельзя надеть', 400)
  }
  if (char.battleLevel < itemLevelReq(item)) {
    throw new AppError(ErrorCode.ITEM_LEVEL_REQ, `Нужен боевой уровень ${itemLevelReq(item)}`, 400)
  }
  if (char.stats && item.template.strReq > 0 && char.stats.str < item.template.strReq) {
    throw new AppError(ErrorCode.ITEM_LEVEL_REQ, `Нужна сила (STR) ${item.template.strReq}`, 400)
  }
  if (item.template.skillReq > 0 && item.template.weaponType) {
    const skill = await tx.weaponSkill.findUnique({
      where: { characterId_weaponType: { characterId: char.id, weaponType: item.template.weaponType } },
    })
    if (!skill || skill.skillLevel < item.template.skillReq) {
      throw new AppError(ErrorCode.ITEM_LEVEL_REQ, `Нужен навык оружия ${item.template.skillReq}`, 400)
    }
  }
}

/** Надетое на хозяине или, если назван помощник, на нём. */
function wornOn(ownerId: string, helperId?: string): Prisma.ItemInstanceWhereInput {
  return helperId ? { ownerId, helperId } : { ownerId, isEquipped: true, status: { not: 'DELETED' } }
}

/** Надеть проверенную вещь: выбрать место, снять занятое, записать в журнал вещи. */
export async function putOn(tx: Tx, ownerId: string, item: ItemWithTemplate, hand?: 'LEFT_HAND' | 'RIGHT_HAND', helperId?: string): Promise<void> {
  const worn = (await tx.itemInstance.findMany({
    where: { ...wornOn(ownerId, helperId), id: { not: item.id } },
    select: { id: true, armorSlot: true, template: { select: { type: true, weaponType: true } } },
  }))
  const taken = new Set<string | null>(worn.map(entry => entry.armorSlot))
  const type = item.template.type
  // Без явной руки оружие идёт в свободную: раньше всегда в левую, и второй
  // нож снимал первый — «в 2 руки 2 ножа нельзя взять» (правка заказчика 20.10).
  const freeHand = taken.has('LEFT_HAND') && !taken.has('RIGHT_HAND') ? 'RIGHT_HAND' : 'LEFT_HAND'
  // Двуручное всегда в левую руку, правая освобождается (см. items/hands.ts).
  // Колец восемь (заказчик 4.11, по схеме шмота): новое идёт на первое
  // свободное место, девятое меняет первое.
  const slot = type === 'WEAPON'
    ? (isTwoHanded(item.template) ? 'LEFT_HAND' : hand ?? freeHand)
    : item.template.armorSlot === 'RING'
      ? RING_SLOTS.find(place => !taken.has(place)) ?? 'RING'
      : type === 'ARMOR' || type === 'SHIELD' || type === 'ACCESSORY'
        ? item.template.armorSlot
        : null
  const replaced = worn.filter(entry => entry.armorSlot === slot)
  // Руки: двуручное снимает и вторую руку; в свободную руку при двуручном
  // в другой — снимается само двуручное.
  if (slot === 'LEFT_HAND' || slot === 'RIGHT_HAND') {
    const other = worn.find(entry => entry.armorSlot === otherHand(slot))
    if (other && (isTwoHanded(item.template) || isTwoHanded(other.template))) replaced.push(other)
  }
  await takeOff(tx, ownerId, replaced.map(entry => entry.id), helperId)

  // Со второго носителя вещь переходит сама: снимать её отдельно не нужно.
  const moved = await tx.itemInstance.updateMany({
    where: {
      id: item.id, ownerId, isEquipped: item.isEquipped, helperId: item.helperId,
      status: { notIn: ['BROKEN', 'DELETED', 'CONSUMED', 'ON_MARKET'] },
    },
    data: { isEquipped: !helperId, helperId: helperId ?? null, status: 'EQUIPPED', armorSlot: slot },
  })
  if (moved.count !== 1) throw new AppError(ErrorCode.CONFLICT, 'Снаряжение только что изменилось, обновите страницу', 409)
  await tx.itemLog.create({ data: { itemId: item.id, characterId: ownerId, actionCode: 'EQUIPPED', ...(helperId ? { details: { helperId } } : {}) } })
}

/** Снять вещи в сумку. Возвращает, сколько снято на самом деле. */
export async function takeOff(tx: Tx, ownerId: string, itemIds: string[], helperId?: string): Promise<number> {
  if (itemIds.length === 0) return 0
  const done = await tx.itemInstance.updateMany({
    where: { ...wornOn(ownerId, helperId), id: { in: itemIds } },
    data: { isEquipped: false, helperId: null, status: 'NORMAL', armorSlot: null },
  })
  await tx.itemLog.createMany({
    data: itemIds.map(itemId => ({ itemId, characterId: ownerId, actionCode: 'UNEQUIPPED' as const, ...(helperId ? { details: { helperId } } : {}) })),
  })
  return done.count
}
