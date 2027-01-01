/**
 * Сквозная проверка боя (22.12): настоящий сервис, настоящая база, раунд за раундом.
 * Первая часть — найденные ошибки по одной, вторая — случайные бои, где после каждого
 * раунда сверяются здоровье, журнал, клетки и опыт.
 */
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { BattleService, type LiveBattleState, type LiveParticipant } from '../../modules/battles/battles.service'
import { SIEGE_WALL, arenaBlockers, canMoveTo, gridDistance, hexNeighbours, samePosition, stepAlongPath, type GridPosition } from '../../modules/battles/grid'
import { companionCells } from '../../modules/battles/companions'
import { BODY_ZONES, type AttackHand, type Stance } from '../../modules/battles/zones'
import { ActionSchema } from '../../modules/battles/battles.routes'
import { BattleRedis, disconnectRedis, getRedis } from '../../shared/db/redis'
import { BalanceConfig } from '../../config/balance.config'
import { AppError } from '../../shared/errors/app-error'
import { cleanDatabase, testPrisma, uid } from './helpers'

type Stats = Partial<Record<'str' | 'agi' | 'rea' | 'acc' | 'end' | 'luck' | 'agr' | 'auth', number>>
interface Fighter { userId: string; id: string }

async function fighter(stats: Stats = {}, hp = 1000, level = 10): Promise<Fighter> {
  const login = uid('aud')
  const user = await testPrisma.user.create({ data: { login, email: `${login}@test.local`, passwordHash: 'x' } })
  const character = await testPrisma.character.create({
    data: { userId: user.id, nickname: login.slice(-20), archetype: 'ATHLETE', hpCurrent: hp, hpMax: hp, battleLevel: level, status: 'IN_BATTLE' },
  })
  await testPrisma.characterStats.create({ data: { characterId: character.id, str: 5, agi: 5, rea: 5, acc: 1, end: 5, luck: 5, agr: 5, auth: 1, ...stats } })
  return { userId: user.id, id: character.id }
}

async function give(owner: Fighter, template: Record<string, unknown>, item: Record<string, unknown> = {}) {
  const t = await testPrisma.itemTemplate.create({ data: { code: uid('t'), name: 'Вещь', weight: 0, durabilityMax: 100, priceBase: 50, ...template } as never })
  return testPrisma.itemInstance.create({
    data: { templateId: t.id, ownerId: owner.id, durabilityCurrent: 100, durabilityMax: 100, weight: 0, sourceType: 'CRAFTED', isEquipped: true, ...item } as never,
  })
}
const bonuses = (over: Record<string, unknown>) => ({ stats: {}, charms: {}, mastery: {}, minusCharms: {}, minusMastery: {}, ...over })
const gun = (owner: Fighter, hand: AttackHand = 'LEFT_HAND', over: Record<string, unknown> = {}, item: Record<string, unknown> = {}) =>
  give(owner, { type: 'WEAPON', weaponType: 'PISTOL', minDamage: 30, maxDamage: 40, weaponAccuracy: 0.7, maxRange: 3, ...over }, { armorSlot: hand, ...item })

/** Ножи в обе руки, которые выбивают с одного попадания. */
const killer = async (owner: Fighter) => {
  for (const hand of ['LEFT_HAND', 'RIGHT_HAND'] as const) await gun(owner, hand, { weaponType: 'KNIFE', maxRange: 1, minDamage: 9000, maxDamage: 9000 })
}

async function battle(type: 'PVP_DUEL' | 'CLAN', one: Fighter[], two: Fighter[], siege = false) {
  const b = await testPrisma.battle.create({ data: { type, status: 'WAITING_PLAYERS' } })
  for (const [side, team] of [[1, one], [2, two]] as const) {
    for (const f of team) {
      const c = await testPrisma.character.findUniqueOrThrow({ where: { id: f.id } })
      await testPrisma.battleParticipant.create({ data: { battleId: b.id, characterId: f.id, side, hpMax: c.hpMax, hpCurrent: c.hpCurrent } })
    }
  }
  if (type === 'CLAN') await BattleService.beginTeamState(b.id, { siege })
  else await BattleService.beginDuelState(b.id)
  return b.id
}
const stateOf = async (id: string) => (await BattleRedis.getState<LiveBattleState>(id))!
const partOf = (s: LiveBattleState, f: Fighter) => s.participants.find(p => p.characterId === f.id)!
/** Расставить бойцов по клеткам (и поправить любое поле состояния). */
async function arrange(id: string, change: (s: LiveBattleState) => void) {
  const s = await stateOf(id)
  change(s)
  await BattleRedis.setState(id, s)
}
const block = { action: 'block', stance: 'defense4' }
const hitBoth = { action: 'attack', stance: 'attack2', attackZones: ['CHEST', 'CHEST'], attackHands: ['LEFT_HAND', 'RIGHT_HAND'] }

