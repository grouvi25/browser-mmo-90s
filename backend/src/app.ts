import Fastify from 'fastify'
import { ZodError } from 'zod'
import { cityRoutes, cityAdminRoutes } from './modules/city/city.routes'
import type { FastifyError, FastifyInstance } from 'fastify'
import fastifyJwt from '@fastify/jwt'
import fastifyCors from '@fastify/cors'
import fastifyHelmet from '@fastify/helmet'
import fastifyRateLimit from '@fastify/rate-limit'
import { createAdapter } from '@socket.io/redis-adapter'
import { Server as SocketIO, type Socket } from 'socket.io'
import { getRedis, getRedisSub } from './shared/db/redis'
import { prisma } from './shared/db/prisma'
import { isSessionValid } from './shared/security/jwt'
import { AppConfig } from './config/app.config'
import { AuthConfig } from './config/auth.config'
import { AppError } from './shared/errors/app-error'
import { logger } from './shared/logger/logger'
import { checkReadiness } from './shared/health/readiness'
import { setRealtimeServer } from './shared/realtime/io'
import { ChatService, PRESENCE_HEARTBEAT_MS } from './modules/chat/chat.service'
import { registerNoticeHook } from './modules/chat/notices.hook'
import { chatRoom, privateRoom, DISTRICTS } from './modules/chat/chat.formulas'

import { authRoutes } from './modules/auth/auth.routes'
import { mailingRoutes } from './modules/mailing/mailing.routes'
import { charactersRoutes } from './modules/characters/characters.routes'
import { forumRoutes } from './modules/forum/forum.routes'
import { inventoryRoutes } from './modules/inventory/inventory.routes'
import { governmentShopRoutes } from './modules/government-shop/government-shop.routes'
import { battlesRoutes } from './modules/battles/battles.routes'
import { ambushRoutes, hospitalRoutes } from './modules/battles/hospital.routes'
import { repairRoutes } from './modules/repair/repair.routes'
import { adminBasicRoutes } from './modules/admin-basic/admin-basic.routes'
import { adminStrategyRoutes } from './modules/admin-strategy/admin-strategy.routes'
import { adminActionsRoutes } from './modules/admin-actions/admin-actions.routes'
import { adminAuthRoutes } from './modules/admin-auth/admin-auth.routes'
import { adminBalanceRoutes } from './modules/admin-balance/admin-balance.routes'
import { resourcesRoutes } from './modules/resources/resources.routes'
import { workRoutes } from './modules/work/work.routes'
import { privateShopsRoutes } from './modules/private-shops/private-shops.routes'
import { marketRoutes } from './modules/market/market.routes'
import { upgradesRoutes } from './modules/upgrades/upgrades.routes'
import { productionRoutes } from './modules/production/production.routes'
import { farmRoutes } from './modules/farm/farm.routes'
import { barsRoutes } from './modules/bars/bars.routes'
import { chatRoutes } from './modules/chat/chat.routes'
import { announcementsRoutes } from './modules/announcements/announcements.routes'
import { contentRoutes, contentAdminRoutes } from './modules/content/content.routes'
import { libraryRoutes } from './modules/library/library.routes'
import { clansRoutes } from './modules/clans/clans.routes'
import { territoriesRoutes, clanTerritoriesRoutes, objectWarRoutes } from './modules/territories/territories.routes'
import { premiumRoutes, helpersRoutes } from './modules/premium/premium.routes'
import { dollarsRoutes } from './modules/dollars/dollars.routes'
import { referralRoutes } from './modules/referral/referral.routes'
import { dailyTicketRoutes } from './modules/tickets/daily-ticket.routes'
import { dumpRoutes } from './modules/dump/dump.routes'
import { outskirtsRoutes } from './modules/outskirts/outskirts.routes'
import { registerOutskirtsSocket } from './modules/outskirts/outskirts.socket'
import { paymentsRoutes } from './modules/payments/payments.routes'
import { housingRoutes } from './modules/housing/housing.routes'
import { adminSupportRoutes, supportRoutes } from './modules/support/support.routes'
import { devBoardRoutes } from './modules/dev-board/dev-board.routes'
import { pushRoutes } from './modules/push/push.routes'
import { siteRoutes, adminSiteRoutes } from './modules/site/site.routes'
import { staffRoutes } from './modules/staff/staff.routes'
import { stage3AcceptanceRoutes } from './modules/stage3-acceptance/stage3-acceptance.routes'
import { balanceSandboxRoutes } from './modules/balance-sandbox/balance-sandbox.routes'

