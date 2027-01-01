/**
 * Временные вещи (Дима 30.12): подарок выдаётся на срок и сам пропадает.
 * Его нельзя продать и нельзя вложить в него деньги: и то и другое исчезло бы вместе с ним.
 */
import { prisma } from '../../shared/db/prisma'
import { withTransaction } from '../../shared/db/transaction'
import { AppError } from '../../shared/errors/app-error'
import { ErrorCode } from '../../shared/errors/error-codes'
import { NoticesService } from '../chat/notices.service'
import { syncHpWithGear } from './gear-bonuses'

export const TEMPORARY_ITEMS_MS = 60_000

export function assertPermanent(item: { expiresAt: Date | null }, action: 'sell' | 'improve') {
  if (!item.expiresAt) return
  throw new AppError(ErrorCode.CONFLICT, action === 'sell'
    ? 'Это подарок на время, продать его нельзя'
    : 'Это подарок на время, улучшать его нельзя: улучшение пропадёт вместе с вещью', 409)
}

/** С какого уровня вещь надевается: подарок на время с первого (30.12), обычная по шаблону. */
export const itemLevelReq = (item: { expiresAt: Date | null; template: { levelReq: number } }) => item.expiresAt ? 0 : item.template.levelReq

/** Забрать вещи, у которых вышел срок. Кто в бою, у того заберём после боя. */
export async function runTemporaryItems(now = new Date()): Promise<number> {
  const owners = await prisma.itemInstance.findMany({
    where: { expiresAt: { lte: now }, status: { notIn: ['DELETED', 'CONSUMED'] }, owner: { status: { not: 'IN_BATTLE' } } },
    select: { ownerId: true }, distinct: ['ownerId'], take: 200,
  })
  let removed = 0
  for (const { ownerId } of owners) {
    const count = await withTransaction(async tx => {
      const owner = await tx.character.findUniqueOrThrow({ where: { id: ownerId }, select: { status: true } })
      if (owner.status === 'IN_BATTLE') return 0
      const due = await tx.itemInstance.findMany({
        where: { ownerId, expiresAt: { lte: now }, status: { notIn: ['DELETED', 'CONSUMED'] } }, select: { id: true, isEquipped: true },
      })
      if (!due.length) return 0
      await tx.itemInstance.updateMany({ where: { id: { in: due.map(item => item.id) } }, data: { status: 'DELETED', isEquipped: false, armorSlot: null, helperId: null } })
      await tx.itemLog.createMany({ data: due.map(item => ({ itemId: item.id, characterId: ownerId, actionCode: 'STATUS_CHANGED' as const, details: { reason: 'EXPIRED' } })) })
      if (due.some(item => item.isEquipped)) await syncHpWithGear(tx, ownerId)
      return due.length
    })
    if (count) await NoticesService.push(ownerId, `Срок подарка вышел, вещей ушло: ${count}. Наденьте свои вещи на Складе.`)
    removed += count
  }
  return removed
}
