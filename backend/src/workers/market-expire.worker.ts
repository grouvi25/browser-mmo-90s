import { prisma } from '../shared/db/prisma'
import { withTransaction } from '../shared/db/transaction'
import { ResourcesService } from '../modules/resources/resources.service'
import { runBuyOrderExpire } from '../modules/market/buy-orders'

/** Вернуть на склад вещи и ресурсы истёкших лотов. sellerCharacterId — только
 *  свои: склад вызывает это при открытии, чтобы истёкший лот не «пропадал»
 *  до следующего прохода фоновой задачи (Дима 28.11: «вещи пропадают»). */
export async function runMarketExpire(sellerCharacterId?: string): Promise<number> {
  const now = new Date()
  const due = await prisma.marketListing.findMany({
    where: { status: 'ACTIVE', expiresAt: { lte: now }, ...(sellerCharacterId ? { sellerCharacterId } : {}) }, select: { id: true }, take: 200,
  })
  let count = 0
  for (const { id } of due) {
    const done = await withTransaction(async tx => {
      const listing = await tx.marketListing.findUnique({ where: { id } })
      if (!listing || listing.status !== 'ACTIVE' || listing.expiresAt > now) return false
      const changed = await tx.marketListing.updateMany({
        where: { id, status: 'ACTIVE', revision: listing.revision, expiresAt: { lte: now } },
        data: { status: 'EXPIRED', revision: { increment: 1 } },
      })
      if (changed.count !== 1) return false
      if (listing.itemInstanceId) {
        await tx.itemInstance.updateMany({ where: { id: listing.itemInstanceId, status: 'ON_MARKET' }, data: { status: 'NORMAL' } })
      }
      if (listing.resourceTemplateId && listing.resourceAmount) {
        await ResourcesService.release(tx, listing.sellerCharacterId, listing.resourceTemplateId, listing.resourceAmount)
      }
      return true
    })
    if (done) count++
  }
  // Скупка: истёкшие заявки возвращают остаток денег покупателю.
  return count + await runBuyOrderExpire(sellerCharacterId)
}
export const MARKET_EXPIRE_MS=60*1000
