/**
 * Осада дома бригады — правка заказчика «как в Королях», уточнение 22.10:
 * бой ровно через 72 часа, заявку подают главарь и зам, раз в неделю, до 10
 * на сторону. Проверяется время, кто подаёт, кто попадает в бой, последствия
 * взятия и отбитой осады, недельная пауза для бригады и для дома.
 */
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import { HouseSiegeService, runHouseSieges } from '../../modules/clans/house-siege.service'
import { BalanceConfig } from '../../config/balance.config'
import { ChatService } from '../../modules/chat/chat.service'
import { ApplicationsService } from '../../modules/battles/applications.service'
import { TerritoriesService } from '../../modules/territories/territories.service'
import { BattleRedis, disconnectRedis, getRedis } from '../../shared/db/redis'
import { cleanDatabase, testPrisma, uid, paidClan } from './helpers'
import { SIEGE_WALL } from '../../modules/battles/grid'

const HOUR = 3_600_000

const S = BalanceConfig.strategy.houseSiege

describe('осада дома бригады', () => {
  beforeAll(async () => testPrisma.$connect())
  beforeEach(async () => {
    await cleanDatabase()
    await getRedis().flushdb()
  })
  afterAll(async () => {
    await testPrisma.$disconnect()
    await disconnectRedis()
  })

  async function player(prefix: string) {
    const login = uid(prefix)
    const user = await testPrisma.user.create({ data: { login, email: `${login}@test.local`, passwordHash: 'x' } })
    const character = await testPrisma.character.create({
      data: { userId: user.id, nickname: login, archetype: 'STREET', hpCurrent: 100, hpMax: 100, money: 50_000, battleLevel: 6, status: 'ACTIVE' },
    })
    await testPrisma.characterStats.create({ data: { characterId: character.id } })
    return { user, character }
  }
  async function brigade(prefix: string, fighters = 1) {
    const boss = await player(`${prefix}b`)
    const clan = await paidClan(boss.character.id, uid(`${prefix}-c`).slice(0, 30), Math.random().toString(36).slice(2, 6).toUpperCase())
    const role = await testPrisma.clanRole.findFirstOrThrow({ where: { clanId: clan.id, code: 'fighter' } })
    const others = []
    for (let i = 1; i < fighters; i++) {
      const mate = await player(`${prefix}m${i}`)
      await testPrisma.clanMember.create({ data: { clanId: clan.id, characterId: mate.character.id, roleId: role.id } })
      await testPrisma.character.update({ where: { id: mate.character.id }, data: { clanId: clan.id } })
      others.push(mate)
    }
    await testPrisma.clan.update({ where: { id: clan.id }, data: { treasury: 20_000 } })
    return { boss, clan, others }
  }
  const expire = (siegeId: string) => testPrisma.houseSiege.update({ where: { id: siegeId }, data: { startsAt: new Date(Date.now() - 1000) } })

  it('бой ровно через 72 часа после заявки; объявляет и зам (бригадир)', async () => {
    const red = await brigade('t72', 2)
    const blue = await brigade('t72b')
    const brigadier = await testPrisma.clanRole.findFirstOrThrow({ where: { clanId: red.clan.id, code: 'brigadier' } })
    await testPrisma.clanMember.update({ where: { characterId: red.others[0].character.id }, data: { roleId: brigadier.id } })
    const now = new Date()
    const filed = await HouseSiegeService.file(red.others[0].character.id, blue.clan.id, now)
    expect(S.leadHours).toBe(72)
    expect(new Date(filed.startsAt).getTime()).toBe(now.getTime() + 72 * HOUR)
  })

  it('боец не объявляет, один дом — одна осада, чужие не записываются', async () => {
    const red = await brigade('red', 2)
    const blue = await brigade('blue')
    const green = await brigade('green')
    await expect(HouseSiegeService.file(red.others[0].character.id, blue.clan.id)).rejects.toMatchObject({ statusCode: 403 })
    const filed = await HouseSiegeService.file(red.boss.character.id, blue.clan.id)
    await expect(HouseSiegeService.file(green.boss.character.id, blue.clan.id)).rejects.toMatchObject({ statusCode: 409 })
    await expect(HouseSiegeService.signup(green.boss.character.id, filed.siegeId)).rejects.toMatchObject({ statusCode: 403 })
    expect(await HouseSiegeService.signup(red.others[0].character.id, filed.siegeId)).toMatchObject({ side: 1 })
    expect(await HouseSiegeService.signup(blue.boss.character.id, filed.siegeId)).toMatchObject({ side: 2 })
    expect(await testPrisma.announcement.count({ where: { title: 'Объявлена осада' } })).toBe(1)

    // Дом бригады, которая сама ведёт осаду, осадить можно: её вылазка
    // показывается отдельно и не подменяет осаду её собственного дома.
    const redSeenByGreen = await HouseSiegeService.view(green.boss.character.id, red.clan.id)
    expect(redSeenByGreen.siege).toBeNull()
    expect(redSeenByGreen.outgoing?.defender?.id).toBe(blue.clan.id)
    expect(redSeenByGreen.canFile).toBe(true)

    // Запись не держит игрока: записавшийся свободно подаёт обычную заявку.
    expect((await ApplicationsService.create(red.others[0].user.id, { kind: 'DUEL' })).status).toBe('WAITING_PLAYERS')
  })

  it('оборона не вышла — дом взят без боя: прочность −5%, разгром, бонусы района выключены', async () => {
    const red = await brigade('r2')
    const blue = await brigade('b2')
    const filed = await HouseSiegeService.file(red.boss.character.id, blue.clan.id)
    await ChatService.touch(red.boss.character.id) // нападающий в игре, обороны нет
    await expire(filed.siegeId)
    await runHouseSieges()

    const siege = await testPrisma.houseSiege.findUniqueOrThrow({ where: { id: filed.siegeId } })
    expect(siege.status).toBe('ATTACKERS_WON')
    const house = await testPrisma.clan.findUniqueOrThrow({ where: { id: blue.clan.id } })
    expect(house.houseDurability).toBe(95)
    expect(house.houseRazedUntil!.getTime()).toBeGreaterThan(Date.now() + 6 * 24 * HOUR)

    await testPrisma.territory.create({ data: { code: uid('t'), name: 'Район', bonusCode: 'WORK_SALARY', bonusValue: 0.1, ownerClanId: blue.clan.id, status: 'CONTROLLED' } })
    expect(await TerritoriesService.bonusesForClan(blue.clan.id)).toEqual({})
    expect(await testPrisma.character.findUniqueOrThrow({ where: { id: red.boss.character.id } })).toMatchObject({ status: 'ACTIVE' })

    // Гость пишет на стене; хозяева на своей — нет; больше пяти — нельзя.
    const guest = await player('guest')
    for (let i = 0; i < 5; i++) await HouseSiegeService.writeOnWall(guest.character.id, blue.clan.id, `Тут были ${i}`)
    await expect(HouseSiegeService.writeOnWall(guest.character.id, blue.clan.id, 'шестая')).rejects.toMatchObject({ statusCode: 409 })
    await expect(HouseSiegeService.writeOnWall(blue.boss.character.id, blue.clan.id, 'своя')).rejects.toMatchObject({ statusCode: 422 })
    const view = await HouseSiegeService.view(guest.character.id, blue.clan.id)
    expect(view.wall).toHaveLength(5)
    expect(view.bonusesOff).toBe(true)

    // Ремонт из общака возвращает прочность.
    const repaired = await HouseSiegeService.repair(blue.boss.character.id)
    expect(repaired).toMatchObject({ durability: 100, cost: 2000, treasury: 18_000 })

    // Повторная осада — через неделю.
    const again = await HouseSiegeService.view(red.boss.character.id, blue.clan.id)
    expect(again.canFile).toBe(false)
    expect(again.fileBlocked).toMatch(/Следующую осаду/)
    // Дом тоже защищён неделю: другая бригада его не осадит.
    const green = await brigade('g2')
    expect((await HouseSiegeService.view(green.boss.character.id, blue.clan.id)).fileBlocked).toMatch(/уже нападали/)
    await testPrisma.houseSiege.update({ where: { id: filed.siegeId }, data: { finishedAt: new Date(Date.now() - (S.cooldownDays * 24 + 1) * HOUR) } })
    expect((await HouseSiegeService.view(green.boss.character.id, blue.clan.id)).canFile).toBe(true)
  })

  it('бой осады: отбитая осада даёт нападавшим травму, и в бой с ней нельзя', async () => {
    const red = await brigade('r3')
    const blue = await brigade('b3')
    const filed = await HouseSiegeService.file(red.boss.character.id, blue.clan.id)
    await ChatService.touch(red.boss.character.id)
    await ChatService.touch(blue.boss.character.id)
    await expire(filed.siegeId)
    await runHouseSieges()

    const siege = await testPrisma.houseSiege.findUniqueOrThrow({ where: { id: filed.siegeId } })
    expect(siege.status).toBe('IN_BATTLE')
    const live = await BattleRedis.getState(siege.battleId!) as { obstacles?: { x: number; y: number }[]; participants: { side: number; position?: { x: number; y: number } }[] } | null
    expect(live).not.toBeNull()
    // Дима 02.12: на поле осады забор — стена, защитник стоит во дворе, а не на заборе.
    expect(live!.obstacles).toEqual(SIEGE_WALL.map(cell => ({ ...cell })))
    expect(live!.participants.find(p => p.side === 2)?.position).toEqual({ x: 8, y: 5 })
    const battle = await testPrisma.battle.findUniqueOrThrow({ where: { id: siege.battleId! }, include: { participants: true } })
    expect(battle.status).toBe('ACTIVE')
    expect(battle.participants.map(p => p.side).sort()).toEqual([1, 2])

    // Бой закончился победой обороны.
    const defender = battle.participants.find(p => p.side === 2)!
    await testPrisma.battle.update({ where: { id: battle.id }, data: { status: 'FINISHED', winnerParticipantId: defender.id, winnerId: defender.characterId } })
    await testPrisma.character.updateMany({ where: { id: { in: [red.boss.character.id, blue.boss.character.id] } }, data: { status: 'ACTIVE' } })
    await runHouseSieges()

    expect((await testPrisma.houseSiege.findUniqueOrThrow({ where: { id: filed.siegeId } })).status).toBe('DEFENDERS_WON')
    const attacker = await testPrisma.character.findUniqueOrThrow({ where: { id: red.boss.character.id } })
    expect(attacker.traumaUntil!.getTime()).toBeGreaterThan(Date.now() + 23 * HOUR)
    await expect(ApplicationsService.create(red.boss.user.id, { kind: 'DUEL' })).rejects.toThrow(/Кровавая травма/)
    expect((await testPrisma.clan.findUniqueOrThrow({ where: { id: blue.clan.id } })).houseDurability).toBe(100)
  })

  it('главарь может снять осаду до начала, и это тоже запускает паузу', async () => {
    const red = await brigade('r4')
    const blue = await brigade('b4')
    const filed = await HouseSiegeService.file(red.boss.character.id, blue.clan.id)
    await HouseSiegeService.cancel(red.boss.character.id, filed.siegeId)
    expect((await testPrisma.houseSiege.findUniqueOrThrow({ where: { id: filed.siegeId } })).status).toBe('CANCELLED')
    expect((await HouseSiegeService.view(red.boss.character.id, blue.clan.id)).fileBlocked).toMatch(/Следующую осаду/)
  })
})
