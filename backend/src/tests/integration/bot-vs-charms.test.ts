/**
 * №284: антиметкость 280% не давала попасть игроку со стволом, а бот её не замечал.
 * Настоящий бой с ботом по раундам, а не одни формулы.
 */
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import { BattleService } from '../../modules/battles/battles.service'
import { disconnectRedis, getRedis } from '../../shared/db/redis'
import { cleanDatabase, testPrisma, uid } from './helpers'

describe('минусы игрока в бою с ботом (№284)', () => {
  beforeAll(async () => { await testPrisma.$connect(); await getRedis().ping() })
  beforeEach(async () => { await cleanDatabase(); await getRedis().flushdb() })
  afterAll(async () => { await testPrisma.$disconnect(); await disconnectRedis() })

  async function shotsAt(antiAccuracyPoints: number) {
    const login = uid('antiacc')
    const user = await testPrisma.user.create({ data: { login, email: `${login}@test.local`, passwordHash: 'x' } })
    const character = await testPrisma.character.create({
      data: { userId: user.id, nickname: login.slice(0, 20), archetype: 'ATHLETE', hpCurrent: 100_000, hpMax: 100_000, battleLevel: 10 },
    })
    await testPrisma.characterStats.create({ data: { characterId: character.id, str: 5, agi: 1, rea: 1, acc: 1, end: 5, luck: 1, agr: 1, auth: 1 } })
    const ring = await testPrisma.itemTemplate.create({ data: { code: uid('ring'), name: 'Кольцо', type: 'ACCESSORY', weight: 0, durabilityMax: 100, priceBase: 50 } })
    await testPrisma.itemInstance.create({
      data: {
        templateId: ring.id, ownerId: character.id, durabilityCurrent: 100, durabilityMax: 100, weight: 0, sourceType: 'CRAFTED', isEquipped: true,
        bonuses: { stats: {}, charms: {}, mastery: {}, minusCharms: {}, minusMastery: { accuracy: antiAccuracyPoints } },
      },
    })
    // Ловкость бота намного выше: без антиметкости он попадает всегда.
    const bot = await testPrisma.bot.create({
      data: {
        code: uid('gunner'), name: 'Стрелок', battleLevel: 10, hpMax: 100_000,
        stats: { str: 5, agi: 200, rea: 1, acc: 5, end: 5, luck: 1, agr: 1 },
        equipment: { weapon: { minDamage: 20, maxDamage: 30, accuracy: 0.78, maxRange: 10 } },
      },
    })
    const { battleId } = await BattleService.startPve(user.id, bot.code) as { battleId: string }
    for (let round = 0; round < 14; round++) {
      await BattleService.submitAction(user.id, battleId, { action: 'block', stance: 'defense4', attackZones: [], blockZones: [] })
    }
    const shots = await testPrisma.battleTurn.findMany({ where: { battleId, actorBotId: bot.id, action: 'ATTACK' } })
    return { shots: shots.length, hits: shots.filter(t => t.hit).length }
  }

  it('280% антиметкости: бот со стволом не попал ни разу, без неё попадает каждым выстрелом', async () => {
    const naked = await shotsAt(0)
    expect(naked.shots).toBeGreaterThan(3)
    expect(naked.hits).toBe(naked.shots)
    const guarded = await shotsAt(56)
    expect(guarded.shots).toBeGreaterThan(3)
    expect(guarded.hits).toBe(0)
  }, 60_000)
})
