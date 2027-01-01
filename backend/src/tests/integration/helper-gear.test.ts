/**
 * Одежда боевого помощника (Дима 02.01.2027: «помощников боевых одевать нужно так же,
 * как оригиналов. Шмот такой же можно использовать. Надеть на себя или на помощника»).
 */
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import type { ItemTemplate } from '@prisma/client'
import { BattleService, type LiveBattleState } from '../../modules/battles/battles.service'
import { helperHpMax } from '../../modules/battles/combat-helper'
import { GovernmentShopService } from '../../modules/government-shop/government-shop.service'
import { ItemsRepository } from '../../modules/items/item-instance.repository'
import { runTemporaryItems } from '../../modules/items/temporary'
import { HelpersService } from '../../modules/premium/helpers.service'
import { BattleRedis, disconnectRedis, getRedis } from '../../shared/db/redis'
import { cleanDatabase, testPrisma, uid } from './helpers'

type Owner = Awaited<ReturnType<typeof owner>>

async function owner(level = 5) {
  const login = uid('hg')
  const user = await testPrisma.user.create({ data: { login, email: `${login}@test.local`, passwordHash: 'x' } })
  const character = await testPrisma.character.create({
    data: {
      userId: user.id, nickname: login.slice(0, 20), archetype: 'STREET', hpCurrent: 400, hpMax: 400, money: 10_000, dollars: 1_000,
      battleLevel: level, status: 'ACTIVE', isPremium: true, premiumExpiresAt: new Date(Date.now() + 30 * 86_400_000),
    },
  })
  await testPrisma.characterStats.create({ data: { characterId: character.id, str: 5 } })
  const helper = await testPrisma.helper.create({ data: { characterId: character.id, name: 'Пират', kind: 'COMBAT', professionCode: 'combat', tactic: 'STANDARD', rentPaidUntil: new Date(Date.now() + 30 * 86_400_000) } })
  return { user, character, helper }
}

async function thing(o: Owner, template: Partial<ItemTemplate>, item: Record<string, unknown> = {}) {
  const row = await testPrisma.itemTemplate.create({ data: {
    code: uid('thing'), name: 'Вещь', type: 'ARMOR', weight: 1, durabilityMax: 50, priceBase: 100, isSellable: true, ...template,
  } as never })
  return testPrisma.itemInstance.create({ data: { templateId: row.id, ownerId: o.character.id, durabilityCurrent: 50, durabilityMax: 50, weight: 1, sourceType: 'GOVERNMENT', ...item } as never })
}
const vest = (o: Owner, armor = 10, item = {}) => thing(o, { armorSlot: 'CHEST', armor }, item)
const gun = (o: Owner, damage = 40, more: Partial<ItemTemplate> = {}) => thing(o, { type: 'WEAPON', weaponType: 'PISTOL', minDamage: damage, maxDamage: damage, weaponAccuracy: 1, maxRange: 3, ...more })
const row = (id: string) => testPrisma.itemInstance.findUniqueOrThrow({ where: { id } })
const wear = (o: Owner, id: string, hand?: 'LEFT_HAND' | 'RIGHT_HAND') => HelpersService.wear(o.character.id, o.helper.id, id, hand)

/** Бой с ботом, помощник уже на поле; клетки задаёт тест. */
async function fight(o: Owner, cells: { owner: number; helper: number; bot: number }, botHp = 5000) {
  const bot = await testPrisma.bot.create({ data: {
    code: uid('bot'), name: 'Мишень', battleLevel: 1, hpMax: botHp, stats: { str: 1, agi: 0, rea: 0, acc: 1, end: 1, luck: 0, agr: 0, armor: 0 },
    equipment: { weapon: { minDamage: 20, maxDamage: 20, accuracy: 1, maxRange: 1 } },
  } })
  const { battleId } = await BattleService.startPve(o.user.id, bot.code) as { battleId: string }
  await BattleService.summonCompanion(battleId, o.user.id, 'helper')
  const s = (await BattleRedis.getState<LiveBattleState>(battleId))!
  const me = s.participants.find(p => p.characterId)!, foe = s.participants.find(p => p.botId)!
  me.position = { x: cells.owner, y: 5 }; me.helper!.position = { x: cells.helper, y: 5 }; foe.position = { x: cells.bot, y: 5 }
  s.obstacles = []
  await BattleRedis.setState(battleId, s)
  return battleId
}
const stand = (o: Owner, battleId: string) => BattleService.submitAction(o.user.id, battleId, { action: 'block', stance: 'defense4' })

