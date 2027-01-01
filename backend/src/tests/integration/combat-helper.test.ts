/**
 * Боевой помощник в настоящем бою с ботом (правка заказчика 21.10): выходит
 * с хозяином, пишется в журнал своим именем, получает опыт. Без подписки в
 * бой не выходит. С 28.10 он фигура на поле: его вызывают, он встаёт справа
 * от хозяина, ходит и бьёт сам, и по нему можно бить.
 */
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { BattleService, type LiveBattleState } from '../../modules/battles/battles.service'
import { BattleJournal } from '../../modules/battles/battle-journal'
import { HelpersService } from '../../modules/premium/helpers.service'
import { PremiumService, isGrantImplemented } from '../../modules/premium/premium.service'
import { PREMIUM_PRODUCTS } from '../../../prisma/economy-data'
import { BattleRedis, disconnectRedis, getRedis } from '../../shared/db/redis'
import { cleanDatabase, testPrisma, uid } from './helpers'

async function seedShop() {
  for (const p of PREMIUM_PRODUCTS) {
    await testPrisma.premiumProduct.create({
      data: {
        code: p.code, name: p.name, description: p.description, kind: p.kind,
        priceRub: p.priceRub, grantCode: p.grantCode, grantValue: p.grantValue, sortOrder: p.sortOrder,
        isActive: isGrantImplemented(p.grantCode),
      },
    })
  }
}

async function fighter(prefix: string, premium = true) {
  const login = uid(prefix)
  const user = await testPrisma.user.create({ data: { login, email: `${login}@test.local`, passwordHash: 'x' } })
  const character = await testPrisma.character.create({
    data: { userId: user.id, nickname: login.slice(0, 20), archetype: 'STREET', hpCurrent: 400, hpMax: 400, money: 10_000, dollars: 1_000, battleLevel: 3, status: 'ACTIVE' },
  })
  await testPrisma.characterStats.create({ data: { characterId: character.id } })
  if (premium) await PremiumService.grant({ characterId: character.id, productCode: 'prem_sub_30' })
  return { user, character }
}

/** Ставит бойцов вплотную: проверяем помощника, а не подход к цели. */
async function closeIn(battleId: string) {
  const state = (await BattleRedis.getState<LiveBattleState>(battleId))!
  const [a, b] = state.participants
  b.position = { x: a.position.x + 1, y: a.position.y }
  await BattleRedis.setState(battleId, state)
}

