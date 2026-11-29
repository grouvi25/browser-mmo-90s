// =============================================================
// Обручальные кольца (30.11, идея Metallica №142). Передать вещь в игре
// нельзя, поэтому пара — не «двойная вещь»: каждый носит своё обручальное
// кольцо и один раз гравирует на нём имя второй половины. Когда двое носят
// кольца с именами друг друга, оба получают бонус к опыту за бой, а в личном
// деле видно «Жена/Муж». Гравировка навсегда: развод — новое кольцо.
// Числа совпадают с prisma/jewelry-table.ts (сид собирается без src).
// =============================================================
import { prisma } from '../../shared/db/prisma'
import { AppError } from '../../shared/errors/app-error'
import { ErrorCode } from '../../shared/errors/error-codes'

export const WEDDING_RING_CODE = 'tb_jwl_r4'
export const WEDDING_EXP_BONUS = 0.05

const WORN = { isEquipped: true, status: { notIn: ['DELETED' as const, 'CONSUMED' as const, 'BROKEN' as const] } }

/** Вторая половина: оба носят обручальные кольца с именами друг друга. */
export async function spouseOf(characterId: string): Promise<{ id: string; nickname: string } | null> {
  const mine = await prisma.itemInstance.findFirst({
    where: { ownerId: characterId, ...WORN, engravedForId: { not: null }, template: { code: WEDDING_RING_CODE } },
    select: { engravedForId: true },
  })
  if (!mine?.engravedForId) return null
  const theirs = await prisma.itemInstance.findFirst({
    where: { ownerId: mine.engravedForId, ...WORN, engravedForId: characterId, template: { code: WEDDING_RING_CODE } },
    select: { owner: { select: { id: true, nickname: true } } },
  })
  return theirs?.owner ?? null
}

/** Бонус к опыту за бой от пары колец. */
export async function weddingExpBonus(characterId: string): Promise<number> {
  return (await spouseOf(characterId)) ? WEDDING_EXP_BONUS : 0
}

/** Выгравировать на своём обручальном кольце имя второй половины. Один раз. */
export async function engraveRing(characterId: string, itemId: string, nickname: string) {
  const item = await prisma.itemInstance.findUnique({ where: { id: itemId }, select: { ownerId: true, status: true, engravedForId: true, template: { select: { code: true } } } })
  if (!item || item.ownerId !== characterId || ['DELETED', 'CONSUMED'].includes(item.status)) throw new AppError(ErrorCode.ITEM_NOT_OWNED, 'Кольцо не найдено', 404)
  if (item.template.code !== WEDDING_RING_CODE) throw new AppError(ErrorCode.VALIDATION_ERROR, 'Гравировка только на обручальном кольце', 422)
  if (item.engravedForId) throw new AppError(ErrorCode.CONFLICT, 'Гравировка уже сделана', 409)
  const partner = await prisma.character.findFirst({ where: { nickname: { equals: nickname.trim(), mode: 'insensitive' } }, select: { id: true, nickname: true } })
  if (!partner) throw new AppError(ErrorCode.NOT_FOUND, `Игрок «${nickname.trim()}» не найден`, 404)
  if (partner.id === characterId) throw new AppError(ErrorCode.VALIDATION_ERROR, 'Своё имя гравировать не нужно', 422)
  const done = await prisma.itemInstance.updateMany({ where: { id: itemId, ownerId: characterId, engravedForId: null }, data: { engravedForId: partner.id } })
  if (done.count !== 1) throw new AppError(ErrorCode.CONFLICT, 'Гравировка уже сделана', 409)
  await prisma.itemLog.create({ data: { itemId, characterId, actionCode: 'STATUS_CHANGED', details: { engravedFor: partner.id, nickname: partner.nickname } } })
  return { itemId, engravedFor: partner.nickname }
}

/** Имена на кольцах для склада: id → текущий ник (ник могли сменить). */
export async function engravedNames(ids: (string | null)[]): Promise<Map<string, string>> {
  const unique = [...new Set(ids.filter((id): id is string => !!id))]
  if (!unique.length) return new Map()
  const rows = await prisma.character.findMany({ where: { id: { in: unique } }, select: { id: true, nickname: true } })
  return new Map(rows.map(row => [row.id, row.nickname]))
}
