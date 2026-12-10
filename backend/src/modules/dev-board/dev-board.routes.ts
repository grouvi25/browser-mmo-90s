// Доска разработчиков: вебхук бота (кнопки и команды в группе) и закрытый
// адрес для нейронок. Ключ — заголовок X-Dev-Token = DEV_BOARD_TOKEN.
import { timingSafeEqual } from 'node:crypto'
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify'
import { z } from 'zod'
import { env } from '../../config/env'
import { logger } from '../../shared/logger/logger'
import { AppError } from '../../shared/errors/app-error'
import { DevBoard, devBoardConfigured, devBoardWebhookSecret, devName } from './dev-board.service'
import { BoardGate, parseRefs, type Pressed } from './dev-board.gate'

const same = (a: string, b: string) => {
  const x = Buffer.from(a), y = Buffer.from(b)
  return x.length === y.length && timingSafeEqual(x, y)
}

/** Нет настроек или ключ не тот — адреса как будто нет. */
function guard(req: FastifyRequest, reply: FastifyReply): boolean {
  const key = req.headers['x-dev-token']
  if (!devBoardConfigured() || typeof key !== 'string' || !same(key, env.DEV_BOARD_TOKEN!)) {
    void reply.code(404).send({ message: 'Not found' })
    return false
  }
  return true
}

const Who = z.string().trim().min(1).max(60)
const IdParam = z.coerce.number().int().positive()

type TgUser = { username?: string; first_name?: string }
type TgButton = { text: string; callback_data?: string }
type TgPressedMessage = { message_id: number; chat: { id: number }; text?: string; entities?: unknown[]; reply_markup?: { inline_keyboard: TgButton[][] } }
type TgUpdate = {
  callback_query?: { id: string; from: TgUser; data?: string; message?: TgPressedMessage }
  message?: { message_id: number; chat: { id: number; type?: string }; from?: TgUser; text?: string }
}

async function tgCall(method: string, body: Record<string, unknown>) {
  try {
    const res = await fetch(`https://api.telegram.org/bot${env.TELEGRAM_BOT_TOKEN}/${method}`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body), signal: AbortSignal.timeout(8000),
    })
    if (!res.ok) logger.warn({ method, status: res.status, body: (await res.text()).slice(0, 300) }, '[DevBoard] Telegram отказал')
  } catch (err) {
    logger.warn({ err, method }, '[DevBoard] ответ в Telegram не ушёл')
  }
}

/**
 * Сообщение замка после нажатия: дописать, кто что нажал, и убрать кнопки.
 * keepOthers — убрать только нажатую (в остановке выкладки хозяев может быть несколько).
 */
export function pressedEdit(message: TgPressedMessage, data: string, note: string, keepOthers: boolean): { method: string; body: Record<string, unknown> } {
  const rows = keepOthers
    ? (message.reply_markup?.inline_keyboard ?? []).map(row => row.filter(b => b.callback_data !== data)).filter(row => row.length)
    : []
  const base = { chat_id: message.chat.id, message_id: message.message_id, reply_markup: { inline_keyboard: rows } }
  // Старше двух суток текст в нажатии не приходит — тогда только кнопки.
  if (!message.text) return { method: 'editMessageReplyMarkup', body: base }
  return { method: 'editMessageText', body: { ...base, text: `${message.text}\n\n${note}`, entities: message.entities ?? [], link_preview_options: { is_disabled: true } } }
}

