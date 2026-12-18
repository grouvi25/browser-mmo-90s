/**
 * Дима 18.12: «собака должна… так же ломать вещи, как попадание от игрока».
 * Удар помощника и собаки попадает в зону и ранит её: третье попадание
 * сбивает броню или выбивает оружие. Настоящий бой с ботом по раундам.
 */
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import { BattleService, type LiveBattleState } from '../../modules/battles/battles.service'
import { BattleJournal, describeTurn } from '../../modules/battles/battle-journal'
import { HelpersService } from '../../modules/premium/helpers.service'
import { PremiumService, isGrantImplemented } from '../../modules/premium/premium.service'
import { PREMIUM_PRODUCTS } from '../../../prisma/economy-data'
import { BattleRedis, disconnectRedis, getRedis } from '../../shared/db/redis'
import { cleanDatabase, testPrisma, uid } from './helpers'

describe('удар фигуры ранит зону, как удар игрока (Дима 18.12)', () => {
  beforeAll(async () => { await testPrisma.$connect(); await getRedis().ping() })
  beforeEach(async () => {
    await cleanDatabase()
    await testPrisma.premiumPurchase.deleteMany()
    await testPrisma.premiumProduct.deleteMany()
    for (const p of PREMIUM_PRODUCTS) {
      await testPrisma.premiumProduct.create({ data: { code: p.code, name: p.name, description: p.description, kind: p.kind, priceRub: p.priceRub, grantCode: p.grantCode, grantValue: p.grantValue, sortOrder: p.sortOrder, isActive: isGrantImplemented(p.grantCode) } })
    }
  })
  afterAll(async () => { await testPrisma.$disconnect(); await disconnectRedis() })

  it('помощник бьёт бота в зоны, раны копятся, сбитое видно в журнале', async () => {
    const login = uid('wounds')
    const user = await testPrisma.user.create({ data: { login, email: `${login}@test.local`, passwordHash: 'x' } })
    const character = await testPrisma.character.create({
      data: { userId: user.id, nickname: login.slice(0, 20), archetype: 'STREET', hpCurrent: 100_000, hpMax: 100_000, money: 10_000, dollars: 1_000, battleLevel: 3, status: 'ACTIVE' },
    })
    await testPrisma.characterStats.create({ data: { characterId: character.id } })
    await PremiumService.grant({ characterId: character.id, productCode: 'prem_sub_30' })
    const hired = await HelpersService.hire(character.id, 'Рекс', '', 'COMBAT')
    await HelpersService.setTactic(character.id, hired.id, 'ATTACK')
    const bot = await testPrisma.bot.create({
      data: { code: uid('dummy'), name: 'Чучело', battleLevel: 3, hpMax: 1_000_000, stats: { str: 1, agi: 1, rea: 1, acc: 1, end: 1, luck: 1, agr: 1 }, equipment: { weapon: { minDamage: 1, maxDamage: 1, accuracy: 0.1, maxRange: 1 } } },
    })
    const { battleId } = await BattleService.startPve(user.id, bot.code)
    await BattleService.summonCompanion(battleId, user.id, 'helper')
    const state = (await BattleRedis.getState<LiveBattleState>(battleId))!
    const owner = state.participants.find(p => p.characterId === character.id)!
    const target = state.participants.find(p => p.botId)!
    owner.position = { x: 2, y: 5 }
    owner.helper!.position = { x: 5, y: 5 }
    target.position = { x: 6, y: 5 }
    await BattleRedis.setState(battleId, state)
    for (let round = 0; round < 25; round++) {
      await BattleService.submitAction(user.id, battleId, { action: 'block', stance: 'defense4', attackZones: [], attackHands: [], blockZones: ['HEAD', 'CHEST', 'LEFT_ARM', 'LEGS'] })
    }
    const strikes = await testPrisma.battleTurn.findMany({ where: { battleId, actorHelperId: hired.id, action: 'ATTACK', hit: true } })
    expect(strikes.length).toBeGreaterThan(5)
    expect(strikes.every(t => t.zone !== null)).toBe(true)
    const after = (await BattleRedis.getState<LiveBattleState>(battleId))!
    const wounds = after.participants.find(p => p.botId)!.wounds ?? {}
    expect(Object.values(wounds).reduce((sum, n) => sum + (n ?? 0), 0)).toBeGreaterThan(5)
    expect(strikes.some(t => /сбита|выбито|выведена/.test(t.logLine ?? ''))).toBe(true)
    const journal = await BattleJournal.page(battleId, 1, 200)
    expect(journal.items.some(line => /сбита|выбито|выведена/.test(line.text))).toBe(true)
  }, 120_000)

  it('крит и удачный в журнале подписаны рукой', () => {
    const base = { action: 'ATTACK' as const, zone: 'HEAD' as const, hit: true, dodge: false, block: false, blockPierced: false, finalDamage: 50 }
    expect(describeTurn({ ...base, sourceHand: 'LEFT_HAND', crit: true }).text).toBe('крит левой в голову, −50 HP')
    expect(describeTurn({ ...base, sourceHand: 'RIGHT_HAND', crit: false, logLine: 'Удачный!' }).text).toBe('удачный правой в голову, −50 HP')
    expect(describeTurn({ ...base, sourceHand: 'RIGHT_HAND', crit: true, logLine: 'Удачный!' }).text).toBe('крито-удачный правой в голову, −50 HP')
  })
})
