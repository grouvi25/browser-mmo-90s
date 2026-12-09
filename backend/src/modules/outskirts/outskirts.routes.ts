import type { FastifyInstance } from 'fastify'
import { authenticate } from '../../shared/security/auth-middleware'
import { prisma } from '../../shared/db/prisma'
import { AppError } from '../../shared/errors/app-error'
import { ErrorCode } from '../../shared/errors/error-codes'
import { OutskirtsService } from './outskirts.service'

const id = (value: unknown) => {
  if (typeof value !== 'string' || !/^[0-9a-f-]{36}$/i.test(value)) throw new AppError(ErrorCode.VALIDATION_ERROR, 'Нет такого', 422)
  return value
}

/** Пригород: /api/outskirts — карта; collect / fight / attack / home — поднять, бот, игрок, у ворот в город. Ходьба — через сокет. */
export async function outskirtsRoutes(fastify: FastifyInstance) {
  fastify.get('/', { preHandler: authenticate }, async (req, reply) => {
    const character = await prisma.character.findUnique({ where: { userId: req.authUser.userId }, select: { id: true } })
    if (!character) throw AppError.notFound('Character', req.authUser.userId)
    return reply.send(await OutskirtsService.state(character.id))
  })

  fastify.post<{ Body: { nodeId?: string } }>('/collect', { preHandler: authenticate }, async (req, reply) => {
    return reply.send(await OutskirtsService.collect(req.authUser.userId, id(req.body?.nodeId)))
  })

  fastify.post<{ Body: { mobId?: string } }>('/fight', { preHandler: authenticate }, async (req, reply) => {
    return reply.send(await OutskirtsService.fight(req.authUser.userId, id(req.body?.mobId)))
  })

  fastify.post<{ Body: { characterId?: string } }>('/attack', { preHandler: authenticate }, async (req, reply) => {
    return reply.send(await OutskirtsService.attack(req.authUser.userId, id(req.body?.characterId)))
  })

  fastify.post('/stop', { preHandler: authenticate }, async (req, reply) => {
    return reply.send(await OutskirtsService.stopMining(req.authUser.userId))
  })

  fastify.post('/abandon', { preHandler: authenticate }, async (req, reply) => {
    return reply.send(await OutskirtsService.abandon(req.authUser.userId))
  })

  fastify.post('/home', { preHandler: authenticate }, async (req, reply) => {
    return reply.send(await OutskirtsService.goHome(req.authUser.userId))
  })
}
