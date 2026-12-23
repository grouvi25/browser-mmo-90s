/**
 * Первые бои новичка (задача 235, 23.12.2026).
 *
 * Живая база: 118 из 316 новичков замерзали в первом бою после двух пропусков,
 * не выиграл ни один. Проверяем на настоящем сервере, что бот ждёт, бой
 * начинается вплотную, после боя здоровье полное, а с 2-го уровня всё как было.
 */
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import { BalanceConfig } from '../../config/balance.config'
import { BattleService, type LiveBattleState } from '../../modules/battles/battles.service'
import { runBattleTimeout } from '../../workers/battle-timeout.worker'
import { BattleRedis, disconnectRedis } from '../../shared/db/redis'
import { cleanDatabase, testPrisma, uid } from './helpers'

const rules = BalanceConfig.pve.novice

describe('первые бои новичка', () => {
  beforeAll(async () => testPrisma.$connect())
  beforeEach(async () => cleanDatabase())
  afterAll(async () => {
    await testPrisma.$disconnect()
    await disconnectRedis()
  })

  async function fighter(data: { battleLevel?: number; battlesTotal?: number; hpCurrent?: number } = {}) {
    const login = uid('novice')
    const user = await testPrisma.user.create({ data: { login, email: `${login}@test.local`, passwordHash: 'x' } })
    const character = await testPrisma.character.create({
      data: { userId: user.id, nickname: login, archetype: 'WORKER', hpCurrent: 85, hpMax: 85, money: 1_000, status: 'ACTIVE', ...data },
    })
    await testPrisma.characterStats.create({ data: { characterId: character.id, str: 4, agi: 3, rea: 2, acc: 3, end: 4, luck: 1, agr: 1 } })
    return { userId: user.id, id: character.id }
  }
  const stateOf = async (battleId: string) => (await BattleRedis.getState<LiveBattleState>(battleId))!
  const charOf = (id: string) => testPrisma.character.findUniqueOrThrow({ where: { id } })
  /** Срок хода вышел, таймер сервера прошёл один раз. */
  const expire = async (battleId: string) => {
    const state = await stateOf(battleId)
    state.roundDeadline = Date.now() - 1
    await BattleRedis.setState(battleId, state)
    await runBattleTimeout()
  }

  it('первые бои начинаются вплотную, дальше на обычном расстоянии', async () => {
    const first = await fighter()
    const a = await stateOf((await BattleService.startPve(first.userId, 'training_bandit')).battleId)
    expect([a.novice, a.distance]).toEqual([true, 1])

    const later = await fighter({ battlesTotal: rules.closeStartBattles })
    const b = await stateOf((await BattleService.startPve(later.userId, 'training_bandit')).battleId)
    expect(b.novice).toBe(true)
    expect(b.distance).toBeGreaterThan(1)
  })

  it('со 2-го уровня и в пригороде правила прежние: второй пропуск замораживает', async () => {
    const grown = await fighter({ battleLevel: rules.maxLevel + 1 })
    const { battleId } = await BattleService.startPve(grown.userId, 'training_bandit')
    expect((await stateOf(battleId)).novice).toBeUndefined()
    await expire(battleId)
    await expire(battleId)
    expect((await stateOf(battleId)).participants.find(p => p.characterId)!.frozen).toBe(true)

    const forest = await fighter()
    const wild = await stateOf((await BattleService.startPve(forest.userId, 'training_bandit', { outskirts: true })).battleId)
    expect(wild.novice).toBeUndefined()
  })

  it('бот ждёт новичка: пропуски не бьют и не замораживают, потом ход принимается', async () => {
    const a = await fighter()
    const { battleId } = await BattleService.startPve(a.userId, 'training_bandit')
    for (let i = 0; i < 3; i++) await expire(battleId)
    const state = await stateOf(battleId)
    const me = state.participants.find(p => p.characterId)!
    expect([state.roundNumber, me.hpCurrent, me.frozen ?? false]).toEqual([1, 85, false])
    expect(state.roundDeadline).toBeGreaterThan(Date.now())

    await BattleService.submitAction(a.userId, battleId, {
      action: 'attack', stance: 'mixed', attackZones: ['HEAD'], attackHands: ['LEFT_HAND'], blockZones: ['HEAD', 'CHEST'],
    })
    const after = await stateOf(battleId)
    expect(after.roundNumber).toBe(2)
    expect(after.participants.find(p => p.characterId)!.missedTurns).toBe(0)
  })

  it('ушёл насовсем: бой закрывается сам, новичок свободен и здоров', async () => {
    const a = await fighter({ hpCurrent: 40 })
    const { battleId } = await BattleService.startPve(a.userId, 'training_bandit')
    for (let i = 0; i < rules.idleTurnsLimit; i++) await expire(battleId)
    expect((await testPrisma.battle.findUniqueOrThrow({ where: { id: battleId } })).status).toBe('FINISHED')
    const char = await charOf(a.id)
    expect(char.status).toBe('ACTIVE')
    expect(char.hpCurrent).toBe(char.hpMax)
  })

  async function finish(a: { userId: string; id: string }, won: boolean) {
    const { battleId } = await BattleService.startPve(a.userId, 'training_bandit')
    const state = await stateOf(battleId)
    const me = state.participants.find(p => p.characterId)!
    const foe = state.participants.find(p => p.botId)!
    me.damageDealt = 115
    me.hpCurrent = won ? 20 : 0
    const bot = await testPrisma.bot.findUniqueOrThrow({ where: { id: foe.botId! } })
    const char = await testPrisma.character.findUniqueOrThrow({ where: { id: a.id }, include: { stats: true, pets: true } })
    return await BattleService._finishPveBattle(battleId, state, char as never, bot as never, me, foe, won ? a.id : null, null, 1) as unknown as { expGain: number; novice?: { botCode: string; expLeft: number } }
  }

  it('после боя здоровье полное, за победу опыта больше, за поражение как было', async () => {
    const winner = await fighter()
    const plain = await fighter({ battleLevel: 2 })
    const mine = await finish(winner, true)
    const usual = await finish(plain, true)
    const char = await charOf(winner.id)
    expect(char.hpCurrent).toBe(char.hpMax)
    expect(mine.novice).toEqual({ botCode: 'training_bandit', expLeft: BalanceConfig.battleExp.levelThresholds[1] - mine.expGain })
    expect(usual.novice).toBeUndefined()
    expect((await charOf(plain.id)).hpCurrent).toBe(20)

    const loser = await fighter()
    const lost = await finish(loser, false)
    expect(lost.expGain).toBeLessThan(mine.expGain / 2)
    expect((await charOf(loser.id)).hpCurrent).toBe((await charOf(loser.id)).hpMax)
  })

  // Замер, не проверка: NOVICE_SIM=60 — сколько боёв выигрывает тот, кто просто жмёт готовую кнопку.
  it.runIf(process.env.NOVICE_SIM)('замер: новичок жмёт готовую кнопку', async () => {
    const total = Number(process.env.NOVICE_SIM)
    for (const armed of [true, false]) {
      let wins = 0, rounds = 0, exp = 0
      const template = armed ? await testPrisma.itemTemplate.create({ data: {
        code: uid('pistol'), name: 'Пистолет', type: 'WEAPON', weaponType: 'PISTOL', minDamage: 0, maxDamage: 0, maxRange: 3, optimalRange: 3, weaponAccuracy: 0.6, weight: 1, durabilityMax: 100, priceBase: 1000, sourceType: 'GOVERNMENT',
      } as never }) : null
      const pool: Awaited<ReturnType<typeof fighter>>[] = []
      for (let i = 0; i < total; i++) {
        const a = await fighter()
        if (template) await testPrisma.itemInstance.create({ data: { templateId: template.id, ownerId: a.id, durabilityCurrent: 100, durabilityMax: 100, weight: 1, isEquipped: true, armorSlot: 'LEFT_HAND', sourceType: 'GOVERNMENT', statAllocation: { MAX_DAMAGE: 12, MIN_DAMAGE: 8 } } as never })
        pool.push(a)
      }
      for (const a of pool) {
        const { battleId } = await BattleService.startPve(a.userId, 'training_bandit')
        for (;;) {
          const r = await BattleService.submitAction(a.userId, battleId, { action: 'attack', stance: 'mixed', attackZones: ['HEAD'], attackHands: ['LEFT_HAND'], blockZones: ['HEAD', 'CHEST'] }) as { battleOver?: boolean; result?: string; rounds?: number; expGain?: number }
          if (!r.battleOver) continue
          if (r.result === 'PVE_WIN') { wins++; exp += r.expGain ?? 0 }
          rounds += r.rounds ?? 0
          break
        }
      }
      console.log(`ЗАМЕР ${armed ? 'пистолет' : 'кулаки'}: побед ${wins}/${total}, раундов ${(rounds / total).toFixed(1)}, опыта за победу ${Math.round(exp / Math.max(1, wins))}`)
    }
  }, 120_000)
})
