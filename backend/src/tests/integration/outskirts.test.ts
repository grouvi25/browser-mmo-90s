/**
 * Пригород (Дима 08.12): вход с уровня и не со смены, ходьба только по
 * проходимому, находка поднимается рядом и один раз в мешок, норма в сутки;
 * мешок на склад только у ворот; бот уводит в бой; нападение на игрока рядом —
 * дуэль, но не у ворот; проигравший отдаёт мешок победителю.
 */
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import { BalanceConfig } from '../../config/balance.config'
import { OutskirtsService, type Find, type Mob } from '../../modules/outskirts/outskirts.service'
import { MAP } from '../../modules/outskirts/outskirts-map'
import { BattleService } from '../../modules/battles/battles.service'
import { ChatRedis, getRedis } from '../../shared/db/redis'
import { cleanDatabase, testPrisma, uid } from './helpers'
import { seedOutskirtsTools } from '../../../prisma/outskirts-tools'
import { FIELD_TOOLS } from '../../modules/work/tool-substitutes'
import { GovernmentShopService } from '../../modules/government-shop/government-shop.service'
import { CityService } from '../../modules/city/city.service'
import { awayMs } from '../../modules/outskirts/outskirts.service'

const c = BalanceConfig.outskirts
/** Шанс нападения на добытчика (задача 202): в тестах по умолчанию 0, чтобы добыча не уводила в бой случайно. */
const AMBUSH_CHANCE = c.ambushChance
const setAmbush = (chance: number) => { (c as unknown as { ambushChance: number }).ambushChance = chance }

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
  for (const pattern of ['outskirts:last:*', 'outskirts:bag:*', 'outskirts:picked:*', 'outskirts:duel:*', 'outskirts:mining:*', 'outskirts:claim:*']) {
    const keys = await redis.keys(pattern)
    if (keys.length) await redis.del(...keys)
  }
}

/** Положить находку или бота в известное место рядом со входом. */
async function put(kind: 'nodes' | 'mobs', item: Find | Mob) {
  await getRedis().hset(`outskirts:${kind}`, item.id, JSON.stringify(item))
}

const spot = { x: MAP.spawn.x + 30, y: MAP.spawn.y }
/** Подальше от ворот: тут нападать можно. */
const field = { x: MAP.exits[0].x + 1500, y: MAP.spawn.y - 120 }

/** Инструмент на склад: по одному на каждый вид находки, uses — сколько добыч. */
async function giveTools(p: { character: { id: string } }, uses = 5) {
  for (const find of Object.values(c.finds)) {
    const template = await testPrisma.itemTemplate.upsert({
      where: { code: find.tool }, update: {},
      create: { code: find.tool, name: `Инструмент ${find.tool}`, type: 'TOOL', priceBase: 100, weight: 1, usesMax: 30 },
    })
    await testPrisma.itemInstance.create({ data: { templateId: template.id, ownerId: p.character.id, durabilityCurrent: 100, durabilityMax: 100, weight: 1, usesLeft: uses, sourceType: 'GOVERNMENT' } })
  }
}

/** Добыть целиком: начать и (будто прошло время) забрать. */
async function mine(userId: string, nodeId: string) {
  const started = await OutskirtsService.collect(userId, nodeId)
  if (!('mining' in started)) throw new Error('добыча не началась')
  for (const k of await getRedis().keys('outskirts:mining:*')) {
    const row = JSON.parse((await getRedis().get(k))!)
    if (row.nodeId === nodeId) await getRedis().set(k, JSON.stringify({ ...row, until: Date.now() - 1 }))
  }
  const done = await OutskirtsService.collect(userId, nodeId)
  if (!('code' in done)) throw new Error('добыча не закончилась')
  return done
}

/** Поставить игрока в точку (будто дошёл). */
async function place(p: { character: { id: string; nickname: string } }, at: { x: number; y: number }) {
  await getRedis().hset('outskirts:players', p.character.id, JSON.stringify({
    id: p.character.id, nick: p.character.nickname, level: 5, path: [at, at], at: Date.now(), seen: Date.now(),
  }))
}

