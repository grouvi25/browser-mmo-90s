// Пригород вживую: вход на карту, ходьба, пульс, выход. Подбор и бои — по HTTP.
import type { Socket } from 'socket.io'
import { prisma } from '../../shared/db/prisma'
import { AppError } from '../../shared/errors/app-error'
import { logger } from '../../shared/logger/logger'
import { MAP } from './outskirts-map'
import { OUTSKIRTS_ROOM, OutskirtsService, STALE_MS } from './outskirts.service'

type Ack = (result: { ok: boolean; error?: string; [key: string]: unknown }) => void

async function characterOf(socket: Socket): Promise<string | null> {
  if (typeof socket.data.characterId === 'string') return socket.data.characterId
  const character = await prisma.character.findUnique({ where: { userId: socket.data.userId as string }, select: { id: true } })
  return character?.id ?? null
}

// Дима 09.12: «пропадаете иногда, когда вкладка другая открывается». Фоновая вкладка
// почти не крутит таймеры, и её пульс опаздывает дольше STALE_MS. Пока сокет жив
// (соединение держит сам браузер, без таймеров страницы), пульс за неё даёт сервер;
// закрыли вкладку или усыпили телефон — сокет рвётся, и игрок стоит на карте «отошёл»
// (Дима 13.12), пока не вернётся или не выйдет outskirts.awayMin.
const SERVER_PULSE_MS = Math.floor(STALE_MS / 3)

function stopPulse(socket: Socket) {
  if (socket.data.outskirtsPulse) clearInterval(socket.data.outskirtsPulse as NodeJS.Timeout)
  socket.data.outskirtsPulse = undefined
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

  socket.on('outskirts:join', safe(async (ack, map) => {
    // Страница открыта до смены карты: её координаты уже не те, ходить по ней нельзя.
    if (map !== MAP.id) return ack?.({ ok: false, reload: true, error: 'Пригород обновился: вышла новая карта. Обновите страницу.' })
    const state = await OutskirtsService.join(socket.data.userId as string, socket.id)
    socket.data.outskirts = state.me
    await socket.join(OUTSKIRTS_ROOM)
    stopPulse(socket)
    const pulse = setInterval(() => {
      if (!socket.connected || socket.data.outskirts !== state.me) return stopPulse(socket)
      void OutskirtsService.ping(state.me).catch(() => undefined)
    }, SERVER_PULSE_MS)
    pulse.unref()
    socket.data.outskirtsPulse = pulse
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
    ack?.({ ok: !!characterId && await OutskirtsService.ping(characterId, socket.id), now: Date.now() })
  }))

  socket.on('outskirts:leave', safe(async ack => {
    const characterId = await characterOf(socket)
    await socket.leave(OUTSKIRTS_ROOM)
    stopPulse(socket)
    if (characterId) await OutskirtsService.leave(characterId, socket.id)
    socket.data.outskirts = undefined
    ack?.({ ok: true })
  }))

  socket.on('disconnect', () => {
    stopPulse(socket)
    const characterId = socket.data.outskirts
    if (typeof characterId === 'string') void OutskirtsService.away(characterId, socket.id).catch(() => undefined)
  })
}
