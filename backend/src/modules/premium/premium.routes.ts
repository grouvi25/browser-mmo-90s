import type { FastifyInstance } from 'fastify'
import { z } from 'zod'
import { authenticate } from '../../shared/security/auth-middleware'
import { AppError } from '../../shared/errors/app-error'
import { ErrorCode } from '../../shared/errors/error-codes'
import { CharactersRepository } from '../characters/characters.repository'
import { PremiumService } from './premium.service'
import { HelpersService } from './helpers.service'

export async function premiumRoutes(fastify: FastifyInstance) {
  const me = async (userId: string) => {
    const item = await CharactersRepository.findByUserId(userId)
    if (!item) throw new AppError(ErrorCode.CHARACTER_NOT_FOUND, 'Персонаж не найден', 404)
    return item
  }

  fastify.get('/me', { preHandler: authenticate }, async (req, reply) => {
    const character = await me(req.authUser.userId)
    return reply.send(await PremiumService.state(character.id))
  })

  fastify.get('/shop', { preHandler: authenticate }, async (_req, reply) => {
    return reply.send(await PremiumService.shop())
  })

  fastify.get('/purchases', { preHandler: authenticate }, async (req, reply) => {
    const character = await me(req.authUser.userId)
    return reply.send(await PremiumService.purchases(character.id))
  })

  // POST /api/premium/buy — покупка за игровые доллары
  fastify.post('/buy', { preHandler: authenticate }, async (req, reply) => {
    const parsed = z.object({ productCode: z.string().min(1).max(64) }).safeParse(req.body)
    const key = req.headers['idempotency-key']
    if (!parsed.success || typeof key !== 'string') {
      return reply.code(422).send({ code: 'GEN_001', message: 'Нужны товар и Idempotency-Key' })
    }
    const character = await me(req.authUser.userId)
    return reply.send(await PremiumService.buy(character.id, parsed.data.productCode, key))
  })
}

/** Помощники — /api/helpers. */
export async function helpersRoutes(fastify: FastifyInstance) {
  const me = async (userId: string) => {
    const item = await CharactersRepository.findByUserId(userId)
    if (!item) throw new AppError(ErrorCode.CHARACTER_NOT_FOUND, 'Персонаж не найден', 404)
    return item
  }
  const Id = z.string().uuid()

  fastify.get('/', { preHandler: authenticate }, async (req, reply) => {
    const character = await me(req.authUser.userId)
    return reply.send(await HelpersService.list(character.id))
  })

  fastify.get('/objects', { preHandler: authenticate }, async (req, reply) => {
    const character = await me(req.authUser.userId)
    return reply.send(await HelpersService.eligibleObjects(character.id))
  })

  fastify.post<{ Body: { name: string; professionCode?: string; kind?: 'WORK' | 'COMBAT' } }>('/', { preHandler: authenticate }, async (req, reply) => {
    const parsed = z.object({
      name: z.string().trim().min(2).max(24),
      kind: z.enum(['WORK', 'COMBAT']).default('WORK'),
      professionCode: z.string().trim().min(2).max(40).optional(),
    }).refine(v => v.kind === 'COMBAT' || !!v.professionCode, { message: 'Рабочему помощнику нужна профессия' }).safeParse(req.body)
    if (!parsed.success) return reply.code(422).send({ code: 'GEN_001', message: 'Имя от 2 знаков; рабочему — профессия' })
    const character = await me(req.authUser.userId)
    return reply.code(201).send(await HelpersService.hire(character.id, parsed.data.name, parsed.data.professionCode ?? '', parsed.data.kind))
  })

  // Тактика боевого помощника: атакующая / стандартная / защитная.
  fastify.patch<{ Params: { id: string }; Body: { tactic: string } }>('/:id/tactic', { preHandler: authenticate }, async (req, reply) => {
    const parsed = z.object({ tactic: z.enum(['ATTACK', 'STANDARD', 'DEFENSIVE']) }).safeParse(req.body)
    if (!Id.safeParse(req.params.id).success || !parsed.success) return reply.code(422).send({ code: 'GEN_001', message: 'Validation error' })
    const character = await me(req.authUser.userId)
    return reply.send(await HelpersService.setTactic(character.id, req.params.id, parsed.data.tactic))
  })

  fastify.delete<{ Params: { id: string } }>('/:id', { preHandler: authenticate }, async (req, reply) => {
    if (!Id.safeParse(req.params.id).success) return reply.code(422).send({ code: 'GEN_001', message: 'Validation error' })
    const character = await me(req.authUser.userId)
    return reply.send(await HelpersService.dismiss(character.id, req.params.id))
  })

  // Одежда боевого помощника (Дима 02.01): те же вещи, что у хозяина.
  fastify.post<{ Params: { id: string } }>('/:id/wear', { preHandler: authenticate }, async (req, reply) => {
    const parsed = z.object({ itemInstanceId: Id, hand: z.enum(['LEFT_HAND', 'RIGHT_HAND']).optional() }).safeParse(req.body)
    if (!Id.safeParse(req.params.id).success || !parsed.success) return reply.code(422).send({ code: 'GEN_001', message: 'Validation error' })
    const character = await me(req.authUser.userId)
    return reply.send(await HelpersService.wear(character.id, req.params.id, parsed.data.itemInstanceId, parsed.data.hand))
  })

  fastify.post<{ Params: { id: string } }>('/:id/take-off', { preHandler: authenticate }, async (req, reply) => {
    const parsed = z.object({ itemInstanceIds: z.array(Id).min(1).max(30) }).safeParse(req.body)
    if (!Id.safeParse(req.params.id).success || !parsed.success) return reply.code(422).send({ code: 'GEN_001', message: 'Validation error' })
    const character = await me(req.authUser.userId)
    return reply.send(await HelpersService.takeOff(character.id, req.params.id, parsed.data.itemInstanceIds))
  })

  // Продлить аренду первого помощника на 30 дней (Дима 15.11).
  fastify.post<{ Params: { id: string } }>('/:id/renew', { preHandler: authenticate }, async (req, reply) => {
    if (!Id.safeParse(req.params.id).success) return reply.code(422).send({ code: 'GEN_001', message: 'Validation error' })
    const character = await me(req.authUser.userId)
    return reply.send(await HelpersService.renew(character.id, req.params.id))
  })

  fastify.post<{ Params: { id: string }; Body: { objectId: string } }>('/:id/work', { preHandler: authenticate }, async (req, reply) => {
    const parsed = z.object({ objectId: Id }).safeParse(req.body)
    if (!Id.safeParse(req.params.id).success || !parsed.success) {
      return reply.code(422).send({ code: 'GEN_001', message: 'Validation error' })
    }
    const character = await me(req.authUser.userId)
    return reply.code(201).send(await HelpersService.startShift(character.id, req.params.id, parsed.data.objectId))
  })

  fastify.post<{ Params: { id: string } }>('/:id/claim', { preHandler: authenticate }, async (req, reply) => {
    if (!Id.safeParse(req.params.id).success) return reply.code(422).send({ code: 'GEN_001', message: 'Validation error' })
    const character = await me(req.authUser.userId)
    return reply.send(await HelpersService.claimShift(character.id, req.params.id))
  })
}

/**
 * Выдача и отзыв подписки переехали в admin-actions (шаг G2 Этапа 5).
 *
 * Там они требуют причину и пишут в журнал снимок прежнего срока, по
 * которому выдачу можно отменить. Здесь их больше нет: ручка без причины
 * делала правило П2 необязательным для всех остальных.
 */
