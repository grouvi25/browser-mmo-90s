// =============================================================
// Эфир: чтение ленты и приём реплик.
//
// Право на канал проверяется здесь, а не в маршруте, потому что
// правило одно и то же и для HTTP, и для сокета: район — открыт всем,
// клан — только своим, общий — открыт всем. Комнату клана клиент не
// называет: её берут из членства, поэтому в чужой клан не написать
// даже подделав запрос.
// =============================================================
import type { ChatChannel } from '@prisma/client'
import { prisma } from '../../shared/db/prisma'
import { createHash } from 'crypto'
import { ChatRedis, getRedis } from '../../shared/db/redis'
import { AppError } from '../../shared/errors/app-error'
import { ErrorCode } from '../../shared/errors/error-codes'
import { FLOOD, MAX_BODY, chatDayStart, chatRoom, floodKeys, normalizeBody, privateRoom, scopeFor, type Rejection } from './chat.formulas'
import { publish } from '../../shared/realtime/io'
import { SupportService } from '../support/support.service'
import { onlineResidents } from './online-residents'
import { ambushRefusal } from '../battles/ambush-rules'

/**
 * Сколько ник держится в списке онлайн после последнего действия игрока.
 * Правка заказчика 22.10: «чтобы через минуту не пропадали ники, пока
 * можно час поставить» — было две минуты, и закрытая вкладка снимала ник сразу.
 */
/**
 * В списке онлайна — кто был в игре за последний час (Дима 01.12: «надо,
 * чтобы час ещё персонаж висел в игре»; 30.11 пробовали убирать через 20 с —
 * список пустел). Пока игра открыта, сервер раз в PRESENCE_HEARTBEAT_MS
 * подтверждает присутствие: кто сейчас в игре, тот выше, а час считается
 * с момента, когда игрок действительно ушёл.
 */
export const PRESENCE_TTL_SEC = 3600
export const PRESENCE_HEARTBEAT_MS = 60_000
const ONLINE_LIMIT = 100
// Metallica 15.11: за 50 сообщений чат не листался дальше пары часов.
// Обычное обновление — последние 50, «Показать раньше» берёт весь день:
// в общем канале бывает под 500 реплик за день, отсюда предел 1000.
const HISTORY_LIMIT = 50
const HISTORY_MAX = 1000

export interface ChatLine {
  id: string
  channel: ChatChannel
  scope: string
  authorId: string
  nickname: string
  level: number
  body: string
  createdAt: Date
  /** Только у личных сообщений: кому написано. */
  recipientId?: string | null
  recipientNickname?: string | null
  /** Автор поправил реплику (№57). Исходный текст игрокам не отдаём. */
  editedAt?: Date | null
}

/** Сколько минут после отправки реплику можно поправить. */
export const CHAT_EDIT_MINUTES = 15

const LINE_SELECT = {
  id: true, channel: true, scope: true, authorId: true, recipientId: true, body: true, createdAt: true, editedAt: true,
  author: { select: { nickname: true, battleLevel: true } },
} as const

interface Speaker {
  characterId: string
  userId: string
  clanId: string | null
  mutedUntil: Date | null
}

function toLine(row: {
  id: string; channel: ChatChannel; scope: string; authorId: string; recipientId: string | null; body: string; createdAt: Date
  editedAt?: Date | null
  author: { nickname: string; battleLevel: number }
}, recipientNickname: string | null = null): ChatLine {
  return {
    id: row.id, channel: row.channel, scope: row.scope, authorId: row.authorId,
    nickname: row.author.nickname, level: row.author.battleLevel,
    body: row.body, createdAt: row.createdAt,
    ...(row.editedAt ? { editedAt: row.editedAt } : {}),
    ...(row.channel === 'PRIVATE' ? { recipientId: row.recipientId, recipientNickname } : {}),
  }
}

/** Сколько адресатов сразу у одной лички: больше уже рассылка. */
export const PRIVATE_MAX_RECIPIENTS = 5
/** Сколько игроков можно держать в чёрном списке. */
export const CHAT_BLOCKS_MAX = 200

