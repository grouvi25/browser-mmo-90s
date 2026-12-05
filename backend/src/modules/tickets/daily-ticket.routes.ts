import type { FastifyInstance } from 'fastify'
import { authenticate } from '../../shared/security/auth-middleware'
import { prisma } from '../../shared/db/prisma'
import { AppError } from '../../shared/errors/app-error'
import { DailyTicketService, ticketAnnouncement } from './daily-ticket.service'
import { ChatService } from '../chat/chat.service'

async function me(userId: string) {
  const character = await prisma.character.findUnique({ where: { userId }, select: { id: true } })
  if (!character) throw AppError.notFound('Character', userId)
  return character
}

/** Билетик дня (Caesar №215): /api/tickets — состояние, /api/tickets/scratch — стереть. */
export async function dailyTicketRoutes(fastify: FastifyInstance) {
  fastify.get('/', { preHandler: authenticate }, async (req, reply) => {
    const character = await me(req.authUser.userId)
    return reply.send(await DailyTicketService.status(character.id))
  })

  fastify.post('/scratch', { preHandler: authenticate }, async (req, reply) => {
    const key = req.headers['idempotency-key']
    if (typeof key !== 'string') return reply.code(422).send({ code: 'GEN_001', message: 'Нужен Idempotency-Key' })
    const character = await me(req.authUser.userId)
    const result = await DailyTicketService.scratch(character.id, key)
    // Дима 03.12: доллары и подписку видно всем в общем чате. Сбой объявления приз не отменяет.
    const text = result.replayed ? null : ticketAnnouncement(result.ticket)
    if (text) await ChatService.announce(character.id, text).catch(() => undefined)
    return reply.send(result)
  })
}
