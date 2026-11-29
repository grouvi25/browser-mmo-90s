// =============================================================
// Маршруты эфира.
//
// Отказ антифлуда отдаётся кодом 429 и текстом на русском: игрок видит
// подсказку в ленте, а не красную ошибку. Всё остальное — обычные
// правила модуля: канал разбирается схемой, комната клана берётся из
// членства, а не из запроса.
// =============================================================
import type { FastifyInstance } from 'fastify'
import { z } from 'zod'
import { authenticate } from '../../shared/security/auth-middleware'
import { NoticesService, NOTICES_KEEP } from './notices.service'
import { ChatService } from './chat.service'
import { publish } from '../../shared/realtime/io'
import { prisma } from '../../shared/db/prisma'
import { FLOOD, MAX_BODY, chatRoom, privateRoom, type Rejection } from './chat.formulas'
import { pushLater } from '../push/push.service'
import { pushGlobalMentions } from './mention-push'

const Channel = z.enum(['DISTRICT', 'CLAN', 'GLOBAL', 'PRIVATE'])
const Query = z.object({ scope: z.string().max(64).optional(), limit: z.coerce.number().int().min(1).max(1000).optional() })
// to — ник, или несколько через запятую (обращение №26).
const Body = z.object({ scope: z.string().max(64).optional(), to: z.string().max(200).optional(), body: z.string().max(MAX_BODY * 2) })

/** Текст отказа. Держим здесь, а не в сервисе: это разговор с игроком. */
function explain(reason: Rejection): string {
  switch (reason.kind) {
    case 'empty':     return 'Пустое сообщение не отправить.'
    case 'too-long':  return `Слишком длинно — не больше ${reason.max} знаков.`
    case 'too-fast':  return 'Не так часто, переведите дух.'
    case 'too-many':  return `Не больше ${reason.limit} сообщений в минуту.`
    case 'repeat':    return 'Это вы уже писали.'
  }
}

