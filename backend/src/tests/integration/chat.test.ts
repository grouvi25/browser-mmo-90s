/**
 * Эфир — чат «радио».
 *
 * Главное свойство, которое проверяется: комнату НЕЛЬЗЯ выбрать
 * запросом. Район берётся из закрытого списка, клан — из членства.
 * Иначе достаточно подделать одно поле, чтобы читать и писать в чужой
 * клан, а это худшее, что может случиться с закрытым каналом.
 *
 * Второе: антифлуд отказывает молча и возвращает причину, а не роняет
 * запрос ошибкой. Слишком частая реплика — обычный ход разговора.
 */
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import { ChatService, PRESENCE_GRACE_MS, PRESENCE_TTL_SEC } from '../../modules/chat/chat.service'
import { NoticesService } from '../../modules/chat/notices.service'
import { FLOOD, MAX_BODY, floodKeys } from '../../modules/chat/chat.formulas'
import { ChatRedis, getRedis, disconnectRedis } from '../../shared/db/redis'
import { cleanDatabase, testPrisma, uid } from './helpers'

describe('эфир', () => {
  beforeAll(async () => testPrisma.$connect())
  beforeEach(async () => {
    await cleanDatabase()
    // Гасим только общий ключ присутствия: всё остальное в Redis
    // привязано к идентификатору персонажа, а он в каждом тесте свой.
    // Полный flushdb снёс бы состояние соседних наборов тестов —
    // они идут одним процессом.
    await getRedis().del('chat:online')
  })
  afterAll(async () => {
    await testPrisma.$disconnect()
    await disconnectRedis()
  })

  async function player(prefix: string) {
    const login = uid(prefix)
    const user = await testPrisma.user.create({
      data: { login, email: `${login}@test.local`, passwordHash: 'x' },
    })
    const character = await testPrisma.character.create({
      data: {
        userId: user.id, nickname: login, archetype: 'WORKER',
        hpCurrent: 80, hpMax: 80, money: 1_000, battleLevel: 5,
      },
    })
    return { user, character, login }
  }

  /** Клан с одной ролью и одним участником — минимум, чтобы был канал. */
  async function clanWith(characterId: string, name: string) {
    const clan = await testPrisma.clan.create({ data: { name: uid(name), tag: uid('tag') } })
    const role = await testPrisma.clanRole.create({
      data: { clanId: clan.id, code: 'LEADER', name: 'Главный', rank: 1, permissions: {} },
    })
    await testPrisma.clanMember.create({
      data: { clanId: clan.id, characterId, roleId: role.id, status: 'ACTIVE' },
    })
    return clan
  }

  /** Между репликами нужна пауза: иначе в них упирается сам тест. */
  async function clearGap(characterId: string) {
    await getRedis().del(floodKeys.last(characterId), floodKeys.repeat(characterId))
  }

  // ── Ежедневный сброс: 00:00 МСК = 21:00 UTC ────────────────

  const midnight = new Date('2026-10-21T21:00:00.000Z')
  const justBefore = new Date(midnight.getTime() - 1)
  const justAfter = new Date(midnight.getTime() + 1)

  it.each(['GLOBAL', 'DISTRICT', 'CLAN'] as const)(
    'сбрасывает %s ровно в полночь, не удаляя следы и новые сообщения', async channel => {
      const { character, user } = await player('chat-reset')
      const scope = channel === 'GLOBAL' ? '' : channel === 'DISTRICT' ? 'market' : 'test-clan'
      await testPrisma.chatMessage.createMany({ data: [
        { channel, scope, authorId: character.id, body: 'вчера', createdAt: justBefore },
        { channel, scope, authorId: character.id, body: 'полночь', createdAt: midnight },
        { channel, scope, authorId: character.id, body: 'сегодня', createdAt: justAfter },
        { channel, scope, authorId: character.id, body: 'скрыто', createdAt: justAfter, deletedAt: justAfter, deletedBy: user.id },
      ] })
      expect((await ChatService.history(channel, scope, 50, justBefore)).map(m => m.body)).toContain('вчера')
      expect((await ChatService.history(channel, scope, 50, justAfter)).map(m => m.body))
        .toEqual(['полночь', 'сегодня'])
      // Граница применяется до LIMIT, прямой API-вызов тоже не вернёт вчерашнее.
      expect((await ChatService.history(channel, scope, 1, justAfter)).map(m => m.body)).toEqual(['сегодня'])
      expect(await testPrisma.chatMessage.count({ where: { authorId: character.id } })).toBe(4)
    },
  )

  it('сбрасывает ЛС для обеих сторон, не раскрывая чужую переписку', async () => {
    const a = await player('reset-a'), b = await player('reset-b'), c = await player('reset-c')
    await testPrisma.chatMessage.createMany({ data: [
      { channel: 'PRIVATE', authorId: a.character.id, recipientId: b.character.id, body: 'вчера', createdAt: justBefore },
      { channel: 'PRIVATE', authorId: a.character.id, recipientId: b.character.id, body: 'полночь', createdAt: midnight },
      { channel: 'PRIVATE', authorId: b.character.id, recipientId: a.character.id, body: 'ответ', createdAt: justAfter },
    ] })
    for (const character of [a.character, b.character]) {
      expect((await ChatService.privateHistory(character.id, 50, justAfter)).map(m => m.body))
        .toEqual(['полночь', 'ответ'])
    }
    expect(await ChatService.privateHistory(c.character.id, 50, justAfter)).toEqual([])
    expect(await ChatService.privateHistory(a.character.id, 50, new Date('2026-10-25T10:00:00Z'))).toEqual([])
  })

  it('сбрасывает строки Системы вместе с чатом, сохраняя записи в базе', async () => {
    const a = await player('notice-reset'), b = await player('notice-other')
    await testPrisma.gameNotice.createMany({ data: [
      { characterId: a.character.id, text: 'вчера', createdAt: justBefore },
      { characterId: a.character.id, text: 'полночь', createdAt: midnight },
      { characterId: a.character.id, text: 'сегодня', createdAt: justAfter },
      { characterId: b.character.id, text: 'чужое', createdAt: justAfter },
    ] })
    expect((await NoticesService.list(a.character.id, 24, 40, justAfter)).map(m => m.text))
      .toEqual(['полночь', 'сегодня'])
    expect(await testPrisma.gameNotice.count()).toBe(4)
  })

  // ── Общий канал ───────────────────────────────────────────

  it('принимает реплику в общий канал и отдаёт её в ленте', async () => {
    const { user, character } = await player('chat-g')
    const who = await ChatService.speaker(user.id)

    const sent = await ChatService.send(who, 'GLOBAL', undefined, '  Ну что, собрались?  ')
    expect(sent.ok).toBe(true)
    if (!sent.ok) return
    // Крайние пробелы срезаются: в ленту попадает то, что увидят.
    expect(sent.line.body).toBe('Ну что, собрались?')
    expect(sent.line.nickname).toBe(character.nickname)

    const feed = await ChatService.history('GLOBAL', '')
    expect(feed.map(m => m.body)).toEqual(['Ну что, собрались?'])
  })

  it('не отдаёт в ленте спрятанную модератором реплику', async () => {
    const { user } = await player('chat-hide')
    const who = await ChatService.speaker(user.id)
    const sent = await ChatService.send(who, 'GLOBAL', undefined, 'то, что придётся убрать')
    expect(sent.ok).toBe(true)
    if (!sent.ok) return

    await ChatService.hide(sent.line.id, user.id)
    expect(await ChatService.history('GLOBAL', '')).toHaveLength(0)

    // След остаётся: по пустому месту жалобу не разобрать.
    const row = await testPrisma.chatMessage.findUnique({ where: { id: sent.line.id } })
    expect(row?.deletedAt).not.toBeNull()
    expect(row?.deletedBy).toBe(user.id)
  })

  // ── Районы ────────────────────────────────────────────────

  it('держит районы порознь и отказывает в выдуманном', async () => {
    const { user } = await player('chat-d')
    const who = await ChatService.speaker(user.id)

    const sent = await ChatService.send(who, 'DISTRICT', 'market', 'почём нынче металлолом')
    expect(sent.ok).toBe(true)

    expect(await ChatService.history('DISTRICT', 'market')).toHaveLength(1)
    // Соседний район той же реплики не слышит.
    expect(await ChatService.history('DISTRICT', 'center')).toHaveLength(0)

    await clearGap(who.characterId)
    await expect(ChatService.send(who, 'DISTRICT', 'подпольный', 'эй'))
      .rejects.toMatchObject({ statusCode: 403 })
  })

  // ── Клан ──────────────────────────────────────────────────

  it('не пускает в клановый канал того, кто не в клане', async () => {
    const { user } = await player('chat-noclan')
    const who = await ChatService.speaker(user.id)
    await expect(ChatService.send(who, 'CLAN', undefined, 'свои?'))
      .rejects.toMatchObject({ statusCode: 403 })
  })

  it('пишет в СВОЙ клан, даже если в запросе указан чужой', async () => {
    const mine = await player('chat-mine')
    const other = await player('chat-other')
    const myClan = await clanWith(mine.character.id, 'ourclan')
    const alienClan = await clanWith(other.character.id, 'alienclan')

    const who = await ChatService.speaker(mine.user.id)
    // Подделка: в поле комнаты — чужой клан.
    const sent = await ChatService.send(who, 'CLAN', alienClan.id, 'сбор в девять')
    expect(sent.ok).toBe(true)
    if (!sent.ok) return
    expect(sent.line.scope).toBe(myClan.id)

    expect(await ChatService.history('CLAN', myClan.id)).toHaveLength(1)
    // В чужом клане реплика не появилась.
    expect(await ChatService.history('CLAN', alienClan.id)).toHaveLength(0)
  })

  it('отбирает канал у исключённого из клана', async () => {
    const { user, character } = await player('chat-left')
    const clan = await clanWith(character.id, 'exclan')
    expect((await ChatService.speaker(user.id)).clanId).toBe(clan.id)

    await testPrisma.clanMember.updateMany({
      where: { characterId: character.id },
      data: { status: 'LEFT', leftAt: new Date() },
    })
    expect((await ChatService.speaker(user.id)).clanId).toBeNull()
  })

  // ── Модерация и антифлуд ──────────────────────────────────

  it('молчащему в рот воды не даёт сказать', async () => {
    const { user } = await player('chat-mute')
    await testPrisma.user.update({
      where: { id: user.id },
      data: { mutedUntil: new Date(Date.now() + 3_600_000) },
    })
    const who = await ChatService.speaker(user.id)
    await expect(ChatService.send(who, 'GLOBAL', undefined, 'а я всё равно скажу'))
      .rejects.toMatchObject({ statusCode: 403 })
  })

  it('снятый мут больше не мешает', async () => {
    const { user } = await player('chat-unmute')
    await testPrisma.user.update({
      where: { id: user.id },
      data: { mutedUntil: new Date(Date.now() - 1_000) },
    })
    const who = await ChatService.speaker(user.id)
    expect((await ChatService.send(who, 'GLOBAL', undefined, 'отсидел')).ok).toBe(true)
  })

  it('отклоняет пустую реплику и слишком длинную, не бросая ошибку', async () => {
    const { user } = await player('chat-len')
    const who = await ChatService.speaker(user.id)

    const empty = await ChatService.send(who, 'GLOBAL', undefined, '   \n\n  ')
    expect(empty).toMatchObject({ ok: false, reason: { kind: 'empty' } })

    const long = await ChatService.send(who, 'GLOBAL', undefined, 'я'.repeat(MAX_BODY + 1))
    expect(long).toMatchObject({ ok: false, reason: { kind: 'too-long', max: MAX_BODY } })

    // Ни одна из них до базы не дошла.
    expect(await ChatService.history('GLOBAL', '')).toHaveLength(0)
  })

  it('держит паузу между репликами', async () => {
    const { user } = await player('chat-fast')
    const who = await ChatService.speaker(user.id)

    expect((await ChatService.send(who, 'GLOBAL', undefined, 'раз')).ok).toBe(true)
    const second = await ChatService.send(who, 'GLOBAL', undefined, 'два')
    expect(second).toMatchObject({ ok: false, reason: { kind: 'too-fast' } })

    // Пауза выдержана — реплика проходит.
    const later = new Date(Date.now() + FLOOD.minGapMs + 50)
    expect((await ChatService.send(who, 'GLOBAL', undefined, 'два', later)).ok).toBe(true)
    expect(await ChatService.history('GLOBAL', '')).toHaveLength(2)
  })

  it('одновременная отправка одной реплики ложится в чат один раз (27.11: тройное сообщение)', async () => {
    const { user } = await player('chat-burst')
    const who = await ChatService.speaker(user.id)
    const results = await Promise.all([1, 2, 3].map(() => ChatService.send(who, 'GLOBAL', undefined, 'там не читать')))
    expect(results.filter(r => r.ok)).toHaveLength(1)
    expect(await ChatService.history('GLOBAL', '')).toHaveLength(1)
  })

  it('не пропускает одну и ту же реплику дважды подряд', async () => {
    const { user } = await player('chat-repeat')
    const who = await ChatService.speaker(user.id)

    expect((await ChatService.send(who, 'GLOBAL', undefined, 'КУПЛЮ ПАТРОНЫ')).ok).toBe(true)
    const again = await ChatService.send(
      who, 'GLOBAL', undefined, 'куплю патроны',
      new Date(Date.now() + FLOOD.minGapMs + 50),
    )
    // Регистр повтору не помеха.
    expect(again).toMatchObject({ ok: false, reason: { kind: 'repeat' } })
  })

  it('закрывает окно после лимита реплик в минуту', async () => {
    const { user } = await player('chat-window')
    const who = await ChatService.speaker(user.id)

    let at = Date.now()
    for (let i = 0; i < FLOOD.windowLimit; i++) {
      at += FLOOD.minGapMs + 50
      const sent = await ChatService.send(who, 'GLOBAL', undefined, `реплика ${i}`, new Date(at))
      expect(sent.ok).toBe(true)
    }

    at += FLOOD.minGapMs + 50
    const overflow = await ChatService.send(who, 'GLOBAL', undefined, 'ещё одна', new Date(at))
    expect(overflow).toMatchObject({
      ok: false,
      reason: { kind: 'too-many', limit: FLOOD.windowLimit },
    })
  })

  // ── Присутствие ───────────────────────────────────────────

  it('показывает в эфире тех, кто отметился, и убирает ушедших', async () => {
    const one = await player('chat-on1')
    const two = await player('chat-on2')

    await ChatService.touch(one.character.id)
    await ChatService.touch(two.character.id)
    const online = await ChatService.online()
    expect(online.map(p => p.characterId).sort()).toEqual([one.character.id, two.character.id].sort())
    expect(online.find(p => p.characterId === one.character.id)?.nickname).toBe(one.character.nickname)

    await ChatService.leave(one.character.id)
    expect((await ChatService.online()).map(p => p.characterId)).toEqual([two.character.id])
  })

  it('вышедший игрок не висит в списке: окно минуты, а время присутствия для засады хранится', async () => {
    const gone = await player('chat-gone')
    const here = await player('chat-here')
    // Последний раз был в эфире чуть дольше окна назад — в списке его нет (раньше висел час).
    await getRedis().zadd('chat:online', Date.now() - (PRESENCE_TTL_SEC + 5) * 1000, gone.character.id)
    await ChatService.touch(here.character.id)
    expect((await ChatService.online()).map(p => p.characterId)).toEqual([here.character.id])
    // Но запись не стёрта: засада проверяет «был в сети за 10 минут» по ней.
    expect(await ChatRedis.presenceAt(gone.character.id)).not.toBeNull()
  })

  it('закрыл последнюю вкладку — выпадает из онлайна после короткого запаса, перезагрузка не мигает', async () => {
    const one = await player('chat-fade')
    await ChatService.touch(one.character.id)
    const closedAt = Date.now()
    await ChatService.fade(one.character.id, closedAt)
    // Сразу после закрытия ещё в списке: перезагрузка страницы успевает.
    expect((await ChatService.online()).map(p => p.characterId)).toEqual([one.character.id])
    // По истечении запаса — пропал.
    await ChatService.fade(one.character.id, closedAt - PRESENCE_GRACE_MS - 1000)
    expect(await ChatService.online()).toEqual([])
    // Вернулся — снова в сети.
    await ChatService.touch(one.character.id)
    expect((await ChatService.online()).map(p => p.characterId)).toEqual([one.character.id])
    // Перезагрузка: новая вкладка отметилась раньше, чем сработало закрытие старой — отметку не трогаем.
    const before = await ChatRedis.presenceAt(one.character.id)
    await ChatService.fade(one.character.id, before! - 1)
    expect(await ChatRedis.presenceAt(one.character.id)).toBe(before)
  })

  it('показывает постоянных персонажей в интерфейсе при пустом онлайне', async () => {
    expect(await ChatService.online()).toEqual([])
    const residents = await ChatService.onlineDirectory()
    expect(residents).toHaveLength(12)
    expect(Math.min(...residents.map(({ level }) => level))).toBe(1)
    expect(Math.max(...residents.map(({ level }) => level))).toBe(10)
    expect(new Set(residents.map(({ characterId }) => characterId)).size).toBe(12)
    expect(residents[0]).toMatchObject({
      characterId: 'resident:gromov', nickname: 'Сапог', level: 3,
      resident: { occupation: 'Грузчик на рынке', productionLevel: 2, stats: { str: 8 } },
    })

    const live = await player('chat-res')
    await testPrisma.character.update({ where: { id: live.character.id }, data: { nickname: 'сапог' } })
    await ChatService.touch(live.character.id)
    const present = await ChatService.onlineDirectory()
    expect(present[0]).toMatchObject({ characterId: live.character.id, nickname: 'сапог' })
    expect(present).toHaveLength(12)
    expect(present.some(entry => entry.characterId === 'resident:gromov')).toBe(false)

    await ChatService.leave(live.character.id)
    expect(await ChatService.online()).toEqual([])
    expect(await ChatService.onlineDirectory()).toEqual(residents)
  })

  it('личное сообщение видят только автор и получатель; ник без учёта регистра', async () => {
    const a = await player('pm-a')
    const b = await player('pm-b')
    const c = await player('pm-c')
    const who = await ChatService.speaker(a.user.id)
    const sent = await ChatService.send(who, 'PRIVATE', undefined, 'привет лично', new Date(), b.login.toUpperCase())
    expect(sent.ok).toBe(true)
    if (!sent.ok) return
    expect(sent.line).toMatchObject({ channel: 'PRIVATE', recipientId: b.character.id, recipientNickname: b.login })

    expect((await ChatService.privateHistory(a.character.id)).map(l => l.body)).toEqual(['привет лично'])
    expect((await ChatService.privateHistory(b.character.id)).map(l => l.body)).toEqual(['привет лично'])
    expect(await ChatService.privateHistory(c.character.id)).toEqual([])
    // В общую ленту личное не попадает.
    expect(await ChatService.history('GLOBAL', '')).toEqual([])
  })

  it('личное сразу нескольким: каждому своя строка, неизвестный ник отменяет всё (№26)', async () => {
    const a = await player('pm-m')
    const b = await player('pm-n')
    const c = await player('pm-o')
    const who = await ChatService.speaker(a.user.id)
    const sent = await ChatService.send(who, 'PRIVATE', undefined, 'общий сбор', new Date(), `${b.login}, ${c.login.toUpperCase()}, ${b.login}`)
    expect(sent.ok).toBe(true)
    if (!sent.ok) return
    expect(sent.lines.map(l => l.recipientNickname).sort()).toEqual([b.login, c.login].sort())
    expect((await ChatService.privateHistory(b.character.id)).map(l => l.body)).toEqual(['общий сбор'])
    expect((await ChatService.privateHistory(c.character.id)).map(l => l.body)).toEqual(['общий сбор'])
    expect(await ChatService.privateHistory(a.character.id)).toHaveLength(2)

    const before = await testPrisma.chatMessage.count()
    await expect(ChatService.send(who, 'PRIVATE', undefined, 'ещё раз', new Date(Date.now() + 60_000), `${b.login}, нет-такого`)).rejects.toThrow('не найден')
    expect(await testPrisma.chatMessage.count()).toBe(before)

    const six = Array.from({ length: 6 }, (_, i) => `ник${i}`).join(', ')
    await expect(ChatService.send(who, 'PRIVATE', undefined, 'всем', new Date(Date.now() + 120_000), six)).rejects.toThrow('не больше чем 5')
  })

  it('личное без получателя, неизвестному или себе не уходит', async () => {
    const a = await player('pm-x')
    const who = await ChatService.speaker(a.user.id)
    await expect(ChatService.send(who, 'PRIVATE', undefined, 'кому-то', new Date())).rejects.toThrow('Кому написать')
    await expect(ChatService.send(who, 'PRIVATE', undefined, 'кому-то', new Date(), 'нет-такого')).rejects.toThrow('не найден')
    await expect(ChatService.send(who, 'PRIVATE', undefined, 'себе', new Date(), a.login)).rejects.toThrow('Себе')
  })
})