describe('пригород', () => {
  beforeAll(async () => {
    await testPrisma.$connect()
  })
  beforeEach(async () => {
    setAmbush(0)
    await cleanDatabase()
    await wipe()
    for (const find of Object.values(c.finds)) for (const row of find.loot) {
      await testPrisma.resourceTemplate.upsert({ where: { code: row.code }, update: {}, create: { code: row.code, name: `Сырьё ${row.code}`, category: 'PRIMARY', tier: 1, basePrice: 10, weight: 0.1 } })
    }
  })
  afterAll(async () => { setAmbush(AMBUSH_CHANCE); await wipe(); await testPrisma.$disconnect() })

  it('вход: с уровня, у въезда, на карте лежат находки и бродят боты', async () => {
    const rookie = await player(1)
    await expect(OutskirtsService.join(rookie.user.id)).rejects.toThrow('боевого уровня')
    const worker = await player()
    await testPrisma.character.update({ where: { id: worker.character.id }, data: { status: 'WORKING' } })
    await expect(OutskirtsService.join(worker.user.id)).rejects.toThrow('на смене')
    const p = await player()
    const state = await OutskirtsService.join(p.user.id, 'sock-1')
    expect(state.players.find(w => w.id === p.character.id)?.path[0]).toEqual(MAP.spawn)
    expect(state.nodes).toHaveLength(c.nodes)
    expect(state.mobs).toHaveLength(c.bots)
    // Дима 09.12: лимита находок нет — счётчик не приходит.
    expect(c.pickupsPerDay).toBe(0)
    expect(state.quota).toBeNull()
    expect(state.bag).toEqual([])
    expect((await testPrisma.character.findUniqueOrThrow({ where: { id: p.character.id } })).location).toBe('/outskirts')
    // Повторный вход ничего не досыпает.
    const again = await OutskirtsService.state(p.character.id)
    expect(again.nodes).toHaveLength(c.nodes)
  })

  it('стоял на прежней карте — после входа у ворот с мешком, старые находки и места убраны', async () => {
    const p = await player()
    // Такая точка есть и на новой карте, но это другое место.
    const old = { x: MAP.spawn.x + 900, y: MAP.spawn.y }
    await getRedis().set('outskirts:map', 'карта-09.12')
    await getRedis().set(`outskirts:last:${p.character.id}`, JSON.stringify(old))
    await getRedis().hset(`outskirts:bag:${p.character.id}`, 'res_wood', '3')
    await getRedis().hset('outskirts:players', p.character.id, JSON.stringify({ id: p.character.id, nick: 'x', level: 5, path: [old, old], at: Date.now(), seen: Date.now() }))
    const lost: Find = { id: crypto.randomUUID(), kind: 'wood', x: old.x, y: old.y, sprite: 42 }
    await put('nodes', lost)
    const state = await OutskirtsService.join(p.user.id)
    expect(state.players.find(w => w.id === p.character.id)?.path[0]).toEqual(MAP.spawn)
    expect(state.nodes.find(n => n.id === lost.id)).toBeUndefined()
    expect(state.map).toBe(MAP.id)
    expect(await getRedis().hget(`outskirts:bag:${p.character.id}`, 'res_wood')).toBe('3')
    expect(await getRedis().get('outskirts:map')).toBe(MAP.id)
    await getRedis().del(`outskirts:bag:${p.character.id}`)
    await OutskirtsService.leave(p.character.id)
  })

  it('ходьба: только от себя и по проходимому; закрытая вкладка снимает с карты', async () => {
    const p = await player()
    await OutskirtsService.join(p.user.id, 'sock-1')
    await expect(OutskirtsService.walk(p.character.id, [MAP.spawn, { x: MAP.spawn.x, y: MAP.h - 30 }])).rejects.toThrow('не пройти')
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

  it('остановился у самой ёлки — встаёт на целую открытую точку и может уйти (№300)', async () => {
    const p = await player()
    await OutskirtsService.join(p.user.id, 'sock-1')
    const edge = { x: 18063.766537296793, y: 8270.83268648397 }
    const standing = async () => (await OutskirtsService.state(p.character.id)).players.find(w => w.id === p.character.id)!.path[0]
    await place(p, edge)
    await OutskirtsService.away(p.character.id)
    expect(await standing()).toEqual({ x: 18063, y: 8270 })
    await place(p, edge)
    await OutskirtsService.join(p.user.id, 'sock-1')
    const at = await standing()
    expect(at).toEqual({ x: 18063, y: 8270 })
    expect((await OutskirtsService.walk(p.character.id, [at, { x: at.x - 4, y: at.y }], 'sock-1')).path).toHaveLength(2)
  })

  it('находка: только рядом, один раз, в мешок; на склад — только у ворот', async () => {
    const p = await player()
    await OutskirtsService.join(p.user.id)
    const node: Find = { id: crypto.randomUUID(), kind: 'wood', x: field.x, y: field.y, sprite: 42 }
    const far: Find = { id: crypto.randomUUID(), kind: 'wood', x: spot.x, y: spot.y, sprite: 42 }
    await put('nodes', node)
    await put('nodes', far)
    await place(p, field)
    await expect(OutskirtsService.collect(p.user.id, far.id)).rejects.toThrow('ближе')
    // Без инструмента не добыть.
    await expect(OutskirtsService.collect(p.user.id, node.id)).rejects.toThrow('Нужен инструмент')
    await giveTools(p, 1)
    // Начал — находка занята, второй её не возьмёт; пока не прошло время — ещё добывает.
    const started = await OutskirtsService.collect(p.user.id, node.id)
    expect('mining' in started && started.mining.until).toBeGreaterThan(Date.now() + (c.mineSec - 5) * 1000)
    const rival = await player()
    await giveTools(rival)
    await place(rival, { x: field.x + 10, y: field.y })
    await expect(OutskirtsService.collect(rival.user.id, node.id)).rejects.toThrow('уже добывает другой')
    expect((await OutskirtsService.state(rival.character.id)).nodes.find(n => n.id === node.id)?.busyBy).toBe(p.character.id)
    expect('mining' in await OutskirtsService.collect(p.user.id, node.id)).toBe(true)
    // Пошёл — добыча брошена, находка свободна.
    await OutskirtsService.walk(p.character.id, [field, { x: field.x + 200, y: field.y }])
    expect(await getRedis().exists(`outskirts:claim:${node.id}`)).toBe(0)
    await place(p, field)
    await OutskirtsService.leave(rival.character.id)
    const got = await mine(p.user.id, node.id)
    expect(c.finds.wood.loot.map(row => row.code)).toContain(got.code)
    expect(got.left).toBeNull()
    // Инструмент на одну добычу кончился.
    expect(got.tool.usesLeft).toBe(0)
    const axe = await testPrisma.itemInstance.findFirstOrThrow({ where: { ownerId: p.character.id, template: { code: c.finds.wood.tool } } })
    expect(axe.status).toBe('CONSUMED')
    expect(got.bag).toEqual([{ code: got.code, name: `Сырьё ${got.code}`, amount: got.amount }])
    await expect(OutskirtsService.collect(p.user.id, node.id)).rejects.toThrow('Уже подобрали')
    expect(await getRedis().zcard('outskirts:respawn')).toBe(1)
    // Пока не у ворот — на складе пусто.
    expect(await testPrisma.resourceStack.count({ where: { characterId: p.character.id } })).toBe(0)
    await expect(OutskirtsService.goHome(p.user.id)).rejects.toThrow('ворота')
    // Ушёл в меню и вернулся — мешок при нём, стоит там же.
    await OutskirtsService.leave(p.character.id)
    const back = await OutskirtsService.join(p.user.id)
    expect(back.players.find(w => w.id === p.character.id)!.path[0]).toEqual(field)
    expect(back.bag).toHaveLength(1)
    // Дошёл до ворот — мешок на склад, с карты ушёл, в следующий раз у въезда.
    await place(p, spot)
    const home = await OutskirtsService.goHome(p.user.id)
    expect(home.total).toBe(got.amount)
    const stacks = await testPrisma.resourceStack.findMany({ where: { characterId: p.character.id } })
    expect(stacks.reduce((sum, row) => sum + row.amount, 0)).toBe(got.amount)
    expect(await testPrisma.resourceLog.count({ where: { characterId: p.character.id, reasonCode: 'OUTSKIRTS' } })).toBe(1)
    expect(await getRedis().hexists('outskirts:players', p.character.id)).toBe(0)
    await expect(OutskirtsService.goHome(p.user.id)).rejects.toThrow('не в пригороде')
    const again = await OutskirtsService.join(p.user.id)
    expect(again.players.find(w => w.id === p.character.id)!.path[0]).toEqual(MAP.spawn)
    expect(again.bag).toEqual([])
    expect(again.quota).toBeNull()
  })

  it('инструменты в госмагазине: уровень и запас числом, на смены не годятся', async () => {
    await seedOutskirtsTools(testPrisma)
    await seedOutskirtsTools(testPrisma)
    const codes = Object.values(c.finds).map(find => find.tool)
    const tools = await testPrisma.itemTemplate.findMany({ where: { code: { in: codes } }, include: { shopEntries: true } })
    expect(tools).toHaveLength(3)
    for (const tool of tools) {
      // Дымовой тест выкатки требует числа (09.12 выкатка откатилась на null), база — больше нуля.
      expect(tool.toolTier).toBe(1)
      expect(tool.usesMax).toBeGreaterThan(0)
      expect(tool.shopEntries).toHaveLength(1)
    }
    // На смены не годятся: в списке особых и без подписи профессий в магазине.
    expect([...codes].sort()).toEqual([...FIELD_TOOLS].sort())
    const shop = await GovernmentShopService.listItems()
    for (const code of codes) expect(shop.find(item => item.template.code === code)?.fits).toEqual([])
  })

  it('норма в сутки: сверх нормы не поднять, находка остаётся на карте', async () => {
    const original = c.pickupsPerDay
    c.pickupsPerDay = 1
    try {
      const p = await player()
      await giveTools(p)
      await OutskirtsService.join(p.user.id)
      const a: Find = { id: crypto.randomUUID(), kind: 'stone', x: spot.x, y: spot.y, sprite: 71 }
      const b: Find = { id: crypto.randomUUID(), kind: 'scrap', x: spot.x, y: spot.y + 10, sprite: 18 }
      await put('nodes', a)
      await put('nodes', b)
      await mine(p.user.id, a.id)
      await expect(OutskirtsService.collect(p.user.id, b.id)).rejects.toThrow('На сегодня хватит')
      expect(await getRedis().hexists('outskirts:nodes', b.id)).toBe(1)
    } finally {
      c.pickupsPerDay = original
    }
  })

  it('выйти откуда угодно: мешок пропадает, в следующий раз — у ворот', async () => {
    const p = await player()
    await OutskirtsService.join(p.user.id)
    await place(p, field)
    await getRedis().hset(`outskirts:bag:${p.character.id}`, 'tb_wood', 2)
    const out = await OutskirtsService.abandon(p.user.id)
    expect(out.lost).toEqual([{ code: 'tb_wood', name: 'Сырьё tb_wood', amount: 2 }])
    expect(await testPrisma.resourceStack.count({ where: { characterId: p.character.id } })).toBe(0)
    expect(await getRedis().hexists('outskirts:players', p.character.id)).toBe(0)
    const again = await OutskirtsService.join(p.user.id)
    expect(again.players.find(w => w.id === p.character.id)!.path[0]).toEqual(MAP.spawn)
    expect(again.bag).toEqual([])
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
    // Дима 13.12: в бою с ботом игрок стоит на карте «в бою», напасть на него нельзя.
    const inFight = (await OutskirtsService.state(q.character.id)).players.find(w => w.id === p.character.id)
    expect(inFight).toMatchObject({ battle: first.battleId })
    await place(q, inFight!.path[0])
    await expect(OutskirtsService.attack(q.user.id, p.character.id)).rejects.toThrow('дерётся с ботом')
    // Бой кончился, а он не вернулся — пометка снимается, стоит «отошёл».
    await testPrisma.battle.update({ where: { id: first.battleId }, data: { status: 'FINISHED' } })
    expect((await OutskirtsService.state(q.character.id)).players.find(w => w.id === p.character.id)).toMatchObject({ battle: null, away: true })
    await expect(OutskirtsService.fight(q.user.id, worker.id)).rejects.toThrow('уже побили')
    const second = await OutskirtsService.fight(q.user.id, bandit.id)
    expect(second.bot.level).toBeGreaterThan(5)
  })

  it('бот под рейтинг игрока (задача 203): сильный игрок получает растянутого бота', async () => {
    await testPrisma.bot.create({ data: { code: uid('bot4'), name: 'Слабый', battleLevel: 4, hpMax: 100, stats: { str: 3, agi: 3, rea: 3, acc: 3, end: 3, luck: 0, agr: 0 }, equipment: {} } })
    const p = await player(5)
    await testPrisma.characterStats.update({ where: { characterId: p.character.id }, data: { str: 60, agi: 60, end: 60 } })
    await OutskirtsService.join(p.user.id)
    const worker: Mob = { id: crypto.randomUUID(), kind: 'b1', x: spot.x, y: spot.y }
    await put('mobs', worker)
    const { battleId } = await OutskirtsService.fight(p.user.id, worker.id)
    const state = await BattleService.getBattle(battleId, p.user.id)
    const bot = state.liveState!.participants.find(x => x.botId)!
    // Вышел бот, что ближе всего по уровню: свой или из сида стенда.
    const template = await testPrisma.bot.findUniqueOrThrow({ where: { id: bot.botId! } })
    expect(bot.botScale).toBeGreaterThan(1)
    // Шаблон в базе не тронут, в бою HP растёт на √k, не на k (№282: иначе танк).
    expect(bot.hpMax).toBe(Math.round(template.hpMax * Math.sqrt(bot.botScale!)))
    // Задача 218 (Дима 15.12): рейтинг бота вместе с HP — рейтинг игрока, работяга не слабее −10%.
    const cards = state.participantProfiles as Array<{ participantId: string; rating: number | null }>
    const own = cards.find(f => f.participantId !== bot.participantId)!.rating!
    const its = cards.find(f => f.participantId === bot.participantId)!.rating!
    expect(its).toBeGreaterThan(own * 0.88)
    expect(its).toBeLessThan(own * 1.02)
  })

  it('на добытчика нападает бот (задача 202): находка в мешке, игрок в бою стоит на карте «в бою» (задача 201); без нападения — добыча как обычно', async () => {
    const p = await player(5)
    await OutskirtsService.join(p.user.id)
    await giveTools(p)
    await place(p, field)
    // Шанс 0 — не нападают, игрок остаётся на карте.
    const quiet: Find = { id: crypto.randomUUID(), kind: 'wood', x: field.x, y: field.y, sprite: 42 }
    await put('nodes', quiet)
    const first = await mine(p.user.id, quiet.id)
    expect(first.ambush).toBeNull()
    expect(await getRedis().hexists('outskirts:players', p.character.id)).toBe(1)

    setAmbush(1)
    // Свой бот на случай пустой базы (в CI боты есть из сида).
    await testPrisma.bot.create({ data: { code: uid('bot4'), name: 'Слабый', battleLevel: 4, hpMax: 100, stats: { str: 5, agi: 5, rea: 5, acc: 5, end: 5, luck: 0, agr: 0 }, equipment: {} } })
    const node: Find = { id: crypto.randomUUID(), kind: 'wood', x: field.x, y: field.y, sprite: 42 }
    await put('nodes', node)
    const got = await mine(p.user.id, node.id)
    expect(got.ambush?.battleId).toBeTruthy()
    expect(Object.values(c.mobs).map(m => m.name)).toContain(got.ambush!.bot.name)
    expect((await testPrisma.character.findUniqueOrThrow({ where: { id: p.character.id } })).status).toBe('IN_BATTLE')
    // Задача 201: в бою с ботом игрок не пропадает, другие видят его «в бою».
    const onMap = (await OutskirtsService.state(p.character.id)).players.find(w => w.id === p.character.id)
    expect(onMap?.battle).toBe(got.ambush!.battleId)
    expect(got.bag.reduce((sum, row) => sum + row.amount, 0)).toBe(first.amount + got.amount)
  })

  it('инструмент за плечом (№233): есть на складе — видно всем; взялся за камень — несёт кирку; сломалась — топор', async () => {
    const p = await player(5), other = await player(5)
    await OutskirtsService.join(other.user.id)
    const seen = async () => (await OutskirtsService.state(other.character.id)).players.find(w => w.id === p.character.id)?.tool
    await OutskirtsService.join(p.user.id)
    expect(await seen()).toBeNull()
    await giveTools(p, 1)
    await OutskirtsService.join(p.user.id)
    expect(await seen()).toBe('wood')
    await place(p, field)
    const stone: Find = { id: crypto.randomUUID(), kind: 'stone', x: field.x, y: field.y, sprite: 42 }
    await put('nodes', stone)
    await OutskirtsService.collect(p.user.id, stone.id)
    expect(await seen()).toBe('stone')
    // Пошёл — инструмент остаётся с ним, место и маршрут не сбились.
    const moved = await OutskirtsService.walk(p.character.id, [field, { x: field.x + 200, y: field.y }])
    expect(moved.tool).toBe('stone')
    await place(p, field)
    await mine(p.user.id, stone.id)
    expect(await seen()).toBe('wood')
  })

  it('нападение: только рядом и не у ворот; дуэль; проигравший отдаёт мешок и уходит в город', async () => {
    const hunter = await player(6)
    const victim = await player(5)
    const baby = await player(2)
    for (const p of [hunter, victim, baby]) await OutskirtsService.join(p.user.id)
    await expect(OutskirtsService.attack(hunter.user.id, hunter.character.id)).rejects.toThrow('На себя')
    // Младше больше чем на attackMaxLevelGap — не по понятиям.
    await place(hunter, field)
    await place(baby, field)
    await expect(OutskirtsService.attack(hunter.user.id, baby.character.id)).rejects.toThrow('не по понятиям')
    // Жертва далеко, у ворот.
    await place(victim, spot)
    await expect(OutskirtsService.attack(hunter.user.id, victim.character.id)).rejects.toThrow('ближе')
    // Оба у ворот — тут не нападают.
    await place(hunter, spot)
    await place(victim, spot)
    await expect(OutskirtsService.attack(hunter.user.id, victim.character.id)).rejects.toThrow('У ворот не нападают')
    // Оба в поле.
    await place(hunter, field)
    await place(victim, { x: field.x + 10, y: field.y })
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

    // У жертвы мешок, у охотника свой. Жертва сдаётся — мешок к охотнику.
    await getRedis().hset(`outskirts:bag:${victim.character.id}`, 'WOOD', 3)
    await getRedis().hset(`outskirts:bag:${hunter.character.id}`, 'WOOD', 1)
    await BattleService.submitAction(victim.user.id, result.battleId, { action: 'surrender' })
    expect(await getRedis().hgetall(`outskirts:bag:${victim.character.id}`)).toEqual({})
    expect(await getRedis().hgetall(`outskirts:bag:${hunter.character.id}`)).toEqual({ WOOD: '4' })
    expect(await getRedis().exists(`outskirts:duel:${result.battleId}`)).toBe(0)
    // Конец боя пересчитал уровень из опыта (у тестовых его нет) — вернём.
    await testPrisma.character.updateMany({ where: { id: { in: [hunter.character.id, victim.character.id] } }, data: { battleLevel: 5 } })
    // Проигравший вернулся в город: следующий вход — у въезда; победитель — там, где стоял.
    const loser = await OutskirtsService.join(victim.user.id)
    expect(loser.players.find(w => w.id === victim.character.id)!.path[0]).toEqual(MAP.spawn)
    const winner = await OutskirtsService.join(hunter.user.id)
    expect(winner.players.find(w => w.id === hunter.character.id)!.path[0]).toEqual(field)
    expect(winner.bag).toEqual([{ code: 'WOOD', name: 'WOOD', amount: 4 }])
    expect(await testPrisma.gameNotice.count({ where: { characterId: hunter.character.id, text: { contains: 'в ваш мешок' } } })).toBe(1)
  })

  it('добыча не обрывается, если свернул игру или ушёл в меню; погас экран — место помнится; прервать — только «Прекратить» (№230, №232)', async () => {
    const p = await player()
    await giveTools(p)
    await OutskirtsService.join(p.user.id, 'sock-1')
    const node: Find = { id: crypto.randomUUID(), kind: 'wood', x: field.x, y: field.y, sprite: 42 }
    await put('nodes', node)
    await place(p, field)
    await OutskirtsService.collect(p.user.id, node.id)
    // Свернул игру / открыл «Ещё»: сокет закрылся — добыча ждёт.
    await OutskirtsService.leave(p.character.id)
    expect((await CityService.location(p.user.id)).path).toBe('/outskirts')
    const back = await OutskirtsService.join(p.user.id, 'sock-2')
    expect(back.mining?.nodeId).toBe(node.id)
    expect(back.players.find(w => w.id === p.character.id)!.path[0]).toEqual(field)
    // Время вышло, пока его не было, — забирает как обычно.
    await getRedis().set(`outskirts:mining:${p.character.id}`, JSON.stringify({ nodeId: node.id, until: Date.now() - 1 }))
    const done = await OutskirtsService.collect(p.user.id, node.id)
    expect('code' in done).toBe(true)

    // Дима 13.12: свернул игру — сокет оборвался, а персонаж стоит на карте «отошёл».
    const other = await player()
    await OutskirtsService.join(other.user.id)
    await OutskirtsService.away(p.character.id, 'sock-2')
    const seen = (await OutskirtsService.state(other.character.id)).players.find(w => w.id === p.character.id)
    expect(seen).toMatchObject({ away: true })
    expect(seen!.path[0]).toEqual(field)
    // Пульс вернувшейся вкладки снимает пометку.
    await OutskirtsService.ping(p.character.id, 'sock-3')
    expect((await OutskirtsService.state(other.character.id)).players.find(w => w.id === p.character.id)).toMatchObject({ away: false })

    // Не вернулся за awayMin минут: с карты пропал — но вернётся туда же, где стоял.
    await getRedis().hset('outskirts:players', p.character.id, JSON.stringify({ id: p.character.id, nick: 'x', level: 5, path: [field, field], at: Date.now() - awayMs() - 60_000, seen: Date.now() - awayMs() - 5_000 }))
    expect((await OutskirtsService.state(other.character.id)).players.some(w => w.id === p.character.id)).toBe(false)
    const woke = await OutskirtsService.join(p.user.id)
    expect(woke.players.find(w => w.id === p.character.id)!.path[0]).toEqual(field)

    // «Прекратить» снимает добычу и освобождает находку.
    const second: Find = { id: crypto.randomUUID(), kind: 'stone', x: field.x + 20, y: field.y, sprite: 71 }
    await put('nodes', second)
    await OutskirtsService.collect(p.user.id, second.id)
    await OutskirtsService.stopMining(p.user.id)
    const after = await OutskirtsService.state(p.character.id)
    expect(after.mining).toBeNull()
    expect(after.nodes.find(n => n.id === second.id)!.busyBy).toBeNull()
  })

  it('ушёл из пригорода не через ворота — центр возвращает туда же; «Выйти» и ворота — в город (Admin №231)', async () => {
    const p = await player()
    await OutskirtsService.join(p.user.id, 'sock-1')
    await place(p, field)
    await OutskirtsService.leave(p.character.id)
    expect((await CityService.location(p.user.id)).outskirts).toBe(true)
    await OutskirtsService.join(p.user.id, 'sock-2')
    await OutskirtsService.abandon(p.user.id)
    // Был в пригороде (lastLocation /outskirts), вышел через «Выйти» — центр не шлёт обратно (Дима 09.12).
    await testPrisma.character.update({ where: { id: p.character.id }, data: { lastLocation: '/outskirts' } })
    expect((await CityService.location(p.user.id)).outskirts).toBe(false)
  })
})