describe('бой: найденные ошибки', () => {
  beforeAll(async () => { await testPrisma.$connect(); await getRedis().ping() })
  beforeEach(async () => { await cleanDatabase(); await getRedis().flushdb() })
  afterAll(async () => { await testPrisma.$disconnect(); await disconnectRedis() })

  it('в групповом бою выбитый в этом раунде всё равно бьёт, как в дуэли', async () => {
    const a = await fighter({ agi: 300, str: 900 }, 100)
    const b = await fighter({ agi: 300, str: 900 }, 100)
    // Ловкость выше у обоих быть не может: промах убираем оберегом уворота.
    for (const f of [a, b]) await killer(f)
    for (const f of [a, b]) await give(f, { type: 'ACCESSORY' }, { bonuses: bonuses({ charms: { antiDodge: 60 } }) })
    const id = await battle('CLAN', [a], [b])
    await arrange(id, s => { partOf(s, a).position = { x: 4, y: 5 }; partOf(s, b).position = { x: 5, y: 5 } })
    await BattleService.submitAction(a.userId, id, hitBoth)
    const done = await BattleService.submitAction(b.userId, id, hitBoth) as { battleOver: boolean; winnerSide: number | null }
    const turns = await testPrisma.battleTurn.findMany({ where: { battleId: id, action: 'ATTACK' } })
    expect(new Set(turns.map(t => t.actorCharId)).size).toBe(2)
    expect(done.battleOver).toBe(true)
    expect(done.winnerSide).toBeNull()
  })

  it('на осаде сквозь забор не выстрелить', async () => {
    const a = await fighter({ agi: 300 }), b = await fighter({ agi: 1 })
    await gun(a)
    const id = await battle('CLAN', [a], [b], true)
    await arrange(id, s => { partOf(s, a).position = { x: 4, y: 1 }; partOf(s, b).position = { x: 6, y: 1 } })
    await BattleService.submitAction(a.userId, id, { action: 'attack', stance: 'mixed', attackZones: ['CHEST'], attackHands: ['LEFT_HAND'] })
    await BattleService.submitAction(b.userId, id, block)
    expect(await testPrisma.battleTurn.count({ where: { battleId: id, action: 'ATTACK' } })).toBe(0)
  })

  it('сдача в групповом бою выводит одного бойца, а бой остальных идёт', async () => {
    const [a, mate, x, y] = [await fighter(), await fighter(), await fighter(), await fighter()]
    const id = await battle('CLAN', [a, mate], [x, y])
    await BattleService.submitAction(a.userId, id, { action: 'surrender' })
    const row = await testPrisma.battle.findUniqueOrThrow({ where: { id } })
    expect(row.status).toBe('ACTIVE')
    for (const f of [mate, x, y]) await BattleService.submitAction(f.userId, id, block)
    expect((await stateOf(id)).roundNumber).toBe(2)
    // Сдался последний на стороне — победила другая, все свободны.
    await BattleService.submitAction(mate.userId, id, { action: 'surrender' })
    const end = await testPrisma.battle.findUniqueOrThrow({ where: { id } })
    expect(end.status).toBe('FINISHED')
    expect([x.id, y.id]).toContain(end.winnerId)
    expect(await testPrisma.character.count({ where: { status: 'IN_BATTLE' } })).toBe(0)
    const gave = await testPrisma.battleParticipant.findMany({ where: { battleId: id, isSurrendered: true } })
    expect(gave.map(p => p.characterId).sort()).toEqual([a.id, mate.id].sort())
  })

  it('замёрзший сдаться не может ни в дуэли, ни в групповом бою (Дима 24.12)', async () => {
    const skip = { action: 'block', timeout: true }
    for (const type of ['PVP_DUEL', 'CLAN'] as const) {
      const [a, x] = [await fighter(), await fighter()]
      const id = await battle(type, [a], [x])
      for (let i = 0; i < 2; i++) {
        expect(partOf(await stateOf(id), a).frozen ?? false).toBe(false)
        await BattleService.submitAction(a.userId, id, skip)
        await BattleService.submitAction(x.userId, id, block)
      }
      expect(partOf(await stateOf(id), a).frozen).toBe(true)
      // И до хода таймера, и после него.
      await expect(BattleService.submitAction(a.userId, id, { action: 'surrender' })).rejects.toThrow('сдаться нельзя')
      await BattleService.submitAction(a.userId, id, skip)
      await expect(BattleService.submitAction(a.userId, id, { action: 'surrender' })).rejects.toThrow('сдаться нельзя')
      expect((await testPrisma.battle.findUniqueOrThrow({ where: { id } })).status).toBe('ACTIVE')
      expect((await testPrisma.character.findUniqueOrThrow({ where: { id: a.id } })).status).toBe('IN_BATTLE')
      // Соперник не замёрз и сдаться по-прежнему может.
      await BattleService.submitAction(x.userId, id, { action: 'surrender' })
      expect((await testPrisma.battle.findUniqueOrThrow({ where: { id } })).status).toBe('FINISHED')
    }
  })

  it('замёрзли оба: бой кончается по пределу раундов, а не висит', async () => {
    const [a, x] = [await fighter(), await fighter()]
    const id = await battle('PVP_DUEL', [a], [x])
    await arrange(id, s => { partOf(s, a).frozen = true; partOf(s, x).frozen = true; s.roundNumber = BalanceConfig.battleRounds.duel })
    for (const f of [a, x]) await BattleService.submitAction(f.userId, id, { action: 'block', timeout: true })
    expect((await testPrisma.battle.findUniqueOrThrow({ where: { id } })).status).toBe('FINISHED')
    expect(await testPrisma.character.count({ where: { status: 'IN_BATTLE' } })).toBe(0)
  })

  it('сдался последним, когда остальные уже сходили: раунд не зависает', async () => {
    const [a, mate, x] = [await fighter(), await fighter(), await fighter()]
    const id = await battle('CLAN', [a, mate], [x])
    await BattleService.submitAction(mate.userId, id, block)
    await BattleService.submitAction(x.userId, id, block)
    await BattleService.submitAction(a.userId, id, { action: 'surrender' })
    expect((await stateOf(id)).roundNumber).toBe(2)
  })

  it('смена оружия одним бойцом не проматывает раунд всему групповому бою', async () => {
    const [a, b] = [await fighter(), await fighter()]
    const w = await gun(a, 'LEFT_HAND', {}, { isEquipped: false, armorSlot: null })
    const id = await battle('CLAN', [a], [b])
    await BattleService.submitAction(a.userId, id, { action: 'change_weapon', itemInstanceId: w.id, weaponHand: 'LEFT_HAND' })
    expect((await stateOf(id)).roundNumber).toBe(1)
    await BattleService.submitAction(b.userId, id, block)
    const s = await stateOf(id)
    expect(s.roundNumber).toBe(2)
    expect(partOf(s, a).leftWeaponInstanceId).toBe(w.id)
  })

  it('шаг на крайний ряд и столбец большого поля сервер принимает', () => {
    expect(ActionSchema.safeParse({ action: 'move', moveTo: { x: 9, y: 9 } }).success).toBe(true)
    expect(ActionSchema.safeParse({ action: 'move', moveTo: { x: 10, y: 0 } }).success).toBe(false)
  })

  it('вылеченное аптечкой идёт в зачёт урона противника', async () => {
    const a = await fighter({}, 1000), b = await fighter({}, 1000)
    await testPrisma.character.update({ where: { id: a.id }, data: { hpCurrent: 500 } })
    const pill = await give(a, { type: 'CONSUMABLE', healPercent: 20 }, { isEquipped: false })
    await testPrisma.character.update({ where: { id: a.id }, data: { battleLoadoutJson: [pill.id] } })
    const id = await battle('PVP_DUEL', [a], [b])
    await BattleService.submitAction(a.userId, id, { action: 'use_item', itemInstanceId: pill.id })
    const p = partOf(await stateOf(id), a)
    expect(p.hpCurrent).toBe(700)
    expect(p.healedTotal).toBe(200)
  })

  it('опыт в журнале дуэли равен начисленному: повтор и травма учтены, дробей нет', async () => {
    const a = await fighter({ agi: 300, str: 900 }, 1000), b = await fighter({ agi: 1 }, 1000)
    await killer(a)
    await testPrisma.character.update({ where: { id: a.id }, data: { injuryTier: 'LIGHT', injuryUntil: new Date(Date.now() + 3_600_000) } })
    for (let round = 0; round < 3; round++) {
      await testPrisma.character.updateMany({ where: { id: { in: [a.id, b.id] } }, data: { status: 'IN_BATTLE', hpCurrent: 1000 } })
      const before = await testPrisma.character.findUniqueOrThrow({ where: { id: a.id } })
      const id = await battle('PVP_DUEL', [a], [b])
      await arrange(id, s => { partOf(s, a).position = { x: 4, y: 5 }; partOf(s, b).position = { x: 5, y: 5 } })
      await BattleService.submitAction(a.userId, id, hitBoth)
      const done = await BattleService.submitAction(b.userId, id, { ...hitBoth, attackZones: ['LEGS', 'LEGS'] }) as { battleOver: boolean; char1: { expGain: number } }
      expect(done.battleOver).toBe(true)
      const after = await testPrisma.character.findUniqueOrThrow({ where: { id: a.id } })
      const part = await testPrisma.battleParticipant.findFirstOrThrow({ where: { battleId: id, characterId: a.id } })
      const gained = after.battleExp - before.battleExp
      if (after.battleLevel === before.battleLevel) expect(part.expGained).toBe(gained)
      expect(done.char1.expGain).toBe(part.expGained)
    }
  })

  it('выбитое ботом оружие больше не даёт характеристик, как в дуэли', async () => {
    const a = await fighter({ agi: 1, str: 1 }, 100_000)
    await testPrisma.character.update({ where: { id: a.id }, data: { status: 'ACTIVE' } })
    await gun(a, 'LEFT_HAND', { maxRange: 10 }, { bonuses: bonuses({ stats: { agi: 500 } }) })
    const bot = await testPrisma.bot.create({ data: {
      code: uid('bot'), name: 'Бот', battleLevel: 10, hpMax: 100_000,
      stats: { str: 5, agi: 200, rea: 1, acc: 5, end: 1, luck: 1, agr: 1 }, equipment: { weapon: { minDamage: 5, maxDamage: 5, accuracy: 0.7, maxRange: 1 } },
    } })
    const { battleId } = await BattleService.startPve(a.userId, bot.code) as { battleId: string }
    await arrange(battleId, s => { const p = s.participants.find(q => q.botId)!, me = partOf(s, a); me.position = { x: 4, y: 5 }; p.position = { x: 5, y: 5 }; me.wounds = { LEFT_ARM: 3 } })
    for (let i = 0; i < 8; i++) await BattleService.submitAction(a.userId, battleId, hitBoth)
    const mine = await testPrisma.battleTurn.findMany({ where: { battleId, action: 'ATTACK', actorCharId: a.id } })
    expect(mine.length).toBeGreaterThan(8)
    // Ловкость 1 против 200: без пистолета с +500 ловкости попасть нельзя.
    expect(mine.filter(t => t.hit)).toHaveLength(0)
  })

  it('в дуэли про пустую руку не пишем «оружие выбито»', async () => {
    const a = await fighter({ agi: 300, str: 30 }, 100_000), b = await fighter({ agi: 1 }, 100_000)
    const id = await battle('PVP_DUEL', [a], [b])
    await arrange(id, s => { partOf(s, a).position = { x: 4, y: 5 }; partOf(s, b).position = { x: 5, y: 5 }; partOf(s, b).wounds = { LEFT_ARM: 2 } })
    await BattleService.submitAction(a.userId, id, { ...hitBoth, attackZones: ['LEFT_ARM', 'LEFT_ARM'] })
    await BattleService.submitAction(b.userId, id, { action: 'attack', stance: 'attack2', attackZones: ['LEGS', 'LEGS'] })
    const lines = (await testPrisma.battleTurn.findMany({ where: { battleId: id, actorCharId: a.id } })).map(t => t.logLine ?? '').join('|')
    expect(lines).toContain('левая рука выведена из строя')
    expect(lines).not.toContain('оружие выбито')
  })

  it('износ по двум зонам одной вещи складывается, а не затирает сам себя', async () => {
    const a = await fighter({ agi: 300, str: 1 }, 100_000), b = await fighter({ agi: 1 }, 100_000)
    const gloves = await give(b, { type: 'ARMOR', armor: 5 }, { armorSlot: 'GLOVES', durabilityCurrent: 1000, durabilityMax: 1000 })
    const wear = BalanceConfig.durability as { armorLossPerHit: number }
    const usual = wear.armorLossPerHit
    wear.armorLossPerHit = 1
    const id = await battle('PVP_DUEL', [a], [b])
    await arrange(id, s => { partOf(s, a).position = { x: 4, y: 5 }; partOf(s, b).position = { x: 5, y: 5 } })
    for (let i = 0; i < 25; i++) {
      await BattleService.submitAction(a.userId, id, { ...hitBoth, attackZones: ['LEFT_ARM', 'RIGHT_ARM'] })
      await BattleService.submitAction(b.userId, id, { action: 'attack', stance: 'attack2', attackZones: ['LEGS', 'LEGS'] })
    }
    wear.armorLossPerHit = usual
    const hits = await testPrisma.battleTurn.count({ where: { battleId: id, actorCharId: a.id, hit: true, dodge: false, block: false } })
    const lost = 1000 - (await testPrisma.itemInstance.findUniqueOrThrow({ where: { id: gloves.id } })).durabilityCurrent
    expect(hits).toBe(50)
    expect(lost).toBe(50)
  })

  it('удар, который принял помощник, не отменяет удар второй рукой', async () => {
    const a = await fighter({ agi: 300, str: 900 }, 1000), b = await fighter({ agi: 1 }, 50)
    const id = await battle('CLAN', [a], [b])
    await killer(a)
    const row = await testPrisma.helper.create({ data: { characterId: b.id, name: 'Пит', kind: 'COMBAT', professionCode: 'loader' } })
    let doubles = 0
    for (let i = 0; i < 12; i++) {
      const s = await BattleRedis.getState<LiveBattleState>(id)
      if (!s) break
      await arrange(id, st => {
        partOf(st, a).position = { x: 4, y: 5 }; partOf(st, b).position = { x: 5, y: 5 }; Object.assign(partOf(st, b), { hpCurrent: 50, isAlive: true, wounds: {} })
        partOf(st, b).helper = figure('helper', row.id, { x: 6, y: 5 }, 100_000) as never
      })
      const round = s.roundNumber
      await BattleService.submitAction(a.userId, id, hitBoth)
      await BattleService.submitAction(b.userId, id, { action: 'attack', stance: 'attack2', attackZones: ['LEGS', 'LEGS'] })
      const mine = await testPrisma.battleTurn.findMany({ where: { battleId: id, roundNumber: round, actorCharId: a.id, action: 'ATTACK' }, orderBy: { createdAt: 'asc' } })
      const guarded = mine.filter(t => t.targetHelperId)
      // Принял первый — второй обязан быть нанесён (в помощника или в хозяина).
      if (guarded.length > 0) { expect(mine).toHaveLength(2); doubles++ }
    }
    expect(doubles).toBeGreaterThan(0)
  })

  it('выбитый боец больше не «уходит в защиту» в журнале', async () => {
    const [a, mate, x] = [await fighter({ agi: 1 }, 50), await fighter({}, 5000), await fighter({ agi: 300, str: 900 }, 5000)]
    await killer(x)
    const id = await battle('CLAN', [a, mate], [x])
    await arrange(id, s => { partOf(s, a).position = { x: 4, y: 5 }; partOf(s, x).position = { x: 5, y: 5 }; partOf(s, mate).position = { x: 0, y: 5 } })
    const target = partOf(await stateOf(id), a).participantId
    await BattleService.submitAction(x.userId, id, { ...hitBoth, targetParticipantId: target })
    await BattleService.submitAction(a.userId, id, { action: 'attack', stance: 'attack2', attackZones: ['LEGS', 'LEGS'] })
    await BattleService.submitAction(mate.userId, id, block)
    for (let i = 0; i < 3; i++) { await BattleService.submitAction(x.userId, id, block); await BattleService.submitAction(mate.userId, id, block) }
    expect(partOf(await stateOf(id), a).isAlive).toBe(false)
    expect(await testPrisma.battleTurn.count({ where: { battleId: id, actorCharId: a.id, action: 'BLOCK' } })).toBe(0)
  })

  it('люди выбиты с обеих сторон, стоят собаки: бой доигрывается сам, а не зависает', async () => {
    const [a, b] = [await fighter({}, 100), await fighter({}, 100)]
    for (const f of [a, b]) { await killer(f); await give(f, { type: 'ACCESSORY' }, { bonuses: bonuses({ charms: { antiDodge: 60 } }) }) }
    const id = await battle('CLAN', [a], [b])
    const dogs = await Promise.all([a, b].map(f => testPrisma.characterPet.create({ data: { characterId: f.id, code: 'dog', name: 'Пёс' } })))
    await arrange(id, s => {
      Object.assign(partOf(s, a), { position: { x: 4, y: 5 }, dog: figure('dog', dogs[0].id, { x: 3, y: 5 }) })
      Object.assign(partOf(s, b), { position: { x: 5, y: 5 }, dog: figure('dog', dogs[1].id, { x: 6, y: 5 }) })
    })
    await BattleService.submitAction(a.userId, id, hitBoth)
    const done = await BattleService.submitAction(b.userId, id, hitBoth) as { battleOver: boolean }
    expect(done.battleOver).toBe(true)
    expect((await testPrisma.battle.findUniqueOrThrow({ where: { id } })).status).toBe('FINISHED')
    expect(await testPrisma.character.count({ where: { status: 'IN_BATTLE' } })).toBe(0)
  })

  it('сломанным в бою оружием дальше не бьют', async () => {
    const a = await fighter({ agi: 300, str: 1 }, 100_000), b = await fighter({ agi: 1 }, 100_000)
    const w = await gun(a, 'LEFT_HAND', { minDamage: 500, maxDamage: 500 })
    await testPrisma.itemInstance.update({ where: { id: w.id }, data: { durabilityCurrent: 0, status: 'BROKEN', isEquipped: false, armorSlot: null } })
    const id = await battle('PVP_DUEL', [a], [b])
    await arrange(id, s => { partOf(s, a).position = { x: 4, y: 5 }; partOf(s, b).position = { x: 5, y: 5 }; partOf(s, a).leftWeaponInstanceId = w.id })
    await BattleService.submitAction(a.userId, id, { action: 'attack', stance: 'mixed', attackZones: ['CHEST'], attackHands: ['LEFT_HAND'], blockZones: [] })
    await BattleService.submitAction(b.userId, id, { action: 'attack', stance: 'attack2', attackZones: ['LEGS', 'LEGS'] })
    const hit = await testPrisma.battleTurn.findFirstOrThrow({ where: { battleId: id, actorCharId: a.id, action: 'ATTACK' } })
    expect(hit.finalDamage).toBeLessThan(200)
  })
})

