// Пригород вживую: вход на карту, ходьба, пульс, выход. Подбор и бои — по HTTP.
import type { Socket } from 'socket.io'
import { prisma } from '../../shared/db/prisma'
import { AppError } from '../../shared/errors/app-error'
import { logger } from '../../shared/logger/logger'
import { OUTSKIRTS_ROOM, OutskirtsService } from './outskirts.service'

type Ack = (result: { ok: boolean; error?: string; [key: string]: unknown }) => void

async function characterOf(socket: Socket): Promise<string | null> {
  if (typeof socket.data.characterId === 'string') return socket.data.characterId
  const character = await prisma.character.findUnique({ where: { userId: socket.data.userId as string }, select: { id: true } })
  return character?.id ?? null
}

const reason = (err: unknown) => err instanceof AppError ? err.message : 'Не получилось'

export function registerOutskirtsSocket(socket: Socket) {
  const safe = (fn: (ack: Ack | undefined, ...args: unknown[]) => Promise<void>) => async (...args: unknown[]) => {
    const ack = typeof args[args.length - 1] === 'function' ? args.pop() as Ack : undefined
    try {
      await fn(ack, ...args)
    } catch (err) {
      if (!(err instanceof AppError)) logger.warn({ err, userId: socket.data.userId }, '[outskirts] socket')
      ack?.({ ok: false, error: reason(err) })
    }
  }

  socket.on('outskirts:join', safe(async ack => {
    const state = await OutskirtsService.join(socket.data.userId as string, socket.id)
    socket.data.outskirts = state.me
    await socket.join(OUTSKIRTS_ROOM)
    ack?.({ ok: true, state })
  }))

  socket.on('outskirts:walk', safe(async (ack, path) => {
    const characterId = await characterOf(socket)
    if (!characterId) return ack?.({ ok: false })
    const walker = await OutskirtsService.walk(characterId, path, socket.id)
    ack?.({ ok: true, walker })
  }))

  socket.on('outskirts:ping', safe(async ack => {
    const characterId = await characterOf(socket)
    ack?.({ ok: !!characterId && await OutskirtsService.ping(characterId), now: Date.now() })
  }))

  socket.on('outskirts:leave', safe(async ack => {
    const characterId = await characterOf(socket)
    await socket.leave(OUTSKIRTS_ROOM)
    if (characterId) await OutskirtsService.leave(characterId, socket.id)
    socket.data.outskirts = undefined
    ack?.({ ok: true })
  }))

  socket.on('disconnect', () => {
    const characterId = socket.data.outskirts
    if (typeof characterId === 'string') void OutskirtsService.leave(characterId, socket.id).catch(() => undefined)
  })
}