describe('одежда боевого помощника', () => {
  beforeAll(async () => { await testPrisma.$connect(); await getRedis().ping() })
  beforeEach(async () => { await cleanDatabase(); await getRedis().flushdb() })
  afterAll(async () => { vi.restoreAllMocks(); await testPrisma.$disconnect(); await disconnectRedis() })

  it('вещь с себя переходит на помощника и обратно, надета только в одном месте', async () => {
    const o = await owner()
    const item = await vest(o, 10, { isEquipped: true, status: 'EQUIPPED', armorSlot: 'CHEST' })
    await wear(o, item.id)
    expect(await row(item.id)).toMatchObject({ helperId: o.helper.id, isEquipped: false, status: 'EQUIPPED', armorSlot: 'CHEST' })
    expect(await ItemsRepository.findEquipped(o.character.id)).toEqual([])

    await HelpersService.takeOff(o.character.id, o.helper.id, [item.id])
    expect(await row(item.id)).toMatchObject({ helperId: null, isEquipped: false, status: 'NORMAL', armorSlot: null })
    await expect(HelpersService.takeOff(o.character.id, o.helper.id, [item.id])).rejects.toMatchObject({ statusCode: 400 })
  })

  it('места как у хозяина: вторая куртка меняет первую, оружие в обе руки, двуручное освобождает руки', async () => {
    const o = await owner()
    const [first, second] = [await vest(o), await vest(o)]
    await wear(o, first.id); await wear(o, second.id)
    expect((await row(first.id)).helperId).toBeNull()
    const [left, right, big] = [await gun(o), await gun(o), await gun(o, 60, { weaponType: 'RIFLE' })]
    await wear(o, left.id); await wear(o, right.id)
    expect([(await row(left.id)).armorSlot, (await row(right.id)).armorSlot]).toEqual(['LEFT_HAND', 'RIGHT_HAND'])
    await wear(o, big.id)
    expect([(await row(left.id)).helperId, (await row(right.id)).helperId, (await row(big.id)).helperId]).toEqual([null, null, o.helper.id])
    // У хозяина те же места свободны: его вещи помощник не занимает.
    const own = await vest(o, 5, { isEquipped: true, status: 'EQUIPPED', armorSlot: 'CHEST' })
    await wear(o, first.id)
    expect((await row(own.id)).isEquipped).toBe(true)
  })

  it('отказы: чужая и сломанная вещь, уровень, рабочий помощник, бой', async () => {
    const o = await owner(2), other = await owner()
    await expect(wear(o, (await vest(other)).id)).rejects.toMatchObject({ statusCode: 403 })
    await expect(HelpersService.wear(o.character.id, other.helper.id, (await vest(o)).id)).rejects.toMatchObject({ statusCode: 404 })
    await expect(wear(o, (await vest(o, 1, { status: 'BROKEN', durabilityCurrent: 0 })).id)).rejects.toMatchObject({ statusCode: 400 })
    await expect(wear(o, (await thing(o, { armorSlot: 'CHEST', levelReq: 9 })).id)).rejects.toMatchObject({ statusCode: 400 })
    const worker = await testPrisma.helper.create({ data: { characterId: o.character.id, name: 'Работяга', kind: 'WORK', professionCode: 'loader' } })
    await expect(HelpersService.wear(o.character.id, worker.id, (await vest(o)).id)).rejects.toMatchObject({ statusCode: 422 })
    await testPrisma.character.update({ where: { id: o.character.id }, data: { status: 'IN_BATTLE' } })
    await expect(wear(o, (await vest(o)).id)).rejects.toMatchObject({ statusCode: 409 })
  })

  it('надетое на помощника не продать и не выбросить; увольнение, поломка и срок возвращают вещь', async () => {
    const o = await owner()
    const [a, b, c] = [await vest(o), await thing(o, { armorSlot: 'HEAD' }), await thing(o, { armorSlot: 'LEGS' }, { expiresAt: new Date(Date.now() + 60_000) })]
    for (const item of [a, b, c]) await wear(o, item.id)
    await expect(GovernmentShopService.sell(o.character.id, a.id)).rejects.toMatchObject({ statusCode: 409 })
    await expect(GovernmentShopService.discard(o.character.id, a.id)).rejects.toMatchObject({ statusCode: 409 })
    await ItemsRepository.updateDurability(b.id, 0)
    expect(await row(b.id)).toMatchObject({ status: 'BROKEN', helperId: null, armorSlot: null })
    await testPrisma.itemInstance.update({ where: { id: c.id }, data: { expiresAt: new Date(Date.now() - 1000) } })
    await runTemporaryItems()
    expect(await row(c.id)).toMatchObject({ status: 'DELETED', helperId: null })
    await HelpersService.dismiss(o.character.id, o.helper.id)
    expect(await row(a.id)).toMatchObject({ status: 'NORMAL', helperId: null, armorSlot: null })
  })

  it('здоровье растёт от вещей, как у хозяина, и видно в списке помощников', async () => {
    const o = await owner()
    const before = (await HelpersService.list(o.character.id)).items[0].combatHpMax
    expect(before).toBe(helperHpMax(1))
    await wear(o, (await thing(o, { armorSlot: 'CHEST', hpBonus: 20 })).id)
    const after = (await HelpersService.list(o.character.id)).items[0].combatHpMax
    expect(after).toBeGreaterThan(before)
    const id = await fight(o, { owner: 1, helper: 2, bot: 7 })
    expect((await BattleRedis.getState<LiveBattleState>(id))!.participants.find(p => p.helper)!.helper).toMatchObject({ hpMax: after, dressed: true })
  })

  it('стреляет из надетого издалека; без оружия с того же места только подходит', async () => {
    for (const armed of [true, false]) {
      const o = await owner()
      const weapon = armed ? await gun(o) : null
      if (weapon) await wear(o, weapon.id)
      const id = await fight(o, { owner: 1, helper: 2, bot: 5 })
      const dice = vi.spyOn(Math, 'random').mockReturnValue(0.5)
      await stand(o, id).finally(() => dice.mockRestore())
      const turns = await testPrisma.battleTurn.findMany({ where: { battleId: id, actorHelperId: o.helper.id } })
      expect(turns.map(t => t.action)).toEqual([armed ? 'ATTACK' : 'MOVE'])
      if (weapon) {
        expect(turns[0]).toMatchObject({ weaponId: weapon.id, sourceHand: 'LEFT_HAND' })
        expect(turns[0].finalDamage).toBeGreaterThan(0)
      }
    }
  })

  it('с плохим оружием вплотную бьёт не слабее, чем без вещей', async () => {
    const dealt: number[] = []
    for (const armed of [false, true]) {
      const o = await owner()
      await testPrisma.helper.update({ where: { id: o.helper.id }, data: { combatLevel: 9 } })
      if (armed) await wear(o, (await thing(o, { type: 'WEAPON', weaponType: 'KNIFE', minDamage: 1, maxDamage: 1, weaponAccuracy: 1, maxRange: 1 })).id)
      const id = await fight(o, { owner: 1, helper: 4, bot: 5 })
      const dice = vi.spyOn(Math, 'random').mockReturnValue(0.5)
      await stand(o, id).finally(() => dice.mockRestore())
      const turns = await testPrisma.battleTurn.findMany({ where: { battleId: id, actorHelperId: o.helper.id, action: 'ATTACK' } })
      dealt.push(turns.reduce((sum, t) => sum + t.finalDamage, 0))
    }
    expect(dealt[0]).toBeGreaterThan(0)
    expect(dealt[1]).toBeGreaterThanOrEqual(dealt[0])
  })

  it('броня помощника режет удар бота и изнашивается', async () => {
    const taken: number[] = []
    for (const armor of [0, 400]) {
      const o = await owner()
      const pieces = armor ? [await thing(o, { armorSlot: 'CHEST', armor }), await thing(o, { armorSlot: 'HEAD', armor }), await thing(o, { armorSlot: 'LEGS', armor }), await thing(o, { armorSlot: 'GLOVES', armor })] : []
      for (const piece of pieces) await wear(o, piece.id)
      const id = await fight(o, { owner: 1, helper: 5, bot: 6 })
      const dice = vi.spyOn(Math, 'random').mockReturnValue(0.3)
      await stand(o, id).finally(() => dice.mockRestore())
      const hits = await testPrisma.battleTurn.findMany({ where: { battleId: id, targetHelperId: o.helper.id, action: 'ATTACK' } })
      expect(hits.length).toBeGreaterThan(0)
      taken.push(hits.reduce((sum, t) => sum + t.finalDamage, 0))
      if (pieces.length) {
        const worn = await Promise.all(pieces.map(p => row(p.id)))
        expect(Math.min(...worn.map(p => p.durabilityCurrent))).toBeLessThan(50)
      }
    }
    expect(taken[0]).toBeGreaterThan(0)
    expect(taken[1]).toBeLessThan(taken[0])
  })

  it('хозяин не заберёт вещь с помощника посреди боя', async () => {
    const o = await owner()
    const weapon = await gun(o)
    await wear(o, weapon.id)
    const id = await fight(o, { owner: 4, helper: 3, bot: 5 })
    await expect(BattleService.submitAction(o.user.id, id, { action: 'change_weapon', itemInstanceId: weapon.id, weaponHand: 'LEFT_HAND' })).rejects.toMatchObject({ statusCode: 400 })
    expect((await row(weapon.id)).helperId).toBe(o.helper.id)
  })
})