/** Вызванная на поле фигура: числа как у настоящих. */
function figure(kind: 'helper' | 'dog', id: string, position: GridPosition, hp = 300) {
  return { id, name: kind, level: 5, hp, hpMax: hp, alive: true, damageDealt: 0, summoned: true, position,
    ...(kind === 'helper' ? { tactic: 'DEFENSIVE' } : { stats: { str: 3, agi: 3, rea: 2, acc: 2, end: 3, luck: 2 } }) }
}

// ---------------------------------------------------------------
// Случайные бои
// ---------------------------------------------------------------
/** Свой счётчик случайности: упавший прогон повторяется тем же числом. */
function seeded(seed: number) {
  let s = seed >>> 0
  return () => { s = (s + 0x6d2b79f5) >>> 0; let t = s; t = Math.imul(t ^ (t >>> 15), t | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61); return ((t ^ (t >>> 14)) >>> 0) / 4294967296 }
}
const STAT_KEYS = ['str', 'end', 'luck', 'agi', 'agr', 'rea', 'aluck']
const CHARMS = ['antiDodge', 'antiLuck', 'antiCrit', 'antiCounter']
const MASTERIES = ['fist', 'defense', 'weapon', 'accuracy']

async function randomFighter(rnd: () => number) {
  const n = (max: number) => Math.floor(rnd() * max)
  const f = await fighter({ str: 1 + n(60), agi: 1 + n(60), rea: 1 + n(40), end: 1 + n(60), luck: 1 + n(60), agr: 1 + n(60) }, (20 + n(100)) * 5)
  const roll = (keys: string[], max: number) => Object.fromEntries(keys.filter(() => rnd() < 0.4).map(k => [k, 1 + n(max)]))
  for (const slot of ['HEAD', 'CHEST', 'GLOVES', 'LEGS', 'FEET']) {
    if (rnd() < 0.6) await give(f, { type: 'ARMOR', armor: n(20) }, { armorSlot: slot, bonuses: bonuses({ stats: roll(STAT_KEYS, 30), charms: roll(CHARMS, 40), minusCharms: roll(CHARMS, 40), mastery: roll(MASTERIES, 25), minusMastery: roll(MASTERIES, 25) }) })
  }
  const two = rnd() < 0.15
  if (two) await gun(f, 'LEFT_HAND', { weaponType: 'SHOTGUN', maxRange: 3 })
  else for (const hand of ['LEFT_HAND', 'RIGHT_HAND'] as const) if (rnd() < 0.5) await gun(f, hand, rnd() < 0.5 ? {} : { weaponType: 'KNIFE', maxRange: 1 })
  // Запасные вещи в сумке: оружие и броню можно сменить посреди боя.
  if (rnd() < 0.6) await gun(f, 'LEFT_HAND', rnd() < 0.5 ? {} : { weaponType: 'KNIFE', maxRange: 1 }, { isEquipped: false, armorSlot: null })
  if (rnd() < 0.6) await give(f, { type: 'ARMOR', armor: n(20), armorSlot: 'CHEST' }, { isEquipped: false, armorSlot: null })
  const pills: string[] = []
  for (let i = 0; i < n(3); i++) pills.push((await give(f, { type: 'CONSUMABLE', healPercent: 10 + n(5) * 5 }, { isEquipped: false })).id)
  await testPrisma.character.update({ where: { id: f.id }, data: { battleLoadoutJson: pills } })
  return f
}

