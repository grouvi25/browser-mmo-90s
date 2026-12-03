import type { FastifyInstance } from 'fastify'
import { authenticate } from '../../shared/security/auth-middleware'
import { prisma } from '../../shared/db/prisma'
import { AppError } from '../../shared/errors/app-error'
import { DailyTicketService } from './daily-ticket.service'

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
    return reply.send(await DailyTicketService.scratch(character.id, key))
  })
}