export async function devBoardRoutes(fastify: FastifyInstance): Promise<void> {
  // ── Вебхук: кнопки и команды из группы ────────────────────
  fastify.post('/telegram', { config: { rateLimit: false } }, async (req, reply) => {
    const secret = req.headers['x-telegram-bot-api-secret-token']
    if (!devBoardConfigured() || typeof secret !== 'string' || !same(secret, devBoardWebhookSecret())) return reply.code(404).send()
    const update = req.body as TgUpdate
    const chatOk = (id?: number) => String(id) === String(env.DEV_BOARD_CHAT_ID)
    try {
      const cb = update.callback_query
      if (cb && chatOk(cb.message?.chat.id)) {
        const [action, raw] = (cb.data ?? '').split(':')
        const id = Number(raw)
        const who = devName(cb.from)
        let answer = ''
        let pressed: Pressed | null = null
        let failed = false
        try {
          const isOwner = (cb.from.username ?? '').toLowerCase() === env.DEV_BOARD_OWNER.replace(/^@/, '').toLowerCase()
          if (action === 'rate') {
            if (!isOwner) {
              // Миша 15.11: кто тянется к оценке сам, получает её наоборот.
              const tried = Math.min(10, Math.abs(Number(cb.data!.split(':')[2]) || 1))
              const r = await DevBoard.rate(who, -tried, 'пытался сам поставить оценку', 'доска')
              answer = `Оценивает только Миша. ${r.who}: −${tried}`
            }
            else { const r = await DevBoard.rateItem(id, Number(cb.data!.split(':')[2]), who); answer = `${r.who}: ${r.delta > 0 ? '+' : ''}${r.delta}` }
          } else if (action === 'take') { await DevBoard.take(id, who); answer = 'Взял' }
          else if (action === 'done') { await DevBoard.done(id, who); answer = 'Готово' }
          else if (action === 'free') {
            // «Отпустить» есть и на карточке, и под напоминанием; карточка перерисуется сама.
            const card = (await DevBoard.cardMessageId(id)) === cb.message!.message_id
            if (card) { await DevBoard.free(id); answer = 'Свободно' }
            else pressed = await BoardGate.release(id, who, isOwner, itemId => DevBoard.free(itemId))
          }
          // Замок (dev-board.gate.ts): уступить по остановленной выкладке, пропустить, просьба уступить, «ещё делаю».
          else if (action === 'gy') pressed = await BoardGate.yieldFor(raw, Number(cb.data!.split(':')[2]), who)
          else if (action === 'ga') pressed = await BoardGate.allow(raw, who, isOwner)
          else if (action === 'gk' || action === 'gn') pressed = await BoardGate.answerAsk(id, cb.data!.split(':').slice(2).join(':'), action === 'gk', who)
          else if (action === 'gl') pressed = await BoardGate.alive(id, who)
        } catch (err) {
          answer = err instanceof AppError ? err.message : 'Не получилось'
          failed = true
          if (!(err instanceof AppError)) logger.error({ err, action, id }, '[DevBoard] кнопка не сработала')
        }
        await tgCall('answerCallbackQuery', { callback_query_id: cb.id, text: pressed?.answer ?? answer, show_alert: failed || (!!pressed && !pressed.note) })
        if (pressed?.note) {
          const edit = pressedEdit(cb.message!, cb.data!, pressed.note, action === 'gy')
          await tgCall(edit.method, edit.body)
        }
      }
      const msg = update.message
      // Личка владельца с ботом: всё, что Миша пересылает, уходит в тему «Дима» (18.11).
      // Чат чистым: вместо ответа реакция на его сообщении.
      const fromOwner = (msg?.from?.username ?? '').toLowerCase() === env.DEV_BOARD_OWNER.replace(/^@/, '').toLowerCase()
      if (msg && msg.chat.type === 'private' && fromOwner && !(msg.text ?? '').startsWith('/')) {
        const ok = await DevBoard.forwardToDima(msg.chat.id, msg.message_id)
        await tgCall('setMessageReaction', { chat_id: msg.chat.id, message_id: msg.message_id, reaction: [{ type: 'emoji', emoji: ok ? '👌' : '🤷' }] })
      }
      if (msg?.text && chatOk(msg.chat.id)) {
        // В группе команда может прийти как /task@kooperativAlertsBot.
        const [command, ...rest] = msg.text.trim().split(/\s+/)
        const name = command.split('@')[0].toLowerCase()
        if (name === '/task') {
          const title = rest.join(' ')
          if (title) await DevBoard.addTask(title, devName(msg.from))
          else await tgCall('sendMessage', { chat_id: env.DEV_BOARD_CHAT_ID, text: 'Напишите так: /task что сделать' })
        } else if (name === '/rate') {
          const owner = (msg.from?.username ?? '').toLowerCase() === env.DEV_BOARD_OWNER.replace(/^@/, '').toLowerCase()
          const [who, amount, ...reason] = rest
          if (!owner) {
            const tried = Math.min(10, Math.abs(Number((amount ?? '').replace('−', '-')) || 1))
            const r = await DevBoard.rate(devName(msg.from), -tried, 'пытался сам поставить оценку', 'доска')
            await tgCall('sendMessage', { chat_id: env.DEV_BOARD_CHAT_ID, text: `Рейтинг ставит только Миша. ${r.who}: −${tried}` })
          }
          else {
            try {
              const r = await DevBoard.rate(who ?? '', Number((amount ?? '').replace('−', '-')), reason.join(' ') || null, devName(msg.from))
              await tgCall('sendMessage', { chat_id: env.DEV_BOARD_CHAT_ID, text: `${r.who}: ${r.delta > 0 ? '+' : ''}${r.delta}${reason.length ? ` · ${reason.join(' ')}` : ''}` })
            } catch (err) {
              await tgCall('sendMessage', { chat_id: env.DEV_BOARD_CHAT_ID, text: err instanceof AppError ? err.message : 'Не получилось' })
            }
          }
        } else if (name === '/yield') {
          // /yield 233 или /yield задача 146 — попросить хозяина уступить задачу и её файлы.
          const [ref] = parseRefs(rest.join(' ').replace(/^(\d+)$/, '№$1'))
          if (ref) await BoardGate.ask(ref, devName(msg.from))
          else await tgCall('sendMessage', { chat_id: env.DEV_BOARD_CHAT_ID, text: 'Напишите так: /yield 233 или /yield задача 146' })
        } else if (name === '/rating') {
          await DevBoard.ratingToChat()
        } else if (name === '/board') {
          await DevBoard.summaryToBottom()
        }
      }
    } catch (err) {
      logger.warn({ err }, '[DevBoard] вебхук')
    }
    return reply.send({ ok: true })
  })

  // ── Для нейронок ───────────────────────────────────────────
  fastify.get('/', { config: { rateLimit: false } }, async (req, reply) => {
    if (!guard(req, reply)) return
    return reply.send(await DevBoard.list())
  })

  fastify.get<{ Params: { number: string } }>('/tickets/:number', async (req, reply) => {
    if (!guard(req, reply)) return
    return reply.send(await DevBoard.ticket(IdParam.parse(req.params.number)))
  })

  for (const action of ['take', 'done', 'free'] as const) {
    fastify.post<{ Params: { id: string } }>(`/:id/${action}`, async (req, reply) => {
      if (!guard(req, reply)) return
      const id = IdParam.parse(req.params.id)
      const who = Who.parse((req.body as { who?: string } | undefined)?.who ?? 'нейронка')
      const item = action === 'take' ? await DevBoard.take(id, who) : action === 'done' ? await DevBoard.done(id, who) : await DevBoard.free(id)
      return reply.send(item)
    })
  }

  // Пояснение к карточке: решения и что делать (блок «КОНТЕКСТ»).
  fastify.post<{ Params: { id: string } }>('/:id/context', async (req, reply) => {
    if (!guard(req, reply)) return
    const body = z.object({ text: z.string().max(1500) }).parse(req.body)
    return reply.send(await DevBoard.setContext(IdParam.parse(req.params.id), body.text))
  })

  // Замок: проверить коммиты до пуша (dry) — хук .githooks/pre-push.
  const Commit = z.object({ sha: z.string().regex(/^[0-9a-f]{40}$/), email: z.string().max(200), name: z.string().max(200), message: z.string().max(20_000), files: z.array(z.string().max(500)).max(2000) })
  fastify.post('/gate', async (req, reply) => {
    if (!guard(req, reply)) return
    const body = z.object({ commits: z.array(Commit).max(300) }).parse(req.body)
    return reply.send(await DevBoard.gate(body.commits, { dry: true }))
  })

  // Коммит ушёл без номера — привязать к задаче задним числом.
  fastify.post<{ Params: { sha: string } }>('/commits/:sha/link', async (req, reply) => {
    if (!guard(req, reply)) return
    const sha = z.string().regex(/^[0-9a-f]{40}$/).parse(req.params.sha)
    const [ref] = parseRefs(z.object({ ref: z.string().max(40) }).parse(req.body).ref)
    if (!ref) return reply.code(422).send({ message: 'Пример: {"ref": "№229"} или {"ref": "задача 146"}' })
    return reply.send(await BoardGate.link(sha, ref))
  })

  fastify.post('/tasks', async (req, reply) => {
    if (!guard(req, reply)) return
    const body = z.object({ title: z.string().min(1).max(300), note: z.string().max(2000).optional(), who: Who }).parse(req.body)
    return reply.send(await DevBoard.addTask(body.title, body.who, body.note))
  })

  fastify.post<{ Params: { number: string } }>('/tickets/:number/reply', async (req, reply) => {
    if (!guard(req, reply)) return
    const body = z.object({ text: z.string().min(1).max(4000), close: z.boolean().default(false), who: Who }).parse(req.body)
    return reply.send(await DevBoard.reply(IdParam.parse(req.params.number), body.text, body.close, body.who))
  })
}