const who = (s: LiveBattleState, characterId: string | null, botId: string | null) =>
  s.participants.find(p => (characterId && p.characterId === characterId) || (botId && p.botId === botId))

/** Ход: чаще удар, иногда шаг к врагу, если до него не достать. */
function randomTurn(s: LiveBattleState, me: LiveParticipant, rnd: () => number) {
  const zone = () => BODY_ZONES[Math.floor(rnd() * BODY_ZONES.length)]
  // Бить можно и чужих помощников с собаками: у врага могли остаться только они.
  const foes = [...s.participants.filter(p => p.side !== me.side && p.isAlive), ...companionCells(s.participants).filter(c => c.side !== me.side)]
  const foe = foes[Math.floor(rnd() * foes.length)]
  const board = [...s.participants.map(p => ({ participantId: p.participantId, side: p.side, isAlive: p.isAlive, position: p.position })), ...companionCells(s.participants)]
  const walls = (s.obstacles ?? []) as GridPosition[]
  const inArena = (c: GridPosition) => !s.arena || (c.x >= s.arena.x0 && c.x <= s.arena.x1 && c.y >= s.arena.y0 && c.y <= s.arena.y1)
  if (foe && gridDistance(me.position, foe.position) > 1 && rnd() < 0.8) {
    const cells = hexNeighbours(me.position).filter(c => inArena(c) && !walls.some(w => samePosition(w, c)) && canMoveTo(board.find(p => p.participantId === me.participantId)!, c, board))
      .sort((p, q) => gridDistance(p, foe.position) - gridDistance(q, foe.position))
    // Чаще идём настоящим путём в обход забора, иногда напрямик, как ходят люди.
    const path = stepAlongPath(me.position, foe.position, [...arenaBlockers(s.arena ?? undefined, walls), ...board], me.participantId)
    const step = path && rnd() < 0.8 ? path : cells[0]
    if (step) return { action: 'move', moveTo: step }
  }
  const stance: Stance = rnd() < 0.6 ? 'attack2' : rnd() < 0.7 ? 'mixed' : 'defense4'
  return {
    action: 'attack', stance, targetParticipantId: foe?.participantId,
    attackZones: [zone(), zone()], attackHands: ['LEFT_HAND', 'RIGHT_HAND'], blockZones: [zone(), zone(), zone(), zone()],
  }
}

