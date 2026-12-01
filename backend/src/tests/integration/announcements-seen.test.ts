/**
 * Метка «новое» у Новостей и Обновлений (01.12: «горит всегда»).
 * Прочитанное помним за игроком на сервере: открыл ленту — погасло везде,
 * вышел новый пост — загорелось снова, только у своего вида.
 */
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import { AnnouncementsService } from '../../modules/announcements/announcements.service'
import { AuthService } from '../../modules/auth/auth.service'
import { testPrisma, uid } from './helpers'

describe('метка «новое»', () => {
  beforeAll(async () => testPrisma.$connect())
  beforeEach(async () => { await testPrisma.announcement.deleteMany() })
  afterAll(async () => {
    await testPrisma.announcement.deleteMany()
    await testPrisma.$disconnect()
  })

  async function player() {
    const login = uid('seen')
    const user = await AuthService.register({ acceptPolicy: true, acceptPd: true, login, email: `${login}@test.com`, password: 'password123' })
    return user.id
  }
  const admin = () => testPrisma.adminUser.create({ data: { username: uid('adm'), passwordHash: 'x', role: 'MODERATOR' } })

  it('гаснет после открытия ленты и загорается от нового поста только у своего вида', async () => {
    const who = await admin()
    const userId = await player()
    expect(await AnnouncementsService.unread(userId)).toMatchObject({ NEWS: { unread: false }, PATCH: { unread: false } })

    await AnnouncementsService.publish({ kind: 'PATCH', title: 'Обновление', body: 'Починили.', adminId: who.id })
    await AnnouncementsService.publish({ kind: 'NEWS', title: 'Новость', body: 'Город живёт.', adminId: who.id })
    expect(await AnnouncementsService.unread(userId)).toMatchObject({ NEWS: { unread: true }, PATCH: { unread: true } })

    // Открыл обновления — погасли только они.
    await AnnouncementsService.markSeen(userId, 'PATCH')
    expect(await AnnouncementsService.unread(userId)).toMatchObject({ NEWS: { unread: true }, PATCH: { unread: false } })
    // Повторное открытие ничего не ломает.
    await AnnouncementsService.markSeen(userId, 'PATCH')
    expect((await AnnouncementsService.unread(userId)).PATCH.unread).toBe(false)

    // Вышло новое обновление — снова горит.
    await new Promise(r => setTimeout(r, 5))
    await AnnouncementsService.publish({ kind: 'PATCH', title: 'Ещё обновление', body: 'И это.', adminId: who.id })
    expect((await AnnouncementsService.unread(userId)).PATCH.unread).toBe(true)

    // Другому игроку чужое «прочитано» не передаётся.
    const other = await player()
    expect((await AnnouncementsService.unread(other)).NEWS.unread).toBe(true)
  })

  it('черновик и снятый пост метку не зажигают', async () => {
    const who = await admin()
    const userId = await player()
    const posted = await AnnouncementsService.publish({ kind: 'NEWS', title: 'Скоро', body: 'Текст.', adminId: who.id })
    await AnnouncementsService.markSeen(userId, 'NEWS')
    await testPrisma.announcement.create({ data: { kind: 'NEWS', title: 'Черновик', body: 'Не готово.', isDraft: true, authorLogin: 'x' } as never })
    expect((await AnnouncementsService.unread(userId)).NEWS.unread).toBe(false)
    await testPrisma.announcement.update({ where: { id: posted.id }, data: { removedAt: new Date() } })
    expect((await AnnouncementsService.unread(userId)).NEWS.unread).toBe(false)
  })
})