export async function buildApp() {
  const fastify = Fastify({
    logger: false,
    // Доверяем заголовку X-Forwarded-For только от своих прокси: nginx на
    // хосте (127.0.0.1) и шлюз докера (частные сети). Раньше стояло
    // trustProxy: true — Fastify брал самый левый адрес цепочки, а его
    // присылает клиент: подставив «X-Forwarded-For: 1.2.3.4», бот обнулял
    // любой предел по IP — регистрации, входа, подбора пароля (28.10).
    trustProxy: ['127.0.0.1', '::1', '10.0.0.0/8', '172.16.0.0/12', '192.168.0.0/16'],
    // Игровые запросы — сотни байт; мегабайтный JSON по умолчанию лишь
    // даёт забить разбор. Скриншот в поддержку задаёт свой предел.
    bodyLimit: 128 * 1024,
  })

  await fastify.register(fastifyHelmet)

  await fastify.register(fastifyCors, {
    origin: AppConfig.server.corsOrigin,
    credentials: true,
    // По умолчанию @fastify/cors отдаёт браузеру только GET, HEAD и POST,
    // и предполётный запрос на PATCH или DELETE отклоняется ещё до ручки —
    // на клиенте это выглядит как «Failed to fetch» без единой строчки в
    // логах сервера. Игровые ручки этими методами не пользовались, а
    // админские правки (коэффициент, предмет) — как раз PATCH и DELETE.
    methods: ['GET', 'HEAD', 'POST', 'PATCH', 'PUT', 'DELETE', 'OPTIONS'],
  })

  await fastify.register(fastifyRateLimit, {
    global: true,
    max: 3600,
    timeWindow: '1 minute',
    redis: getRedis(),
    // req.ip is calculated by Fastify using the trusted proxy chain. Do not
    // consume client-controlled forwarding headers directly here.
    keyGenerator: (req) => req.ip,
    // statusCode обязателен: без него ответ лимита уходил в общий
    // обработчик как неизвестная ошибка, и игрок видел «Internal server
    // error» (500) вместо просьбы подождать.
    errorResponseBuilder: (_req, context) => ({
      statusCode: context.statusCode ?? 429,
      code: 'GEN_004',
      message: 'Слишком много запросов, подождите немного',
    }),
  })

  // Уведомления в чате по каждому действию игрока.
  registerNoticeHook(fastify)

  await fastify.register(fastifyJwt, {
    secret: AuthConfig.jwt.secret,
  })

  fastify.addContentTypeParser('application/json', { parseAs: 'string' }, (_req, body, done) => {
    if (!body || (body as string).trim() === '') return done(null, {})
    try {
      done(null, JSON.parse(body as string))
    } catch (err: unknown) {
      const e = err as Error & { statusCode?: number }
      e.statusCode = 400
      done(e, undefined)
    }
  })

  fastify.setErrorHandler((err: FastifyError & { details?: unknown }, _req, reply) => {
    if (err instanceof ZodError) return reply.code(422).send({ code: 'GEN_001', message: 'Некорректные параметры', details: err.flatten() })
    if (err instanceof AppError) {
      return reply.code(err.statusCode).send({
        code: err.code,
        message: err.message,
        details: err.details,
      })
    }
    if (err.statusCode === 429 || (err as { code?: unknown }).code === 'GEN_004') {
      return reply.code(429).send({ code: 'GEN_004', message: 'Слишком много запросов, подождите немного' })
    }
    const databaseCode = typeof (err as { code?: unknown }).code === 'string'
      ? (err as { code: string }).code
      : undefined
    logger.error({ err, databaseCode }, 'Unhandled error')
    return reply.code(500).send({
      code: 'GEN_003',
      message: 'Internal server error',
      ...(databaseCode ? { details: { databaseCode } } : {}),
    })
  })

  fastify.get('/health', { config: { rateLimit: false } }, async () => ({
    status: 'ok',
    ts: new Date().toISOString(),
  }))

  fastify.get('/ready', { config: { rateLimit: false } }, async (_req, reply) => {
    const readiness = await checkReadiness(
      () => prisma.$queryRaw`SELECT 1`,
      () => getRedis().ping(),
    )
    return reply.code(readiness.status === 'ready' ? 200 : 503).send(readiness)
  })

  await fastify.register(authRoutes,           { prefix: '/api/auth' })
  await fastify.register(charactersRoutes,     { prefix: '/api/characters' })
  await fastify.register(inventoryRoutes,      { prefix: '/api/inventory' })
  await fastify.register(cityRoutes, { prefix: '/api/city' })
  await fastify.register(housingRoutes, { prefix: '/api/housing' })
  await fastify.register(supportRoutes, { prefix: '/api/support' })
  await fastify.register(pushRoutes, { prefix: '/api/push' })
  await fastify.register(siteRoutes, { prefix: '/api/site' })
  await fastify.register(mailingRoutes, { prefix: '/api/mail' })
  await fastify.register(cityAdminRoutes, { prefix: '/api/admin/city' })
  await fastify.register(governmentShopRoutes, { prefix: '/api/shops/government' })
  await fastify.register(battlesRoutes,        { prefix: '/api/battles' })
  await fastify.register(hospitalRoutes,       { prefix: '/api/hospital' })
  await fastify.register(ambushRoutes,         { prefix: '/api/ambush' })
  await fastify.register(repairRoutes,         { prefix: '/api/repair' })
  await fastify.register(resourcesRoutes,      { prefix: '/api/resources' })
  await fastify.register(workRoutes,           { prefix: '/api/work' })
  await fastify.register(productionRoutes,     { prefix: '/api/production' })
  await fastify.register(farmRoutes,           { prefix: '/api/farm' })
  await fastify.register(barsRoutes,           { prefix: '/api/bars' })
  await fastify.register(chatRoutes,           { prefix: '/api/chat' })
  await fastify.register(announcementsRoutes,  { prefix: '/api/announcements' })
  await fastify.register(contentRoutes,        { prefix: '/api/content' })
  await fastify.register(libraryRoutes,        { prefix: '/api/library' })
  await fastify.register(clansRoutes,          { prefix: '/api/clans' })
  // Территории клана — под тем же префиксом, что и сам клан:
  // адрес /api/clans/:id/territories задан в STAGE4_API 1.3.
  await fastify.register(clanTerritoriesRoutes, { prefix: '/api/clans' })
  await fastify.register(territoriesRoutes,   { prefix: '/api/territories' })
  await fastify.register(forumRoutes,         { prefix: '/api/forum' })
  // Атаки на объекты и перевод в клан — рядом с остальными
  // операциями над объектами Этапа 3.
  await fastify.register(objectWarRoutes,     { prefix: '/api/objects' })
  await fastify.register(premiumRoutes,       { prefix: '/api/premium' })
  await fastify.register(dollarsRoutes,       { prefix: '/api/dollars' })
  await fastify.register(referralRoutes,      { prefix: '/api/referral' })
  await fastify.register(dailyTicketRoutes,   { prefix: '/api/tickets' })
  await fastify.register(dumpRoutes,          { prefix: '/api/dump' })
  await fastify.register(outskirtsRoutes,     { prefix: '/api/outskirts' })
  await fastify.register(paymentsRoutes,      { prefix: '/api/payments' })
  await fastify.register(helpersRoutes,       { prefix: '/api/helpers' })
  await fastify.register(stage3AcceptanceRoutes,{ prefix: '/api/stage3/acceptance' })
  await fastify.register(balanceSandboxRoutes, { prefix: '/api/balance-sandbox' })
  await fastify.register(privateShopsRoutes,   { prefix: '/api/private-shops' })
  await fastify.register(marketRoutes,         { prefix: '/api/market' })
  await fastify.register(upgradesRoutes,       { prefix: '/api/upgrades' })
  await fastify.register(adminAuthRoutes,      { prefix: '/api/admin/auth' })
  await fastify.register(adminBasicRoutes,     { prefix: '/api/admin' })
  await fastify.register(contentAdminRoutes,   { prefix: '/api/admin' })
  await fastify.register(adminStrategyRoutes, { prefix: '/api/admin' })
  await fastify.register(adminActionsRoutes,  { prefix: '/api/admin' })
  await fastify.register(adminBalanceRoutes,  { prefix: '/api/admin' })
  await fastify.register(adminSupportRoutes,  { prefix: '/api/admin/support' })
  await fastify.register(devBoardRoutes,      { prefix: '/api/dev-board' })
  await fastify.register(adminSiteRoutes,     { prefix: '/api/admin/site' })
  await fastify.register(staffRoutes,         { prefix: '/api/admin/staff' })

  return fastify
}