describe('бой: случайные бои с проверкой каждого раунда', () => {
  beforeAll(async () => { await testPrisma.$connect(); await getRedis().ping() })
  beforeEach(async () => { await cleanDatabase(); await getRedis().flushdb() })
  afterAll(async () => { await testPrisma.$disconnect(); await disconnectRedis() })

  type Kind = 'duel' | 'duelfigures' | 'team' | 'siege' | 'figures' | 'pve'
  async function play(kind: Kind, seed: number) {
    const rnd = seeded(seed)
    const size = kind === 'duel' || kind === 'duelfigures' || kind === 'pve' ? 1 : 2 + Math.floor(rnd() * 2)
    const sides: Fighter[][] = [[], []]
    for (const side of kind === 'pve' ? [sides[0]] : sides) for (let i = 0; i < size; i++) side.push(await randomFighter(rnd))
    const all = sides.flat()
    let id: string
    let botId = ''
    if (kind === 'pve') {
      const n = (max: number) => 1 + Math.floor(rnd() * max)
      await testPrisma.character.update({ where: { id: all[0].id }, data: { status: 'ACTIVE' } })
      const bot = await testPrisma.bot.create({ data: {
        code: uid('bot'), name: 'Бот', battleLevel: 10, hpMax: n(100) * 5,
        stats: { str: n(40), agi: n(60), rea: n(30), acc: 5, end: n(40), luck: n(40), agr: n(40) },
        equipment: { weapon: { minDamage: 5, maxDamage: 5 + n(30), accuracy: 0.7, maxRange: rnd() < 0.4 ? 3 : 1 } },
      } })
      botId = bot.id
      id = (await BattleService.startPve(all[0].userId, bot.code) as { battleId: string }).battleId
    } else id = await battle(kind === 'duel' || kind === 'duelfigures' ? 'PVP_DUEL' : 'CLAN', sides[0], sides[1], kind === 'siege')
    // Помощник и собака: настоящие записи в базе, клетка — тем же вызовом, что в игре.
    if (kind === 'figures' || kind === 'duelfigures' || kind === 'pve' || kind === 'siege') {
      for (const f of all) for (const body of ['helper', 'dog'] as const) {
        if (rnd() < 0.4) continue
        const rowId = body === 'helper'
          ? (await testPrisma.helper.create({ data: { characterId: f.id, name: 'Пит', kind: 'COMBAT', professionCode: 'loader' } })).id
          : (await testPrisma.characterPet.create({ data: { characterId: f.id, code: 'dog', name: 'Пёс' } })).id
        const tactic = ['ATTACK', 'STANDARD', 'DEFENSIVE'][Math.floor(rnd() * 3)]
        // Половина помощников одета (Дима 02.01): оружие в руках, броня с прибавками.
        const dressed = body === 'helper' && rnd() < 0.5
        if (dressed) {
          const onHelper = { isEquipped: false, status: 'EQUIPPED', helperId: rowId }
          for (const hand of ['LEFT_HAND', 'RIGHT_HAND'] as const) if (rnd() < 0.6) await gun(f, hand, rnd() < 0.5 ? {} : { weaponType: 'KNIFE', maxRange: 1 }, onHelper)
          for (const slot of ['HEAD', 'CHEST', 'LEGS']) if (rnd() < 0.6) await give(f, { type: 'ARMOR', armor: Math.floor(rnd() * 20) }, { ...onHelper, armorSlot: slot, bonuses: bonuses({ stats: { end: 1 + Math.floor(rnd() * 20), agi: 1 + Math.floor(rnd() * 20) }, charms: { antiCrit: Math.floor(rnd() * 30) } }) })
        }
        await arrange(id, s => { (partOf(s, f) as unknown as Record<string, unknown>)[body] = { ...figure(body, rowId, { x: 0, y: 0 }, 50 + Math.floor(rnd() * 50) * 5), ...(body === 'helper' ? { tactic, dressed } : {}), summoned: false, position: undefined } })
        await BattleService.summonCompanion(id, f.userId, body)
      }
    }
    const expBefore = new Map((await testPrisma.character.findMany({ where: { id: { in: all.map(f => f.id) } } })).map(c => [c.id, c]))
    const where = `${kind} seed ${seed}`
    let last: LiveBattleState = await stateOf(id)
    for (let guard = 0; guard <= BalanceConfig.battleRounds.team; guard++) {
      const start = await BattleRedis.getState<LiveBattleState>(id)
      if (!start) break
      last = start
      const round = start.roundNumber
      for (const f of all) {
        const now = await BattleRedis.getState<LiveBattleState>(id)
        if (!now || now.roundNumber !== round) break
        const me = partOf(now, f)
        if (!me.isAlive || me.hasActedThisRound) continue
        if (!me.frozen && me.pocketItemIds?.length && rnd() < 0.2) {
          const had = me.hpCurrent
          const pill = me.pocketItemIds[0]
          await BattleService.submitAction(f.userId, id, { action: 'use_item', itemInstanceId: pill })
          const healed = partOf(await stateOf(id), f)
          expect(healed.hpCurrent, where).toBeGreaterThanOrEqual(had)
          expect(healed.hpCurrent, where).toBeLessThanOrEqual(healed.hpMax)
          expect(healed.healedTotal - me.healedTotal, `${where}: лечение в зачёт`).toBe(healed.hpCurrent - had)
        }
        const fresh = await stateOf(id)
        last = fresh
        const mine = partOf(fresh, f)
        // Пропустил ход (или замёрз): за бойца ходит таймер, тем же вызовом, что воркер.
        if (mine.frozen || rnd() < 0.04) { seen.skips++; await BattleService.submitAction(f.userId, id, { action: 'block', timeout: true }); continue }
        if (rnd() < 0.015) { seen.surrenders++; await BattleService.submitAction(f.userId, id, { action: 'surrender' }); continue }
        const turn = randomTurn(fresh, mine, rnd)
        const bag = rnd() < 0.15 ? await testPrisma.itemInstance.findMany({ where: { ownerId: f.id, isEquipped: false, template: { type: { in: ['WEAPON', 'ARMOR'] } } }, include: { template: true }, orderBy: { id: 'asc' } }) : []
        const item = bag[Math.floor(rnd() * bag.length)]
        if (item) {
          const hand: AttackHand = rnd() < 0.5 ? 'LEFT_HAND' : 'RIGHT_HAND'
          const swap = item.template.type === 'ARMOR' ? { ...turn, swapArmor: { zone: 'CHEST' as const, itemInstanceId: item.id } }
            : rnd() < 0.3 ? { action: 'change_weapon', itemInstanceId: item.id, weaponHand: hand }
              : { ...turn, swapWeapon: { hand, itemInstanceId: item.id } }
          try { await BattleService.submitAction(f.userId, id, swap); seen.swaps++; continue } catch (error) {
            // Отказ по правилам — не ошибка: ходим без замены. Любой другой сбой роняет прогон.
            if (!(error instanceof AppError)) throw error
            seen.refused++
          }
        }
        await BattleService.submitAction(f.userId, id, turn)
      }
      // Сверка журнала раунда со здоровьем.
      const after = await BattleRedis.getState<LiveBattleState>(id)
      // Остались одни фигуры — остаток боя идёт сам, раунд за раундом сверять нечего.
      if (!after && await testPrisma.battleTurn.count({ where: { battleId: id, roundNumber: { gt: round } } })) break
      const rows = await testPrisma.battleParticipant.findMany({ where: { battleId: id } })
      const turns = await testPrisma.battleTurn.findMany({ where: { battleId: id, roundNumber: round, action: 'ATTACK' } })
      for (const t of turns) {
        expect(t.finalDamage % 5, `${where} раунд ${round}: урон кратен 5`).toBe(0)
        if (!t.hit || t.dodge || t.block) expect(t.finalDamage, `${where} раунд ${round}: мимо, а урон есть`).toBe(0)
        const actor = who(last, t.actorCharId, t.actorBotId), target = who(last, t.targetCharId, t.targetBotId)
        if (actor && target) expect(actor.side, `${where}: удар по своему`).not.toBe(target.side)
      }
      for (const before of last.participants) {
        const cid = before.characterId ?? null, bid = before.botId ?? null
        const hp = after ? who(after, cid, bid)!.hpCurrent : rows.find(r => cid ? r.characterId === cid : r.botId === bid)!.hpCurrent
        const taken = turns.filter(t => cid ? t.targetCharId === cid : t.targetBotId === bid).reduce((sum, t) => sum + t.finalDamage, 0)
        const back = turns.filter(t => cid ? t.actorCharId === cid : t.actorBotId === bid).reduce((sum, t) => sum + Number(/ответка (\d+)/.exec(t.logLine ?? '')?.[1] ?? 0), 0)
        expect(hp, `${where} раунд ${round}: здоровье и журнал`).toBe(Math.max(0, before.hpCurrent - taken - back))
      }
      if (after) {
        const standing = [...after.participants.filter(p => p.isAlive), ...after.participants.flatMap(p => [p.helper, p.dog]).filter(b => b?.summoned && b.alive)]
        const cells = standing.map(p => `${p!.position!.x}:${p!.position!.y}`)
        expect(new Set(cells).size, `${where}: двое в одной клетке`).toBe(cells.length)
        if (kind === 'siege') for (const w of SIEGE_WALL) expect(cells, `${where}: стоит на заборе`).not.toContain(`${w.x}:${w.y}`)
        expect(after.roundNumber, where).toBe(round + 1)
      }
    }
    const row = await testPrisma.battle.findUniqueOrThrow({ where: { id }, include: { participants: true } })
    expect(row.status, where).toBe('FINISHED')
    expect(await testPrisma.character.count({ where: { id: { in: all.map(f => f.id) }, status: 'IN_BATTLE' } }), `${where}: застрял в бою`).toBe(0)
    if (kind === 'pve') {
      const bot = row.participants.find(p => p.botId === botId)!
      expect(row.winnerId, `${where}: победитель`).toBe(bot.hpCurrent > 0 ? null : all[0].id)
    }
    const figures = kind === 'pve' || kind === 'figures' || kind === 'duelfigures' || kind === 'siege'
    const alive = [1, 2].filter(side => row.participants.some(p => p.side === side && p.hpCurrent > 0 && !p.isSurrendered))
    if (figures) { /* победить могла сторона, где стоит только фигура */ }
    else if (alive.length === 1) expect(row.participants.find(p => p.characterId === row.winnerId)?.side, `${where}: победитель`).toBe(alive[0])
    else expect(row.winnerId, `${where}: ничья`).toBeNull()
    for (const p of row.participants.filter(q => q.characterId)) {
      const was = expBefore.get(p.characterId!)!
      const now = await testPrisma.character.findUniqueOrThrow({ where: { id: p.characterId! } })
      if (now.battleLevel === was.battleLevel) expect(now.battleExp - was.battleExp, `${where}: опыт в журнале и у бойца`).toBe(p.expGained)
    }
    // Замены посреди боя: на одном месте не больше одной надетой вещи.
    for (const f of all) {
      const worn = await testPrisma.itemInstance.findMany({ where: { ownerId: f.id, isEquipped: true, template: { type: { in: ['WEAPON', 'ARMOR'] } } } })
      const slots = worn.map(i => i.armorSlot)
      expect(new Set(slots).size, `${where}: две вещи на одном месте (${slots.join(', ')})`).toBe(slots.length)
      // Вещь помощника хозяин в бою не забирает: она либо на нём, либо сломалась и лежит в сумке.
      expect(await testPrisma.itemInstance.count({ where: { ownerId: f.id, helperId: { not: null }, OR: [{ isEquipped: true }, { status: { not: 'EQUIPPED' } }] } }), `${where}: вещь помощника`).toBe(0)
    }
    // Урон участников сходится с журналом боя.
    const log = await testPrisma.battleTurn.findMany({ where: { battleId: id, action: 'ATTACK' } })
    const dealt = row.participants.reduce((s, p) => s + p.damageDealt, 0), got = row.participants.reduce((s, p) => s + p.damageReceived, 0)
    if (!figures) expect(dealt, `${where}: нанесено и получено`).toBe(got)
    return { rounds: row.roundCount, hits: log.filter(t => t.hit && !t.block).length, strikes: log.length, draw: row.winnerId === null }
  }

  const seen = { skips: 0, surrenders: 0, swaps: 0, refused: 0 }
  const COUNT = Number(process.env.BATTLE_AUDIT ?? 6)
  const FROM = Number(process.env.BATTLE_AUDIT_FROM ?? 1)
  for (const kind of ['duel', 'duelfigures', 'team', 'siege', 'figures', 'pve'] as const) {
    it(`${kind}: здоровье, журнал, клетки и опыт сходятся`, async () => {
      const total = { battles: 0, rounds: 0, strikes: 0, hits: 0, draws: 0 }
      for (let i = 0; i < COUNT; i++) {
        // Кости сервера тоже от номера боя: любую находку можно повторить один в один.
        const dice = vi.spyOn(Math, 'random').mockImplementation(seeded((FROM + i) * 7919))
        const r = await play(kind, FROM + i).finally(() => dice.mockRestore())
        total.battles++; total.rounds += r.rounds; total.strikes += r.strikes; total.hits += r.hits; total.draws += r.draw ? 1 : 0
      }
      console.log(JSON.stringify({ kind, ...total, ...seen }))
      Object.assign(seen, { skips: 0, surrenders: 0, swaps: 0, refused: 0 })
      expect(total.battles).toBe(COUNT)
    }, 900_000)
  }
})