export const ChatService = {
  /**
   * Кто говорит и что ему можно. Один запрос на всё: членство в клане
   * и запрет на речь читаются вместе с персонажем.
   */
  async speaker(userId: string): Promise<Speaker> {
    const character = await prisma.character.findUnique({
      where: { userId },
      select: {
        id: true,
        user: { select: { mutedUntil: true } },
      },
    })
    if (!character) throw new AppError(ErrorCode.CHARACTER_NOT_FOUND, 'Персонаж не найден', 404)

    const membership = await prisma.clanMember.findUnique({
      where: { characterId: character.id },
      select: { clanId: true, status: true },
    })

    return {
      characterId: character.id,
      userId,
      // Бывший состав клана канала не получает: членство обязано быть
      // действующим, иначе исключённый продолжал бы читать чужой эфир.
      clanId: membership?.status === 'ACTIVE' ? membership.clanId : null,
      mutedUntil: character.user.mutedUntil,
    }
  },

  /** Адрес комнаты с проверкой права. Бросает, если канал не открыт. */
  roomFor(channel: ChatChannel, rawScope: string | undefined, who: Speaker): string {
    const scope = scopeFor(channel, rawScope, who.clanId)
    if (scope === null) {
      const message = channel === 'CLAN' ? 'Вы не состоите в бригаде' : 'Такой комнаты нет'
      throw new AppError(ErrorCode.FORBIDDEN, message, 403)
    }
    return scope
  },

  /** Последние реплики канала, старые сверху — как их читают в ленте. */
  async history(channel: ChatChannel, scope: string, limit = HISTORY_LIMIT, now = new Date()): Promise<ChatLine[]> {
    const rows = await prisma.chatMessage.findMany({
      where: { channel, scope, deletedAt: null, createdAt: { gte: chatDayStart(now) } },
      orderBy: { createdAt: 'desc' },
      take: Math.min(Math.max(limit, 1), HISTORY_MAX),
      select: LINE_SELECT,
    })
    return rows.reverse().map(row => toLine(row))
  },

  /** Переписка игрока: всё, что он написал лично и что написали ему. */
  async privateHistory(characterId: string, limit = HISTORY_LIMIT, now = new Date()): Promise<ChatLine[]> {
    const rows = await prisma.chatMessage.findMany({
      where: { channel: 'PRIVATE', deletedAt: null, createdAt: { gte: chatDayStart(now) }, OR: [{ authorId: characterId }, { recipientId: characterId }] },
      orderBy: { createdAt: 'desc' },
      take: Math.min(Math.max(limit, 1), HISTORY_MAX),
      select: LINE_SELECT,
    })
    const ids = [...new Set(rows.map(r => r.recipientId).filter(Boolean) as string[])]
    const names = new Map((await prisma.character.findMany({ where: { id: { in: ids } }, select: { id: true, nickname: true } }))
      .map(c => [c.id, c.nickname]))
    return rows.reverse().map(row => toLine(row, row.recipientId ? names.get(row.recipientId) ?? null : null))
  },

  /**
   * Антифлуд. Возвращает причину отказа или null. Порядок проверок —
   * от самой дешёвой к самой дорогой, и от самой частой к редкой.
   */
  async floodCheck(characterId: string, body: string, now = Date.now()): Promise<Rejection | null> {
    const last = await ChatRedis.lastSpokeAt(floodKeys.last(characterId))
    if (last !== null && now - last < FLOOD.minGapMs) {
      return { kind: 'too-fast', waitMs: FLOOD.minGapMs - (now - last) }
    }

    const count = await ChatRedis.countInWindow(floodKeys.window(characterId), FLOOD.windowSec)
    if (count > FLOOD.windowLimit) {
      return { kind: 'too-many', limit: FLOOD.windowLimit, windowSec: FLOOD.windowSec }
    }

    const fingerprint = body.toLowerCase()
    const previous = await ChatRedis.lastFingerprint(floodKeys.repeat(characterId))
    if (previous !== null && previous === fingerprint) return { kind: 'repeat' }

    // Проверки выше читают, потом пишут: одновременные запросы проходили их
    // все, и одна реплика ложилась в чат трижды (Admin 27.11, 11:37). Ставим
    // атомарную метку на текст: второй такой же запрос в эти секунды — повтор.
    const hash = createHash('sha1').update(fingerprint).digest('hex').slice(0, 16)
    const fresh = await getRedis().set(`chat:dup:${characterId}:${hash}`, '1', 'EX', FLOOD.repeatSec, 'NX')
    if (!fresh) return { kind: 'repeat' }

    await ChatRedis.markSpokeAt(floodKeys.last(characterId), now, FLOOD.windowSec)
    await ChatRedis.markFingerprint(floodKeys.repeat(characterId), fingerprint, FLOOD.repeatSec)
    return null
  },

  /**
   * Принять реплику. Отказ возвращается значением, а не исключением:
   * «слишком часто» — обычный ход разговора, а не сбой, и клиенту
   * нужно показать подсказку, а не красную ошибку.
   */
  async send(
    who: Speaker,
    channel: ChatChannel,
    rawScope: string | undefined,
    rawBody: string,
    now = new Date(),
    recipientNick?: string,
  ): Promise<{ ok: true; line: ChatLine; lines: ChatLine[] } | { ok: false; reason: Rejection }> {
    if (who.mutedUntil && who.mutedUntil > now) {
      throw new AppError(ErrorCode.FORBIDDEN, 'Вам запрещено писать в чат до ' + who.mutedUntil.toLocaleString('ru-RU', { timeZone: 'Europe/Moscow' }), 403)
    }

    const scope = this.roomFor(channel, rawScope, who)
    // Личное сообщение: получатели по нику, без учёта регистра. Несколько —
    // через запятую (обращение №26): запятой в нике не бывает. Сначала
    // проверяем всех, чтобы не разослать половине и споткнуться на остальных.
    const recipients: { id: string; nickname: string }[] = []
    if (channel === 'PRIVATE') {
      const names = [...new Set((recipientNick ?? '').split(',').map(name => name.trim()).filter(Boolean).map(name => name.toLowerCase()))]
      if (names.length === 0) throw new AppError(ErrorCode.NOT_FOUND, 'Кому написать? Нажмите на ник в чате', 404)
      if (names.length > PRIVATE_MAX_RECIPIENTS) {
        throw new AppError(ErrorCode.VALIDATION_ERROR, `В личку можно написать сразу не больше чем ${PRIVATE_MAX_RECIPIENTS} игрокам`, 422)
      }
      for (const name of names) {
        const found = await prisma.character.findFirst({
          where: { nickname: { equals: name, mode: 'insensitive' } }, select: { id: true, nickname: true },
        })
        if (!found) throw new AppError(ErrorCode.NOT_FOUND, `Игрок «${(recipientNick ?? '').split(',').map(n => n.trim()).find(n => n.toLowerCase() === name) ?? name}» не найден`, 404)
        if (found.id === who.characterId) throw new AppError(ErrorCode.VALIDATION_ERROR, 'Себе писать не нужно', 422)
        // Чёрный список (Дима 30.11). Модератора ЧС не останавливает: поддержка должна достучаться.
        if (await prisma.chatBlock.findUnique({ where: { ownerId_blockedId: { ownerId: found.id, blockedId: who.characterId } }, select: { ownerId: true } })) {
          const moderator = await prisma.character.findUnique({ where: { id: who.characterId }, select: { isModerator: true } })
          if (!moderator?.isModerator) throw new AppError(ErrorCode.FORBIDDEN, `${found.nickname} не принимает от вас личные сообщения`, 403)
        }
        recipients.push(found)
      }
    }

    const body = normalizeBody(rawBody)
    if (!body) return { ok: false, reason: { kind: 'empty' } }
    if (body.length > MAX_BODY) return { ok: false, reason: { kind: 'too-long', max: MAX_BODY } }

    const flood = await this.floodCheck(who.characterId, body, now.getTime())
    if (flood) return { ok: false, reason: flood }

    // Каждому адресату своя строка: у него она обычная личка, ответ уходит только автору.
    const targets: ({ id: string; nickname: string } | null)[] = recipients.length ? recipients : [null]
    const lines: ChatLine[] = []
    for (const recipient of targets) {
      const row = await prisma.chatMessage.create({
        data: { channel, scope, authorId: who.characterId, recipientId: recipient?.id ?? null, body },
        select: LINE_SELECT,
      })
      lines.push(toLine(row, recipient?.nickname ?? null))
    }
    return { ok: true, line: lines[0], lines }
  },

  /**
   * Строка в общий чат от имени игрока по игровому событию (Дима 03.12:
   * выигрыш в билетике). Без проверки темпа: игрок её не печатал. Замолчанному
   * в чате не пишем.
   */
  async announce(characterId: string, body: string): Promise<ChatLine | null> {
    const user = await prisma.character.findUnique({ where: { id: characterId }, select: { user: { select: { mutedUntil: true } } } })
    if (!user || (user.user.mutedUntil && user.user.mutedUntil > new Date())) return null
    const row = await prisma.chatMessage.create({
      data: { channel: 'GLOBAL', scope: '', authorId: characterId, body: (normalizeBody(body) ?? body).slice(0, MAX_BODY) },
      select: LINE_SELECT,
    })
    const line = toLine(row, null)
    publish(chatRoom('GLOBAL', ''), 'chat:message', line)
    return line
  },

  /** Чёрный список: кого игрок не принимает в личку. */
  async blocks(ownerId: string) {
    const rows = await prisma.chatBlock.findMany({
      where: { ownerId }, orderBy: { createdAt: 'desc' }, take: CHAT_BLOCKS_MAX,
      select: { createdAt: true, blocked: { select: { id: true, nickname: true } } },
    })
    return rows.map(row => ({ characterId: row.blocked.id, nickname: row.blocked.nickname, since: row.createdAt.toISOString() }))
  },

  async block(ownerId: string, nickname: string) {
    const target = await prisma.character.findFirst({ where: { nickname: { equals: nickname.trim(), mode: 'insensitive' } }, select: { id: true, nickname: true } })
    if (!target) throw new AppError(ErrorCode.NOT_FOUND, `Игрок «${nickname.trim()}» не найден`, 404)
    if (target.id === ownerId) throw new AppError(ErrorCode.VALIDATION_ERROR, 'Себя в чёрный список не добавить', 422)
    if (await prisma.chatBlock.count({ where: { ownerId } }) >= CHAT_BLOCKS_MAX) {
      throw new AppError(ErrorCode.CONFLICT, `В чёрном списке не больше ${CHAT_BLOCKS_MAX} игроков`, 409)
    }
    await prisma.chatBlock.upsert({
      where: { ownerId_blockedId: { ownerId, blockedId: target.id } },
      update: {}, create: { ownerId, blockedId: target.id },
    })
    return this.blocks(ownerId)
  },

  async unblock(ownerId: string, characterId: string) {
    await prisma.chatBlock.deleteMany({ where: { ownerId, blockedId: characterId } })
    return this.blocks(ownerId)
  },

  /** Кто сейчас в эфире. Имена подтягиваем одним запросом по списку. */
  async online(limit = ONLINE_LIMIT) {
    const ids = await ChatRedis.presenceList(PRESENCE_TTL_SEC, limit)
    if (!ids.length) return []
    const rows = await prisma.character.findMany({
      where: { id: { in: ids } },
      select: {
        id: true, nickname: true, battleLevel: true, clanId: true, location: true, status: true, activeEffects: true,
        injuryTier: true, injuryUntil: true, injuryTreatedAt: true, injuryCriticalAt: true,
      },
    })
    const seen = await ChatRedis.presenceMany(ids)
    const now = new Date()
    const clanIds = [...new Set(rows.map(r => r.clanId).filter(Boolean) as string[])]
    const clans = new Map((await prisma.clan.findMany({
      where: { id: { in: clanIds } }, select: { id: true, name: true, iconVersion: true },
    })).map(c => [c.id, c]))
    // Admin №231: по мечам в списке — сразу смотреть бой. Идущий бой каждого, кто в бою.
    const fighting = rows.filter(r => r.status === 'IN_BATTLE').map(r => r.id)
    const battleOf = new Map(fighting.length ? (await prisma.battleParticipant.findMany({
      where: { characterId: { in: fighting }, battle: { status: 'ACTIVE' } },
      select: { characterId: true, battleId: true },
    })).map(p => [p.characterId!, p.battleId]) : [])
    // Порядок задаёт Redis — свежие первыми; база отдаёт как попало.
    const byId = new Map(rows.map(r => [r.id, r]))
    return ids.flatMap(id => {
      const row = byId.get(id)
      // Бригада с иконкой — в списке онлайн рядом с ником (правка 21.10).
      // Место — для засады (травмы v8): значок только у тех, кто стоит рядом. В досье оно и так открыто.
      // №220: значок засады только у тех, на кого она пройдёт (то же правило, что у сервера).
      return row ? [{ characterId: row.id, nickname: row.nickname, level: row.battleLevel, clan: row.clanId ? clans.get(row.clanId) ?? null : null, location: row.location,
        ambush: ambushRefusal(row, seen.get(row.id) ?? null, now) === null,
        // №220 (05.12): в списке видно, кто в бою и кто на смене.
        busy: row.status === 'IN_BATTLE' ? 'BATTLE' as const : row.status === 'WORKING' ? 'WORK' as const : null,
        battleId: battleOf.get(row.id) ?? null }] : []
    })
  },

  async touch(characterId: string): Promise<void> {
    await ChatRedis.presenceTouch(characterId)
  },

  /** В интерфейсе присутствуют городские персонажи. Игровые правила используют online(). */
  async onlineDirectory() {
    const players = await this.online()
    return [...players, ...onlineResidents(players.map(player => player.nickname))]
  },

  async leave(characterId: string): Promise<void> {
    await ChatRedis.presenceLeave(characterId)
  },

  /**
   * Поправить свою реплику (обращение №57): опечатка или личное, ушедшее
   * в общий канал. Только своё, только пока не удалено и в первые
   * CHAT_EDIT_MINUTES минут. Первый текст сохраняется для админа — так
   * правкой не замести сказанное. Тем, кто в эфире, строка меняется сразу.
   */
  async edit(who: Speaker, messageId: string, rawBody: string, now = new Date()): Promise<ChatLine> {
    if (who.mutedUntil && who.mutedUntil > now) {
      throw new AppError(ErrorCode.FORBIDDEN, 'Вам запрещено писать в чат до ' + who.mutedUntil.toLocaleString('ru-RU', { timeZone: 'Europe/Moscow' }), 403)
    }
    const row = await prisma.chatMessage.findUnique({
      where: { id: messageId },
      select: { id: true, authorId: true, body: true, originalBody: true, createdAt: true, deletedAt: true, recipientId: true },
    })
    if (!row || row.deletedAt || row.authorId !== who.characterId) throw new AppError(ErrorCode.NOT_FOUND, 'Сообщение не найдено', 404)
    if (now.getTime() - row.createdAt.getTime() > CHAT_EDIT_MINUTES * 60_000) {
      throw new AppError(ErrorCode.CONFLICT, `Поправить можно только в первые ${CHAT_EDIT_MINUTES} минут`, 409)
    }
    const body = normalizeBody(rawBody)
    if (!body) throw new AppError(ErrorCode.VALIDATION_ERROR, 'Пустым сообщение оставить нельзя', 422)
    if (body.length > MAX_BODY) throw new AppError(ErrorCode.VALIDATION_ERROR, `Слишком длинно — не больше ${MAX_BODY} знаков.`, 422)
    const updated = await prisma.chatMessage.update({
      where: { id: row.id },
      data: { body, editedAt: now, ...(row.originalBody === null && body !== row.body ? { originalBody: row.body } : {}) },
      select: LINE_SELECT,
    })
    const recipientNickname = updated.recipientId
      ? (await prisma.character.findUnique({ where: { id: updated.recipientId }, select: { nickname: true } }))?.nickname ?? null
      : null
    const line = toLine(updated, recipientNickname)
    if (line.channel === 'PRIVATE') {
      publish(privateRoom(line.authorId), 'chat:edited', line)
      if (line.recipientId) publish(privateRoom(line.recipientId), 'chat:edited', line)
    } else {
      publish(chatRoom(line.channel, line.scope), 'chat:edited', line)
    }
    return line
  },

  /**
   * Жалоба на реплику (правила чата, п. 6): уходит в поддержку обращением
   * «Жалоба» с текстом реплики, ником автора и временем по Москве. На свою
   * реплику и дважды на одну и ту же пожаловаться нельзя. Личное — только
   * если оно адресовано жалующемуся.
   */
  async report(reporterId: string, messageId: string, rawReason: string | undefined) {
    const row = await prisma.chatMessage.findUnique({
      where: { id: messageId },
      select: { id: true, channel: true, scope: true, authorId: true, recipientId: true, body: true, createdAt: true, deletedAt: true, author: { select: { nickname: true } } },
    })
    if (!row || (row.channel === 'PRIVATE' && row.recipientId !== reporterId)) throw new AppError(ErrorCode.NOT_FOUND, 'Сообщение не найдено', 404)
    if (row.authorId === reporterId) throw new AppError(ErrorCode.VALIDATION_ERROR, 'На своё сообщение жаловаться не нужно', 422)
    if (await prisma.chatReport.findUnique({ where: { messageId_reporterId: { messageId, reporterId } } })) {
      throw new AppError(ErrorCode.CONFLICT, 'Вы уже пожаловались на это сообщение', 409)
    }
    const reason = (rawReason ?? '').replace(/\s+/g, ' ').trim().slice(0, 300)
    const at = row.createdAt.toLocaleString('ru-RU', { timeZone: 'Europe/Moscow', day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' })
    const where = row.channel === 'GLOBAL' ? 'общий чат' : row.channel === 'CLAN' ? 'чат бригады' : row.channel === 'PRIVATE' ? 'личные сообщения' : `район ${row.scope}`
    const ticket = await SupportService.create(reporterId, {
      subject: `Жалоба на сообщение ${row.author.nickname}`.slice(0, 120),
      category: 'COMPLAINT',
      text: `Жалоба на сообщение игрока ${row.author.nickname} (${where}, ${at} МСК):\n«${row.body}»` + (row.deletedAt ? '\nСообщение уже удалено модератором.' : '') + (reason ? `\n\nПричина: ${reason}` : '') + `\n\nid сообщения: ${row.id}`,
    })
    await prisma.chatReport.create({ data: { messageId, reporterId, ticketId: (ticket as { id?: string }).id ?? null } })
    return { reported: true }
  },

  /** Модерация: спрятать реплику, оставив след для разбора жалобы. */
  async hide(messageId: string, byUserId: string): Promise<void> {
    await prisma.chatMessage.updateMany({
      where: { id: messageId, deletedAt: null },
      data: { deletedAt: new Date(), deletedBy: byUserId },
    })
  },

  /**
   * Удалить реплику из эфира (заказчик 28.10: «возможность удалять админу
   * сообщения из чата»). В базе она остаётся спрятанной — для разбора
   * жалоб, а у всех, кто сейчас в эфире, исчезает сразу.
   * by — кто удалил: «admin:<id>» из админки или «moderator:<id>» из игры.
   */
  async remove(messageId: string, by: string): Promise<boolean> {
    const row = await prisma.chatMessage.findUnique({
      where: { id: messageId },
      select: { id: true, channel: true, scope: true, authorId: true, recipientId: true, deletedAt: true },
    })
    if (!row) throw new AppError(ErrorCode.NOT_FOUND, 'Сообщение не найдено', 404)
    if (row.deletedAt) return false
    await this.hide(row.id, by)
    const event = { id: row.id, channel: row.channel }
    if (row.channel === 'PRIVATE') {
      publish(privateRoom(row.authorId), 'chat:deleted', event)
      if (row.recipientId) publish(privateRoom(row.recipientId), 'chat:deleted', event)
    } else {
      publish(chatRoom(row.channel, row.scope), 'chat:deleted', event)
    }
    return true
  },
}
