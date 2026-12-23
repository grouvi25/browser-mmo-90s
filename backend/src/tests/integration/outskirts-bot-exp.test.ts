/**
 * Дима 15.12: «опыт ботов лесных не привязан к уличным ботам, лесных ботов можно
 * бить постоянно». Бой с ботом пригорода не режет опыт суточным «антифармом»
 * и не прибавляет к счётчику уличных ботов.
 */
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import { BalanceConfig } from '../../config/balance.config'
import { BattleService } from '../../modules/battles/battles.service'
import { CharactersRepository } from '../../modules/characters/characters.repository'
import { AntiFarmRedis, BattleRedis, disconnectRedis } from '../../shared/db/redis'
import { cleanDatabase, testPrisma, uid } from './helpers'

describe('опыт с ботов пригорода без антифарма', () => {
  beforeAll(async () => testPrisma.$connect())
  beforeEach(async () => cleanDatabase())
  afterAll(async () => {
    await testPrisma.$disconnect()
    await disconnectRedis()
  })

  async function fighter() {
    const login = uid('forest')
    const user = await testPrisma.user.create({ data: { login, email: `${login}@test.local`, passwordHash: 'x' } })
    const character = await testPrisma.character.create({
      data: { userId: user.id, nickname: login, archetype: 'STREET', hpCurrent: 100, hpMax: 100, money: 1_000, battleLevel: 3, battleExp: BalanceConfig.battleExp.levelThresholds[2], status: 'ACTIVE' },
    })
    await testPrisma.characterStats.create({ data: { characterId: character.id } })
    return { user, character }
  }

  /** Бой выигран игроком: тот же путь начисления, что после последнего удара. */
  async function win(userId: string, opts: { outskirts?: boolean }) {
    const { battleId } = await BattleService.startPve(userId, 'training_bandit', opts)
    const state = (await BattleRedis.getState(battleId))!
    const char = (await CharactersRepository.findByUserId(userId))!
    const playerPart = state.participants.find(p => p.characterId === char.id)!
    const botPart = state.participants.find(p => p.botId)!
    botPart.isAlive = false
    playerPart.damageDealt = 50
    const bot = (await testPrisma.bot.findUniqueOrThrow({ where: { id: botPart.botId! } }))
    await BattleService._finishPveBattle(battleId, state, char, bot as never, playerPart, botPart, char.id, null, 1)
    return { battleId, state }
  }

  it('бой в пригороде помечен и не трогает суточный счётчик, уличный — трогает', async () => {
    const { user, character } = await fighter()
    const forest = await win(user.id, { outskirts: true })
    expect(forest.state.outskirts).toBe(true)
    expect(await AntiFarmRedis.getPveKills(character.id)).toBe(0)

    const street = await win(user.id, {})
    expect(street.state.outskirts).toBeUndefined()
    expect(await AntiFarmRedis.getPveKills(character.id)).toBe(1)

    // После уличных побед опыт за лесного бота не урезан.
    for (let i = 0; i < 5; i++) await AntiFarmRedis.incrementPveKills(character.id)
    const before = (await testPrisma.character.findUniqueOrThrow({ where: { id: character.id } })).battleExp
    await win(user.id, { outskirts: true })
    const forestExp = (await testPrisma.character.findUniqueOrThrow({ where: { id: character.id } })).battleExp - before
    const before2 = (await testPrisma.character.findUniqueOrThrow({ where: { id: character.id } })).battleExp
    await win(user.id, {})
    const streetExp = (await testPrisma.character.findUniqueOrThrow({ where: { id: character.id } })).battleExp - before2
    expect(forestExp).toBeGreaterThan(0)
    expect(streetExp).toBeLessThan(forestExp)
  })
})
