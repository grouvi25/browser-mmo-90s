/**
 * Пригород (Дима 08.12): вход с уровня, ходьба только по проходимому, находка
 * поднимается рядом и один раз, норма в сутки; бот уводит в бой и пропадает с
 * карты до возврата; нападение на игрока рядом — дуэль.
 */
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import { BalanceConfig } from '../../config/balance.config'
import { OutskirtsService, type Find, type Mob } from '../../modules/outskirts/outskirts.service'
import { MAP } from '../../modules/outskirts/outskirts-map'
import { ChatRedis, getRedis } from '../../shared/db/redis'
import { cleanDatabase, testPrisma, uid } from './helpers'

const c = BalanceConfig.outskirts

async function player(level = 5) {
  const login = uid('osk')
  const user = await testPrisma.user.create({ data: { login, email: `${login}@test.local`, passwordHash: 'x' } })
  const character = await testPrisma.character.create({
    data: { userId: user.id, nickname: login, archetype: 'WORKER', hpCurrent: 100, hpMax: 100, battleLevel: level, stats: { create: { agi: 10 } } },
  })
  await ChatRedis.presenceTouch(character.id)
  return { user, character }
}

async function wipe() {
  const redis = getRedis()
  await redis.del('outskirts:players', 'outskirts:nodes', 'outskirts:mobs', 'outskirts:respawn', 'outskirts:refill')
  const last = await redis.keys('outskirts:last:*')
  if (last.length) await redis.del(...last)
}

/** Положить находку или бота в известное место рядом со входом. */
async function put(kind: 'nodes' | 'mobs', item: Find | Mob) {
  await getRedis().hset(`outskirts:${kind}`, item.id, JSON.stringify(item))
}

const spot = { x: MAP.spawn.x + 30, y: MAP.spawn.y }