describe('боевой помощник в бою', () => {
  beforeAll(async () => { await testPrisma.$connect(); await getRedis().ping() })
  beforeEach(async () => {
    await cleanDatabase()
    await testPrisma.premiumPurchase.deleteMany()
    await testPrisma.premiumProduct.deleteMany()
    await seedShop()
  })
  afterAll(async () => { vi.restoreAllMocks(); await testPrisma.$disconnect(); await disconnectRedis() })

  it('выходит с хозяином, бьёт и принимает удары, пишется в журнал и получает опыт', async () => {
    const a = await fighter('master')
    const hired = await HelpersService.hire(a.character.id, 'Рекс', '', 'COMBAT')
    await HelpersService.setTactic(a.character.id, hired.id, 'DEFENSIVE')
    // Заметно повысить шанс перехвата нельзя без кода — фиксируем случайность:
    // 0.1 — удар помощника проходит, защитная тактика перехватывает.
    const random = vi.spyOn(Math, 'random').mockReturnValue(0.1)

    const { battleId } = await BattleService.startPve(a.user.id, 'training_bandit')
    const started = (await BattleRedis.getState<LiveBattleState>(battleId))!
    expect(started.participants.find(p => p.characterId === a.character.id)!.helper).toMatchObject({ name: 'Рекс', tactic: 'DEFENSIVE', alive: true, level: 1 })
    await closeIn(battleId)
    // До вызова помощника на поле нет; вызванный встаёт справа от хозяина
    // (клетка вплотную занята ботом — значит, следующая) и рядом с ботом.
    expect(started.participants.find(p => p.characterId === a.character.id)!.helper!.summoned).toBeFalsy()
    const owner = started.participants.find(p => p.characterId === a.character.id)!
    const summoned = await BattleService.summonCompanion(battleId, a.user.id, 'helper')
    expect(summoned.position).toEqual({ x: owner.position.x + 2, y: owner.position.y })
    await expect(BattleService.summonCompanion(battleId, a.user.id, 'helper')).rejects.toMatchObject({ statusCode: 409 })
    await expect(BattleService.summonCompanion(battleId, a.user.id, 'dog')).rejects.toMatchObject({ statusCode: 409 })

    let over = false
    for (let i = 0; i < 30 && !over; i++) {
      const res = await BattleService.submitAction(a.user.id, battleId, {
        action: 'attack', stance: 'mixed', attackZones: ['CHEST'], attackHands: ['LEFT_HAND'], blockZones: ['HEAD', 'CHEST'],
      }) as { battleOver?: boolean }
      over = !!res.battleOver
    }
    random.mockRestore()

    const helperTurns = await testPrisma.battleTurn.count({ where: { battleId, actorHelperId: hired.id } })
    expect(helperTurns).toBeGreaterThan(0)
    const journal = await BattleJournal.page(battleId, 1)
    expect(journal.items.some(l => l.actor === 'Рекс (помощник)' && l.side === 1)).toBe(true)

    if (over) {
      const after = await testPrisma.helper.findUniqueOrThrow({ where: { id: hired.id } })
      expect(after.combatExp).toBeGreaterThan(0)
    }
  })

  it('бот бьёт вызванного помощника, если тот ближе хозяина (Дима 10.11)', async () => {
    const a = await fighter('bothit')
    const hired = await HelpersService.hire(a.character.id, 'Шарик', '', 'COMBAT')
    const random = vi.spyOn(Math, 'random').mockReturnValue(0.1)
    const { battleId } = await BattleService.startPve(a.user.id, 'training_bandit')
    await BattleService.summonCompanion(battleId, a.user.id, 'helper')
    const state = (await BattleRedis.getState<LiveBattleState>(battleId))!
    const owner = state.participants.find(p => p.characterId === a.character.id)!
    const bot = state.participants.find(p => p.botId)!
    owner.position = { x: 2, y: 5 }
    owner.helper!.position = { x: 5, y: 5 }
    bot.position = { x: 6, y: 5 }
    await BattleRedis.setState(battleId, state)
    await BattleService.submitAction(a.user.id, battleId, { action: 'block', stance: 'defense4', attackZones: [], attackHands: [], blockZones: ['HEAD', 'CHEST', 'BELLY', 'LEGS'] })
    random.mockRestore()
    expect(await testPrisma.battleTurn.count({ where: { battleId, actorBotId: { not: null }, targetHelperId: hired.id } })).toBeGreaterThan(0)
    expect(await testPrisma.battleTurn.count({ where: { battleId, actorBotId: { not: null }, targetCharId: a.character.id } })).toBe(0)
  })

  it('хозяина выбили, а помощник на поле — бой не обрывается, помощник доигрывает', async () => {
    const a = await fighter('lastman')
    const hired = await HelpersService.hire(a.character.id, 'Тузик', '', 'COMBAT')
    const random = vi.spyOn(Math, 'random').mockReturnValue(0.1)
    const { battleId } = await BattleService.startPve(a.user.id, 'training_bandit')
    await BattleService.summonCompanion(battleId, a.user.id, 'helper')
    const state = (await BattleRedis.getState<LiveBattleState>(battleId))!
    const owner = state.participants.find(p => p.characterId === a.character.id)!
    const bot = state.participants.find(p => p.botId)!
    owner.position = { x: 4, y: 5 }
    bot.position = { x: 5, y: 5 }
    owner.helper!.position = { x: 6, y: 5 }
    owner.hpCurrent = 1
    await BattleRedis.setState(battleId, state)
    const res = await BattleService.submitAction(a.user.id, battleId, { action: 'attack', stance: 'attack2', attackZones: ['CHEST', 'CHEST'], attackHands: ['LEFT_HAND', 'RIGHT_HAND'], blockZones: [] }) as { battleOver?: boolean }
    random.mockRestore()
    // За обычный раунд помощник ходит один раз; больше — значит, бой доигрывался после выбитого хозяина.
    expect(await testPrisma.battleTurn.count({ where: { battleId, actorHelperId: hired.id } })).toBeGreaterThan(1)
    expect(res.battleOver).toBe(true)
  })

  it('смена тактики в бою действует и запоминается', async () => {
    const a = await fighter('tactic')
    const hired = await HelpersService.hire(a.character.id, 'Бим', '', 'COMBAT')
    const { battleId } = await BattleService.startPve(a.user.id, 'training_bandit')
    await BattleService.setHelperTactic(battleId, a.user.id, 'ATTACK')
    const state = (await BattleRedis.getState<LiveBattleState>(battleId))!
    expect(state.participants.find(p => p.characterId === a.character.id)!.helper!.tactic).toBe('ATTACK')
    expect((await testPrisma.helper.findUniqueOrThrow({ where: { id: hired.id } })).tactic).toBe('ATTACK')
  })

  it('без подписки помощник в бой не выходит; рабочий помощник — тоже', async () => {
    const a = await fighter('nosub')
    await HelpersService.hire(a.character.id, 'Шарик', '', 'COMBAT')
    await testPrisma.character.update({ where: { id: a.character.id }, data: { premiumExpiresAt: new Date(Date.now() - 1000), isPremium: false } })
    const { battleId } = await BattleService.startPve(a.user.id, 'training_bandit')
    const state = (await BattleRedis.getState<LiveBattleState>(battleId))!
    expect(state.participants.find(p => p.characterId === a.character.id)!.helper).toBeUndefined()

    const b = await fighter('worker')
    await HelpersService.hire(b.character.id, 'Работяга', 'scrap_collector', 'WORK')
    const second = await BattleService.startPve(b.user.id, 'training_bandit')
    const st2 = (await BattleRedis.getState<LiveBattleState>(second.battleId))!
    expect(st2.participants.find(p => p.characterId === b.character.id)!.helper).toBeUndefined()
  })

  it('первый помощник с неоплаченной арендой в бой не выходит (Дима 15.11)', async () => {
    const a = await fighter('rent')
    const hired = await HelpersService.hire(a.character.id, 'Шарик', '', 'COMBAT')
    await testPrisma.helper.update({ where: { id: hired.id }, data: { rentPaidUntil: new Date(Date.now() - 1000) } })
    const { battleId } = await BattleService.startPve(a.user.id, 'training_bandit')
    const state = (await BattleRedis.getState<LiveBattleState>(battleId))!
    expect(state.participants.find(p => p.characterId === a.character.id)!.helper).toBeUndefined()
  })

  it('тактику можно менять только боевому помощнику', async () => {
    const a = await fighter('kind')
    const worker = await HelpersService.hire(a.character.id, 'Работяга', 'scrap_collector', 'WORK')
    await expect(HelpersService.setTactic(a.character.id, worker.id, 'ATTACK')).rejects.toMatchObject({ statusCode: 422 })
  })

  it('в групповом бою бьёт цель хозяина и пишется в журнал за его сторону', async () => {
    const a = await fighter('teamA')
    const b = await fighter('teamB', false)
    const hired = await HelpersService.hire(a.character.id, 'Тузик', '', 'COMBAT')
    await HelpersService.setTactic(a.character.id, hired.id, 'ATTACK')
    const random = vi.spyOn(Math, 'random').mockReturnValue(0.1)
    const { battleId } = await BattleService.createTeamBattle(a.user.id, 1)
    await BattleService.joinTeamBattle(b.user.id, battleId, 2)
    await BattleService.startTeamBattle(a.user.id, battleId)
    await closeIn(battleId)
    await BattleService.summonCompanion(battleId, a.user.id, 'helper')
    const turn = { action: 'attack', stance: 'mixed' as const, attackZones: ['CHEST' as const], attackHands: ['LEFT_HAND' as const], blockZones: ['HEAD' as const, 'LEFT_ARM' as const] }
    for (let i = 0; i < 6; i++) {
      const state = await BattleRedis.getState<LiveBattleState>(battleId)
      if (!state || state.status !== 'active') break
      await BattleService.submitAction(a.user.id, battleId, turn)
      const res = await BattleService.submitAction(b.user.id, battleId, turn) as { battleOver?: boolean }
      if (res.battleOver) break
    }
    random.mockRestore()
    expect(await testPrisma.battleTurn.count({ where: { battleId, actorHelperId: hired.id, targetCharId: b.character.id } })).toBeGreaterThan(0)
    const journal = await BattleJournal.page(battleId, 1)
    expect(journal.items.some(l => l.actor === 'Тузик (помощник)' && l.side === 1)).toBe(true)
  })

  it('по чужому помощнику на поле можно ударить, выбитый уходит с поля', async () => {
    const a = await fighter('ownerA')
    const b = await fighter('hitterB', false)
    await HelpersService.hire(a.character.id, 'Барбос', '', 'COMBAT')
    const { battleId } = await BattleService.createTeamBattle(a.user.id, 1)
    await BattleService.joinTeamBattle(b.user.id, battleId, 2)
    await BattleService.startTeamBattle(a.user.id, battleId)
    const state = (await BattleRedis.getState<LiveBattleState>(battleId))!
    const [pa, pb] = state.participants
    // Хозяин далеко, помощник встанет справа от него, а B — вплотную к помощнику.
    pa.position = { x: 1, y: 5 }
    pb.position = { x: 3, y: 5 }
    await BattleRedis.setState(battleId, state)
    const cell = (await BattleService.summonCompanion(battleId, a.user.id, 'helper')).position
    expect(cell).toEqual({ x: 2, y: 5 })
    const random = vi.spyOn(Math, 'random').mockReturnValue(0.1)
    for (let i = 0; i < 12; i++) {
      const live = (await BattleRedis.getState<LiveBattleState>(battleId))!
      if (live.status !== 'active') break
      if (!live.participants.find(p => p.participantId === pa.participantId)!.helper!.alive) break
      await BattleService.submitAction(a.user.id, battleId, { action: 'attack', stance: 'defense4', attackZones: [], attackHands: [], blockZones: ['HEAD', 'CHEST', 'LEFT_ARM', 'RIGHT_ARM'] })
      await BattleService.submitAction(b.user.id, battleId, {
        action: 'attack', stance: 'mixed', attackZones: ['CHEST'], attackHands: ['LEFT_HAND'], blockZones: ['HEAD'],
        targetParticipantId: `helper:${pa.participantId}`,
      })
    }
    random.mockRestore()
    const hits = await testPrisma.battleTurn.count({ where: { battleId, actorCharId: b.character.id, targetHelperId: { not: null } } })
    expect(hits).toBeGreaterThan(0)
    const live = await BattleRedis.getState<LiveBattleState>(battleId)
    const helper = live?.participants.find(p => p.participantId === pa.participantId)?.helper
    if (helper) expect(helper.hp).toBeLessThan(helper.hpMax)
  })

  it('в дуэли помощник выходит по вызову, бьёт соперника и растёт (Дима 02.01)', async () => {
    const a = await fighter('duelA')
    await HelpersService.hire(a.character.id, 'Пират', '', 'COMBAT')
    const b = await fighter('duelB', false)
    const { battleId } = await BattleService.createPvpDuel(a.user.id)
    await BattleService.acceptPvpDuel(b.user.id, battleId)
    await expect(BattleService.summonCompanion(battleId, b.user.id, 'helper')).rejects.toMatchObject({ statusCode: 409 })
    await BattleService.summonCompanion(battleId, a.user.id, 'helper')
    const live = (await BattleRedis.getState<LiveBattleState>(battleId))!
    const pa = live.participants.find(p => p.characterId === a.character.id)!
    const pb = live.participants.find(p => p.characterId === b.character.id)!
    pa.position = { x: 3, y: 5 }; pa.helper!.position = { x: 4, y: 5 }; pb.position = { x: 5, y: 5 }
    live.obstacles = []
    await BattleRedis.setState(battleId, live)
    const random = vi.spyOn(Math, 'random').mockReturnValue(0.5)
    await BattleService.submitAction(a.user.id, battleId, { action: 'block', stance: 'defense4' })
    await BattleService.submitAction(b.user.id, battleId, {
      action: 'attack', stance: 'mixed', attackZones: ['CHEST'], attackHands: ['LEFT_HAND'], blockZones: ['HEAD'],
      targetParticipantId: `helper:${pa.participantId}`,
    })
    random.mockRestore()
    const turns = await testPrisma.battleTurn.findMany({ where: { battleId, action: 'ATTACK' } })
    const bite = turns.find(t => t.actorHelperId === pa.helper!.id)
    expect(bite?.targetCharId).toBe(b.character.id)
    expect(turns.some(t => t.actorCharId === b.character.id && t.targetHelperId === pa.helper!.id)).toBe(true)
    const after = (await BattleRedis.getState<LiveBattleState>(battleId))!.participants.find(p => p.characterId === b.character.id)!
    expect(after.hpCurrent).toBe(pb.hpCurrent - bite!.finalDamage)
    // Соперник сдался: опыт за бой идёт и помощнику.
    await BattleService.submitAction(b.user.id, battleId, { action: 'surrender' })
    expect((await testPrisma.helper.findUniqueOrThrow({ where: { id: pa.helper!.id } })).combatExp).toBe(bite!.finalDamage + 20)
  })

  it('хозяина в дуэли выбили, а помощник на поле: бой идёт, помощник может победить', async () => {
    const a = await fighter('lastA')
    await HelpersService.hire(a.character.id, 'Пират', '', 'COMBAT')
    const b = await fighter('lastB', false)
    const { battleId } = await BattleService.createPvpDuel(a.user.id)
    await BattleService.acceptPvpDuel(b.user.id, battleId)
    await BattleService.summonCompanion(battleId, a.user.id, 'helper')
    const live = (await BattleRedis.getState<LiveBattleState>(battleId))!
    const pa = live.participants.find(p => p.characterId === a.character.id)!
    const pb = live.participants.find(p => p.characterId === b.character.id)!
    pa.position = { x: 3, y: 5 }; pa.helper!.position = { x: 4, y: 5 }; pb.position = { x: 5, y: 5 }
    pa.isAlive = false; pa.hpCurrent = 0; pa.helper!.tactic = 'ATTACK'
    live.obstacles = []
    await BattleRedis.setState(battleId, live)
    const random = vi.spyOn(Math, 'random').mockReturnValue(0.5)
    // Выбитый не ходит: раунд идёт по ходу одного соперника, и бой не кончается.
    await BattleService.submitAction(b.user.id, battleId, { action: 'block', stance: 'defense4' })
    const next = (await BattleRedis.getState<LiveBattleState>(battleId))!
    expect(next.roundNumber).toBe(2)
    expect(await testPrisma.battleTurn.count({ where: { battleId, actorCharId: a.character.id } })).toBe(0)
    next.participants.find(p => p.characterId === b.character.id)!.hpCurrent = 5
    await BattleRedis.setState(battleId, next)
    await BattleService.submitAction(b.user.id, battleId, { action: 'block', stance: 'defense4' })
    random.mockRestore()
    const row = await testPrisma.battle.findUniqueOrThrow({ where: { id: battleId } })
    expect(row).toMatchObject({ status: 'FINISHED', winnerId: a.character.id })
  })

  it('в засаду помощника не берут', async () => {
    const a = await fighter('ambA')
    await HelpersService.hire(a.character.id, 'Пират', '', 'COMBAT')
    const b = await fighter('ambB', false)
    const battle = await testPrisma.battle.create({ data: { type: 'PVP_DUEL', status: 'WAITING_PLAYERS' } })
    for (const [side, f] of [[1, a], [2, b]] as const) {
      await testPrisma.battleParticipant.create({ data: { battleId: battle.id, characterId: f.character.id, side, hpMax: 100, hpCurrent: 100 } })
    }
    await BattleService.beginDuelState(battle.id, { ambush: { attackerId: a.character.id, targetId: b.character.id, surprise: false } })
    expect((await BattleRedis.getState<LiveBattleState>(battle.id))!.participants.every(p => !p.helper && !p.dog)).toBe(true)
    await expect(BattleService.summonCompanion(battle.id, a.user.id, 'helper')).rejects.toMatchObject({ statusCode: 409 })
  })
})
