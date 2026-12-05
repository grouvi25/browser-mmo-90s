import type { FastifyInstance } from 'fastify'
import { authenticate } from '../../shared/security/auth-middleware'
import { prisma } from '../../shared/db/prisma'
import { AppError } from '../../shared/errors/app-error'
import { DumpService } from './dump.service'

async function me(userId: string) {
  const character = await prisma.character.findUnique({ where: { userId }, select: { id: true } })
  if (!character) throw AppError.notFound('Character', userId)
  return character
}

/** Свалка (Caesar №215): /api/dump — кучи и норма, /api/dump/dig — порыться. */
export async function dumpRoutes(fastify: FastifyInstance) {
  fastify.get('/', { preHandler: authenticate }, async (req, reply) => {
    const character = await me(req.authUser.userId)
    return reply.send(await DumpService.status(character.id))
  })

  fastify.post<{ Body: { heap?: string } }>('/dig', { preHandler: authenticate }, async (req, reply) => {
    const key = req.headers['idempotency-key']
    if (typeof key !== 'string') return reply.code(422).send({ code: 'GEN_001', message: 'Нужен Idempotency-Key' })
    const heap = typeof req.body?.heap === 'string' ? req.body.heap : ''
    const character = await me(req.authUser.userId)
    return reply.send(await DumpService.dig(character.id, heap, key))
  })
}
