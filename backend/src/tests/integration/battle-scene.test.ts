import { randomUUID } from 'node:crypto'
import { afterAll, beforeEach, describe, expect, it } from 'vitest'
import { cleanDatabase, testPrisma, uid } from './helpers'
import { BattleService } from '../../modules/battles/battles.service'

// Дима 29.11: бои за Дом бригад идут на своём поле «ПБ 3».
describe('поле боя по месту', () => {
  beforeEach(async () => { await cleanDatabase() })
  afterAll(async () => { await testPrisma.$disconnect() })

  async function finishedBattle() {
    const login = uid('scene')
    const user = await testPrisma.user.create({ data: { login, email: `${login}@test.local`, passwordHash: 'x' } })
    const c = await testPrisma.character.create({ data: { userId: user.id, nickname: login, archetype: 'WORKER', hpCurrent: 80, hpMax: 80 } })
    const battle = await testPrisma.battle.create({ data: { type: 'CLAN', status: 'FINISHED', levelMin: 1, levelMax: 99, finishedAt: new Date() } })
    await testPrisma.battleParticipant.create({ data: { battleId: battle.id, characterId: c.id, side: 1, hpMax: 80, hpCurrent: 80 } })
    return { userId: user.id, battleId: battle.id, characterId: c.id }
  }

  it('осада Дома бригад отдаёт HOUSE_SIEGE и бойцу, и зрителю', async () => {
    const { userId, battleId, characterId } = await finishedBattle()
    await testPrisma.houseSiege.create({ data: {
      attackerClanId: randomUUID(), defenderClanId: randomUUID(), filedByCharacterId: characterId,
      startsAt: new Date(), status: 'DEFENDERS_WON', battleId,
    } })
    expect((await BattleService.getBattle(battleId, userId)).scene).toBe('HOUSE_SIEGE')
    expect((await BattleService.watchBattle(battleId, userId)).battle.scene).toBe('HOUSE_SIEGE')
  })

  it('обычный бой остаётся на общем поле', async () => {
    const { userId, battleId } = await finishedBattle()
    expect((await BattleService.getBattle(battleId, userId)).scene).toBeNull()
    expect((await BattleService.watchBattle(battleId, userId)).battle.scene).toBeNull()
  })
})
