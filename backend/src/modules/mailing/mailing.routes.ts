import type { FastifyInstance, FastifyReply } from 'fastify'
import { unsubscribe, validUnsubscribe } from './mailing.service'

const page = (title: string, body: string) => `<!doctype html>
<html lang="ru"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="robots" content="noindex"><title>${title}</title></head>
<body style="margin:0;padding:40px 16px;background:#d9c9ae;font:16px/1.55 'Courier New',Courier,monospace;color:#2a211a;">
<main style="max-width:460px;margin:0 auto;padding:26px;background:#f3e8d6;border:1px solid #b9a382;">
<h1 style="margin:0 0 14px;font-size:22px;line-height:1.3;">${title}</h1>${body}
</main></body></html>`
const html = (reply: FastifyReply, code: number, text: string) => reply.code(code).type('text/html; charset=utf-8').send(text)
const BROKEN = page('Ссылка не подошла', '<p>Откройте её из письма целиком. Не получится, напишите на unlockmosk@yandex.ru, и мы отпишем вас сами.</p>')

/**
 * Отказ от писем — /api/mail/unsubscribe, без входа в игру. Открытие ссылки
 * только спрашивает: почтовые сервисы сами ходят по ссылкам из писем и
 * отписали бы всех. Кнопка «Отписаться» в Gmail и Mail.ru шлёт POST сразу.
 */
export async function mailingRoutes(fastify: FastifyInstance) {
  fastify.addContentTypeParser('application/x-www-form-urlencoded', { parseAs: 'string' }, (_req, body, done) => done(null, body))
  const limit = { config: { rateLimit: { max: 30, timeWindow: '1 minute' } } }

  fastify.get<{ Querystring: { u?: string; k?: string } }>('/unsubscribe', limit, async (req, reply) => {
    if (!validUnsubscribe(req.query.u, req.query.k)) return html(reply, 400, BROKEN)
    return html(reply, 200, page('Отписаться от писем?', `<p>Новости игры больше приходить не будут. Письма о входе и пароле останутся.</p>
<form method="post"><button type="submit" style="padding:12px 22px;border:2px solid #2a211a;background:#9b1c1c;color:#fffaf0;font:inherit;font-weight:bold;cursor:pointer;">Отписаться</button></form>`))
  })

  fastify.post<{ Querystring: { u?: string; k?: string } }>('/unsubscribe', limit, async (req, reply) => {
    const { u, k } = req.query
    if (!validUnsubscribe(u, k)) return html(reply, 400, BROKEN)
    await unsubscribe(u, req.ip, req.headers['user-agent'])
    return html(reply, 200, page('Вы отписались', '<p>Новости игры на почту больше не придут. Играть это не мешает.</p><p><a href="/" style="color:#9b1c1c;">Вернуться в игру</a></p>'))
  })
}