export async function chatRoutes(fastify: FastifyInstance) {
  /** Лента канала. Заодно отмечает, что игрок в эфире. */
  fastify.get<{ Params: { channel: string }; Querystring: { scope?: string; limit?: number } }>(
    '/:channel',
    { preHandler: authenticate },
    async (req, reply) => {
      const channel = Channel.safeParse(req.params.channel.toUpperCase())
      const query = Query.safeParse(req.query)
      if (!channel.success || !query.success) {
        return reply.code(422).send({ code: 'GEN_001', message: 'Validation error' })
      }
      const who = await ChatService.speaker(req.authUser.userId)
      const scope = ChatService.roomFor(channel.data, query.data.scope, who)
      await ChatService.touch(who.characterId)
      return reply.send({
        channel: channel.data,
        scope,
        limits: { maxBody: MAX_BODY, minGapMs: FLOOD.minGapMs },
        // Личная переписка — не комната, а всё, что касается игрока.
        messages: channel.data === 'PRIVATE'
          ? await ChatService.privateHistory(who.characterId, query.data.limit)
          : await ChatService.history(channel.data, scope, query.data.limit),
      })
    },
  )

  /** Чёрный список (Дима 30.11): кто не может писать мне в личку. */
  fastify.get('/blocks', { preHandler: authenticate }, async (req, reply) => {
    const who = await ChatService.speaker(req.authUser.userId)
    return reply.send({ items: await ChatService.blocks(who.characterId) })
  })
  fastify.post('/blocks', { preHandler: authenticate }, async (req, reply) => {
    const parsed = z.object({ nickname: z.string().trim().min(1).max(64) }).safeParse(req.body)
    if (!parsed.success) return reply.code(422).send({ code: 'GEN_001', message: 'Validation error' })
    const who = await ChatService.speaker(req.authUser.userId)
    return reply.send({ items: await ChatService.block(who.characterId, parsed.data.nickname) })
  })
  fastify.delete<{ Params: { characterId: string } }>('/blocks/:characterId', { preHandler: authenticate }, async (req, reply) => {
    if (!z.string().uuid().safeParse(req.params.characterId).success) return reply.code(422).send({ code: 'GEN_001', message: 'Validation error' })
    const who = await ChatService.speaker(req.authUser.userId)
    return reply.send({ items: await ChatService.unblock(who.characterId, req.params.characterId) })
  })

  /** Личные уведомления игрока: что он сделал и что с ним сделали. */
  fastify.get('/notices', { preHandler: authenticate }, async (req, reply) => {
    // №126: «Показать раньше» берёт и системные строки за весь день, не последние 40.
    const limit = z.coerce.number().int().min(1).max(NOTICES_KEEP).catch(40).parse((req.query as { limit?: unknown } | undefined)?.limit)
    const who = await ChatService.speaker(req.authUser.userId)
    return reply.send({ items: await NoticesService.list(who.characterId, 24, limit) })
  })

  /** Кто в эфире. Список общий на игру, не по каналам. */
  fastify.get('/online/list', { preHandler: authenticate }, async (req, reply) => {
    const who = await ChatService.speaker(req.authUser.userId)
    await ChatService.touch(who.characterId)
    return reply.send({ players: await ChatService.onlineDirectory() })
  })

  /** Жалоба на чужую реплику — уходит в поддержку (правила чата, п. 6). */
  fastify.post<{ Params: { id: string }; Body: { reason?: string } }>('/messages/:id/report', { preHandler: authenticate }, async (req, reply) => {
    const parsed = z.object({ reason: z.string().max(600).optional() }).safeParse(req.body ?? {})
    if (!z.string().uuid().safeParse(req.params.id).success || !parsed.success) return reply.code(422).send({ code: 'GEN_001', message: 'Validation error' })
    const who = await ChatService.speaker(req.authUser.userId)
    return reply.code(201).send(await ChatService.report(who.characterId, req.params.id, parsed.data.reason))
  })

  /** Автор правит свою реплику (обращение №57). */
  fastify.patch<{ Params: { id: string }; Body: { body: string } }>('/messages/:id', { preHandler: authenticate }, async (req, reply) => {
    const parsed = z.object({ body: z.string().max(MAX_BODY * 2) }).safeParse(req.body)
    if (!z.string().uuid().safeParse(req.params.id).success || !parsed.success) return reply.code(422).send({ code: 'GEN_001', message: 'Validation error' })
    const who = await ChatService.speaker(req.authUser.userId)
    return reply.send(await ChatService.edit(who, req.params.id, parsed.data.body))
  })

  /** Модератор игры («Красные») удаляет реплику прямо из ленты. */
  fastify.delete<{ Params: { id: string } }>('/messages/:id', { preHandler: authenticate }, async (req, reply) => {
    if (!z.string().uuid().safeParse(req.params.id).success) return reply.code(422).send({ code: 'GEN_001', message: 'Validation error' })
    const who = await ChatService.speaker(req.authUser.userId)
    const me = await prisma.character.findUnique({ where: { id: who.characterId }, select: { isModerator: true } })
    if (!me?.isModerator) return reply.code(403).send({ code: 'AUTH_006', message: 'Удалять сообщения может только модератор' })
    return reply.send({ removed: await ChatService.remove(req.params.id, `moderator:${who.characterId}`) })
  })

  fastify.post<{ Params: { channel: string }; Body: { scope?: string; to?: string; body: string } }>(
    '/:channel',
    { preHandler: authenticate },
    async (req, reply) => {
      const channel = Channel.safeParse(req.params.channel.toUpperCase())
      const parsed = Body.safeParse(req.body)
      if (!channel.success || !parsed.success) {
        return reply.code(422).send({ code: 'GEN_001', message: 'Validation error' })
      }
      const who = await ChatService.speaker(req.authUser.userId)
      const result = await ChatService.send(who, channel.data, parsed.data.scope, parsed.data.body, new Date(), parsed.data.to)
      if (!result.ok) {
        // 429, а не 400: это темп, а не испорченный запрос, и клиент
        // должен просто подождать и повторить.
        return reply.code(429).send({ code: 'CHAT_001', message: explain(result.reason), reason: result.reason })
      }
      await ChatService.touch(who.characterId)
      // В комнату — всем, кто её слушает, включая самого автора: так
      // у него и у остальных лента складывается в одном порядке.
      if (channel.data === 'PRIVATE') {
        // Личное — только автору (на всех его вкладках) и получателям.
        for (const line of result.lines) {
          publish(privateRoom(who.characterId), 'chat:message', line)
          if (line.recipientId) publish(privateRoom(line.recipientId), 'chat:message', line)
          // Пуш на телефон (заказчик 06.11: «по умолчанию ЛС и системные»).
          if (line.recipientId) pushLater(line.recipientId, { title: `Личное от ${line.nickname}`, body: line.body, url: '/', kind: 'private' })
        }
      } else {
        publish(chatRoom(channel.data, result.line.scope), 'chat:message', result.line)
        // №191: «Ник, …» в общем чате — пуш тому, кого окликнули, если он не в сети.
        if (channel.data === 'GLOBAL') void pushGlobalMentions(result.line).catch(() => undefined)
      }
      return reply.code(201).send({ ...result.line, lines: result.lines })
    },
  )
}