function socketBearerToken(socket: Socket): string | null {
  const authToken = socket.handshake.auth?.token
  if (typeof authToken === 'string' && authToken.length > 0) return authToken

  const authorization = socket.handshake.headers.authorization
  if (typeof authorization === 'string' && authorization.startsWith('Bearer ')) {
    return authorization.slice('Bearer '.length)
  }
  return null
}

/** Не больше 20 событий за секунду с одного соединения. */
const SOCKET_EVENT_WINDOW_MS = 1000
const SOCKET_EVENT_LIMIT = 20

export async function setupSocketIO(app: FastifyInstance) {
  const io = new SocketIO(app.server, {
    cors: { origin: AppConfig.server.corsOrigin, credentials: true },
    transports: ['websocket', 'polling'],
    // Клиент шлёт только идентификаторы боя и района — сотни байт.
    // Мегабайт по умолчанию лишь даёт забить разбор большим сообщением.
    maxHttpBufferSize: 16 * 1024,
  })

  const pubClient = getRedis()
  const subClient = getRedisSub()
  io.adapter(createAdapter(pubClient, subClient))
  logger.info('[Socket.io] Redis adapter attached')

  io.use(async (socket, next) => {
    try {
      const token = socketBearerToken(socket)
      if (!token) return next(new Error('Unauthorized'))

      const payload = app.jwt.verify<{ sub: string; jti: string }>(token)
      if (!payload.sub || !payload.jti || !(await isSessionValid(payload.jti))) {
        return next(new Error('Unauthorized'))
      }

      socket.data.userId = payload.sub
      socket.data.jti = payload.jti
      next()
    } catch {
      next(new Error('Unauthorized'))
    }
  })

  io.on('connection', (socket) => {
    // Предел событий на соединение (28.10): каждое join:battle — запрос в
    // базу, и скрипт, сыплющий их тысячами в секунду, грузил бы её из
    // обычного клиента. Живой игрок шлёт единицы событий в минуту.
    let windowStart = Date.now()
    let events = 0
    socket.use((_packet, next) => {
      const now = Date.now()
      if (now - windowStart >= SOCKET_EVENT_WINDOW_MS) { windowStart = now; events = 0 }
      events += 1
      if (events > SOCKET_EVENT_LIMIT) {
        logger.warn({ userId: socket.data.userId, events }, '[Socket.io] Поток событий — соединение закрыто')
        socket.disconnect(true)
        return
      }
      next()
    })

    // Пригород: ходьба по карте вживую (Дима 08.12).
    registerOutskirtsSocket(socket)

    socket.on('join:battle', async (battleId: unknown, acknowledge?: (result: { ok: boolean; error?: string }) => void) => {
      try {
        if (typeof battleId !== 'string' || !/^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(battleId)) {
          acknowledge?.({ ok: false, error: 'Invalid battle id' })
          return
        }

        const participant = await prisma.battleParticipant.findFirst({
          where: {
            battleId,
            character: { userId: socket.data.userId as string },
          },
          select: { id: true },
        })
        if (!participant) {
          acknowledge?.({ ok: false, error: 'Not a battle participant' })
          return
        }

        await socket.join(`battle:${battleId}`)
        acknowledge?.({ ok: true })
      } catch (err) {
        logger.warn({ err, battleId, userId: socket.data.userId }, 'Socket battle join rejected')
        acknowledge?.({ ok: false, error: 'Unable to join battle' })
      }
    })

    // ── Эфир ──────────────────────────────────────────────
    // Общий канал и канал своего клана подключаются сразу: их состав
    // от перемещений игрока не зависит. Район меняется при ходьбе по
    // городу, поэтому его комнату переключает клиент отдельно.
    void (async () => {
      try {
        const who = await ChatService.speaker(socket.data.userId as string)
        socket.data.characterId = who.characterId
        await ChatService.touch(who.characterId)
        // Пока вкладка открыта, игрок в сети, даже если ничего не нажимает.
        const beat = setInterval(() => { void ChatService.touch(who.characterId).catch(() => undefined) }, PRESENCE_HEARTBEAT_MS)
        beat.unref?.()
        // Ушёл — в списке ещё час от последнего пульса (Дима 01.12).
        socket.once('disconnect', () => clearInterval(beat))
        // Сокет мог закрыться, пока мы ждали базу: тогда пульс не нужен.
        if (socket.disconnected) { clearInterval(beat); return }
        await socket.join(chatRoom('GLOBAL', ''))
        await socket.join(privateRoom(who.characterId))
        if (who.clanId) await socket.join(chatRoom('CLAN', who.clanId))
      } catch (err) {
        // Персонажа может не быть — аккаунт создан, герой ещё нет.
        // Это не повод рвать соединение: бой и служебные события живут
        // своей жизнью, просто эфир такому гостю не подключаем.
        logger.debug({ err, userId: socket.data.userId }, 'Socket chat rooms skipped')
      }
    })()

    socket.on('chat:district', async (district: unknown, acknowledge?: (r: { ok: boolean }) => void) => {
      if (typeof district !== 'string' || !(DISTRICTS as readonly string[]).includes(district)) {
        acknowledge?.({ ok: false })
        return
      }
      // Район ровно один: перед входом в новый выходим из прежних,
      // иначе игрок копил бы комнаты и слышал весь город сразу.
      for (const room of socket.rooms) {
        if (room.startsWith('chat:DISTRICT:')) await socket.leave(room)
      }
      await socket.join(chatRoom('DISTRICT', district))
      const characterId = socket.data.characterId as string | undefined
      if (characterId) await ChatService.touch(characterId)
      acknowledge?.({ ok: true })
    })

    // Отключение сокета снимает ник не сразу, а через PRESENCE_GRACE_MS:
    // перезагрузка страницы или переход на телефоне не мигают списком (правка 22.10),
    // а закрывший игру пропадает из онлайна почти сразу (30.11, раньше висел час).
  })

  setRealtimeServer(io)
  return io
}