describe('пригород', () => {
  beforeAll(async () => {
    await testPrisma.$connect()
  })
  beforeEach(async () => {
    await cleanDatabase()
    await wipe()
    for (const find of Object.values(c.finds)) for (const row of find.loot) {
      await testPrisma.resourceTemplate.upsert({ where: { code: row.code }, update: {}, create: { code: row.code, name: `Сырьё ${row.code}`, category: 'PRIMARY', tier: 1, basePrice: 10, weight: 0.1 } })
    }
  })
  afterAll(async () => { await wipe(); await testPrisma.$disconnect() })

  it('вход: с уровня, у въезда, на карте лежат находки и бродят боты', async () => {
    const rookie = await player(1)
    await expect(OutskirtsService.join(rookie.user.id)).rejects.toThrow('боевого уровня')
    const p = await player()
    const state = await OutskirtsService.join(p.user.id, 'sock-1')
    expect(state.players.find(w => w.id === p.character.id)?.path[0]).toEqual(MAP.spawn)
    expect(state.nodes).toHaveLength(c.nodes)
    expect(state.mobs).toHaveLength(c.bots)
    expect(state.quota).toEqual({ perDay: c.pickupsPerDay, left: c.pickupsPerDay })
    expect((await testPrisma.character.findUniqueOrThrow({ where: { id: p.character.id } })).location).toBe('/outskirts')
    // Повторный вход ничего не досыпает.
    const again = await OutskirtsService.state(p.character.id)
    expect(again.nodes).toHaveLength(c.nodes)
  })

  it('ходьба: только от себя и по проходимому; закрытая вкладка снимает с карты', async () => {
    const p = await player()
    await OutskirtsService.join(p.user.id, 'sock-1')
    await expect(OutskirtsService.walk(p.character.id, [MAP.spawn, { x: MAP.w - 20, y: MAP.h - 20 }])).rejects.toThrow('не пройти')
    await expect(OutskirtsService.walk(p.character.id, [{ x: 900, y: 300 }, { x: 910, y: 300 }])).rejects.toThrow('не там')
    const w = await OutskirtsService.walk(p.character.id, [MAP.spawn, spot], 'sock-1')
    expect(w.path).toEqual([MAP.spawn, spot])
    // Будто прошло 10 секунд: дошёл до конца пути.
    await getRedis().hset('outskirts:players', p.character.id, JSON.stringify({ id: p.character.id, nick: 'x', level: 5, path: w.path, at: Date.now() - 10_000, seen: Date.now(), sid: 'sock-1' }))
    // Закрылась другая вкладка — игрок остаётся.
    await OutskirtsService.leave(p.character.id, 'sock-2')
    expect((await OutskirtsService.state(p.character.id)).players).toHaveLength(1)
    await OutskirtsService.leave(p.character.id, 'sock-1')
    expect((await OutskirtsService.state(p.character.id)).players).toHaveLength(0)
    await expect(OutskirtsService.walk(p.character.id, [MAP.spawn, spot])).rejects.toThrow('не в пригороде')
    // Вернулся быстро (обрыв связи) — стоит там же, а не у въезда.
    const back = await OutskirtsService.join(p.user.id, 'sock-3')
    const at = back.players.find(w => w.id === p.character.id)!.path[0]
    expect(at).toEqual(spot)
  })

  it('находка: только рядом, один раз, в журнал сырья, потом вернётся', async () => {
    const p = await player()
    await OutskirtsService.join(p.user.id)
    const node: Find = { id: crypto.randomUUID(), kind: 'wood', x: spot.x, y: spot.y, sprite: 42 }
    const far: Find = { id: crypto.randomUUID(), kind: 'wood', x: 1500, y: 500, sprite: 42 }
    await put('nodes', node)
    await put('nodes', far)
    await expect(OutskirtsService.collect(p.user.id, far.id)).rejects.toThrow('ближе')
    const got = await OutskirtsService.collect(p.user.id, node.id)
    expect(c.finds.wood.loot.map(row => row.code)).toContain(got.code)
    expect(got.left).toBe(c.pickupsPerDay - 1)
    await expect(OutskirtsService.collect(p.user.id, node.id)).rejects.toThrow('Уже подобрали')
    const stacks = await testPrisma.resourceStack.findMany({ where: { characterId: p.character.id } })
    expect(stacks.reduce((sum, row) => sum + row.amount, 0)).toBe(got.amount)
    expect(await testPrisma.resourceLog.count({ where: { characterId: p.character.id, reasonCode: 'OUTSKIRTS' } })).toBe(1)
    expect(await getRedis().zcard('outskirts:respawn')).toBe(1)
  })

  it('норма в сутки: сверх нормы не поднять, находка остаётся на карте', async () => {
    const original = c.pickupsPerDay
    c.pickupsPerDay = 1
    try {
      const p = await player()
      await OutskirtsService.join(p.user.id)
      const a: Find = { id: crypto.randomUUID(), kind: 'stone', x: spot.x, y: spot.y, sprite: 71 }
      const b: Find = { id: crypto.randomUUID(), kind: 'scrap', x: spot.x, y: spot.y + 10, sprite: 18 }
      await put('nodes', a)
      await put('nodes', b)
      await OutskirtsService.collect(p.user.id, a.id)
      await expect(OutskirtsService.collect(p.user.id, b.id)).rejects.toThrow('На сегодня хватит')
      expect(await getRedis().hexists('outskirts:nodes', b.id)).toBe(1)
    } finally {
      c.pickupsPerDay = original
    }
  })

  it('бот: работяга — бот по уровню, бандит — сильнее; бот пропадает с карты, игрок в бою', async () => {
    // Боты из сида стенда; на всякий случай свои ступени 4 и 7.
    await testPrisma.bot.create({ data: { code: uid('bot4'), name: 'Слабый', battleLevel: 4, hpMax: 100, stats: { str: 5, agi: 5, rea: 5, acc: 5, end: 5, luck: 0, agr: 0 }, equipment: {} } })
    await testPrisma.bot.create({ data: { code: uid('bot7'), name: 'Сильный', battleLevel: 7, hpMax: 150, stats: { str: 8, agi: 8, rea: 8, acc: 8, end: 8, luck: 0, agr: 0 }, equipment: {} } })
    const p = await player(5)
    const q = await player(5)
    await OutskirtsService.join(p.user.id)
    await OutskirtsService.join(q.user.id)
    const worker: Mob = { id: crypto.randomUUID(), kind: 'b1', x: spot.x, y: spot.y }
    const bandit: Mob = { id: crypto.randomUUID(), kind: 'v2', x: spot.x, y: spot.y }
    await put('mobs', worker)
    await put('mobs', bandit)
    const first = await OutskirtsService.fight(p.user.id, worker.id)
    expect(first.bot.level).toBeLessThanOrEqual(5)
    expect((await testPrisma.character.findUniqueOrThrow({ where: { id: p.character.id } })).status).toBe('IN_BATTLE')
    expect(await getRedis().hexists('outskirts:mobs', worker.id)).toBe(0)
    expect(await getRedis().hexists('outskirts:players', p.character.id)).toBe(0)
    await expect(OutskirtsService.fight(q.user.id, worker.id)).rejects.toThrow('уже побили')
    const second = await OutskirtsService.fight(q.user.id, bandit.id)
    expect(second.bot.level).toBeGreaterThan(5)
  })

  it('нападение: только рядом, на того, кто на карте; дуэль, оба уходят с карты', async () => {
    const hunter = await player(6)
    const victim = await player(5)
    const baby = await player(2)
    for (const p of [hunter, victim, baby]) await OutskirtsService.join(p.user.id)
    await expect(OutskirtsService.attack(hunter.user.id, hunter.character.id)).rejects.toThrow('На себя')
    // Младше больше чем на attackMaxLevelGap — не по понятиям.
    await expect(OutskirtsService.attack(hunter.user.id, baby.character.id)).rejects.toThrow('не по понятиям')
    // Жертва ушла далеко.
    await getRedis().hset('outskirts:players', victim.character.id, JSON.stringify({
      id: victim.character.id, nick: victim.character.nickname, level: 5, path: [{ x: 1500, y: 500 }, { x: 1500, y: 500 }], at: Date.now(), seen: Date.now(),
    }))
    await expect(OutskirtsService.attack(hunter.user.id, victim.character.id)).rejects.toThrow('ближе')
    // Вернулся к въезду (повторный вход оставил бы его там, где стоял).
    await getRedis().hdel('outskirts:players', victim.character.id)
    await getRedis().del(`outskirts:last:${victim.character.id}`)
    await OutskirtsService.join(victim.user.id)
    // На смене не трогают.
    await testPrisma.character.update({ where: { id: victim.character.id }, data: { status: 'WORKING' } })
    await expect(OutskirtsService.attack(hunter.user.id, victim.character.id)).rejects.toThrow('на смене')
    await testPrisma.character.update({ where: { id: victim.character.id }, data: { status: 'ACTIVE' } })

    const result = await OutskirtsService.attack(hunter.user.id, victim.character.id)
    const battle = await testPrisma.battle.findUniqueOrThrow({ where: { id: result.battleId }, include: { participants: true } })
    expect(battle).toMatchObject({ type: 'PVP_DUEL', status: 'ACTIVE' })
    expect(battle.participants).toHaveLength(2)
    for (const id of [hunter.character.id, victim.character.id]) {
      expect((await testPrisma.character.findUniqueOrThrow({ where: { id } })).status).toBe('IN_BATTLE')
      expect(await getRedis().hexists('outskirts:players', id)).toBe(0)
    }
    expect(await testPrisma.gameNotice.count({ where: { characterId: victim.character.id, text: { contains: 'пригороде' } } })).toBe(1)
  })
})
