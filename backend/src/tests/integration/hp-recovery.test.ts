import { afterAll, beforeEach, describe, expect, it } from 'vitest'
import { runHpRecovery, RECOVERY_SECONDS_STANDARD, TICK_MS } from '../../workers/hp-recovery.worker'
import { getRedis } from '../../shared/db/redis'
import { cleanDatabase, testPrisma, uid } from './helpers'

// 28.11 (Дима): «1 в конце быть не может, хп кратно 5». Восстановление копится
// и прибавляется пятёрками, скорость прежняя: с нуля до полного за 30 минут.
describe('восстановление здоровья шагом 5', () => {
  beforeEach(async () => { await cleanDatabase() })
  afterAll(async () => { await testPrisma.$disconnect() })

  async function hero(hpCurrent: number, hpMax: number) {
    const login = uid('regen')
    const user = await testPrisma.user.create({ data: { login, email: `${login}@test.local`, passwordHash: 'x' } })
    const c = await testPrisma.character.create({ data: { userId: user.id, nickname: login, archetype: 'WORKER', hpCurrent, hpMax } })
    await getRedis().del(`hp:regen:${c.id}`)
    return c
  }
  const hp = async (id: string) => (await testPrisma.character.findUniqueOrThrow({ where: { id } })).hpCurrent

  it('прибавляет только пятёрками и с прежней скоростью', async () => {
    const c = await hero(40, 100)
    const perTick = 100 / RECOVERY_SECONDS_STANDARD * (TICK_MS / 1000) // 0,56 HP за тик
    const ticksForFive = Math.ceil(5 / perTick) // 9 тиков
    for (let i = 1; i < ticksForFive; i++) {
      await runHpRecovery()
      expect(await hp(c.id)).toBe(40)
    }
    await runHpRecovery()
    expect(await hp(c.id)).toBe(45)
    for (let i = 0; i < 200; i++) await runHpRecovery()
    const after = await hp(c.id)
    expect(after % 5).toBe(0)
    expect(after).toBe(100)
  })

  it('старое значение не кратное 5 выравнивает, а не тащит дальше', async () => {
    const c = await hero(83, 100)
    for (let i = 0; i < 9; i++) await runHpRecovery()
    expect(await hp(c.id)).toBe(85)
  })
})
