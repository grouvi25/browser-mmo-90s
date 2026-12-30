/** Подарок на Новый год (Дима 30.12): комплект на 30 дней, продать нельзя, в срок пропадает сам. */
import { randomUUID } from 'crypto'
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import { giftSet, grantNewYearGift } from '../../modules/gifts/new-year'
import { GovernmentShopService } from '../../modules/government-shop/government-shop.service'
import { ItemStatsService } from '../../modules/items/item-stats.service'
import { runTemporaryItems } from '../../modules/items/temporary'
import { MarketService } from '../../modules/market/market.service'
import { PushService, type Push } from '../../modules/push/push.service'
import { UpgradesService } from '../../modules/upgrades/upgrades.service'
import { buildApp } from '../../app'
import { disconnectRedis } from '../../shared/db/redis'
import { storeSession } from '../../shared/security/jwt'
import { cleanDatabase, testPrisma, uid } from './helpers'

const DAY = 24 * 3600_000
let sent: Push[] = []
const later = () => new Date(Date.now() + 30 * DAY)

async function player() {
  const login = uid('ny')
  const user = await testPrisma.user.create({ data: { login, email: `${login}@test.local`, passwordHash: 'x' } })
  await testPrisma.pushDevice.create({ data: { userId: user.id, token: `tok-${randomUUID()}`, platform: 'android' } })
  return testPrisma.character.create({
    data: { userId: user.id, nickname: login, archetype: 'WORKER', battleLevel: 10, hpCurrent: 80, hpMax: 80, money: 100_000, dollars: 5000, traderLevel: 1, stats: { create: {} } },
  })
}

async function shop(skip?: string) {
  const add = async (name: string, data: { type: 'WEAPON' | 'ARMOR' | 'ACCESSORY'; armorSlot?: string; weaponType?: 'RIFLE' | 'CLUB' }) => {
    if (name === skip) return
    const template = await testPrisma.itemTemplate.create({ data: {
      code: uid('tpl'), name, type: data.type, armorSlot: (data.armorSlot ?? null) as never, weaponType: data.weaponType ?? null,
      priceBase: 999_999, allocationMode: 'PLAYER', statBudget: 100, levelReq: 5, sourceType: 'DONATE',
    } })
    await testPrisma.dollarShopItem.create({ data: { shop: 'TSUM', templateId: template.id, priceDollars: 2000 } })
  }
  for (const slot of ['HEAD', 'CHEST', 'LEGS', 'FEET', 'BELT', 'BACK', 'GLOVES']) await add(slot, { type: 'ARMOR', armorSlot: slot })
  for (const slot of ['ACCESSORY', 'RING']) await add(slot, { type: 'ACCESSORY', armorSlot: slot })
  await add('Бита', { type: 'WEAPON', weaponType: 'CLUB' })
  await add('Автомат', { type: 'WEAPON', weaponType: 'RIFLE' })
}

describe('Подарок на Новый год', () => {
  beforeAll(async () => testPrisma.$connect())
  beforeEach(async () => { await cleanDatabase(); sent = []; PushService.setSenderForTests(async (_token, push) => { sent.push(push); return 'sent' }) })
  afterEach(() => PushService.setSenderForTests(null))
  afterAll(async () => testPrisma.$disconnect())

  it('17 вещей на все места, строка в чат и пуш; повтор ничего не добавляет', async () => {
    await shop()
    const [character, set, until] = [await player(), await giftSet(), later()]
    expect(await grantNewYearGift(character.id, set, until)).toBe(true)
    expect(await grantNewYearGift(character.id, set, until)).toBe(false)
    const items = await testPrisma.itemInstance.findMany({ where: { ownerId: character.id }, include: { template: true } })
    expect(items).toHaveLength(17)
    expect(items.filter(item => item.template.armorSlot === 'RING')).toHaveLength(8)
    expect(items.filter(item => item.template.type === 'WEAPON').map(item => item.template.name)).toEqual(['Автомат'])
    expect(items.every(item => item.freePoints === 100 && item.namedLevel === 0 && item.expiresAt?.getTime() === until.getTime())).toBe(true)
    expect(sent).toHaveLength(1)
    expect(sent[0]).toMatchObject({ title: 'Подарок на Новый год', url: '/inventory' })
    expect(await testPrisma.gameNotice.count({ where: { characterId: character.id } })).toBe(1)
  })

  it('в ЦУМе не хватает вещи — комплект не собирается', async () => {
    await shop('BELT')
    await expect(giftSet()).rejects.toThrow('BELT')
  })

  it('подарок не продать ни государству, ни на рынке, и не улучшить за деньги', async () => {
    await shop()
    const character = await player()
    await grantNewYearGift(character.id, await giftSet(), later())
    const item = await testPrisma.itemInstance.findFirstOrThrow({ where: { ownerId: character.id, template: { armorSlot: 'LEGS' } } })
    await expect(GovernmentShopService.sell(character.id, item.id)).rejects.toMatchObject({ statusCode: 409 })
    await expect(MarketService.createItem(character.id, item.id, 1000, randomUUID())).rejects.toMatchObject({ statusCode: 409 })
    await expect(ItemStatsService.levelUp(character.id, item.id, randomUUID())).rejects.toMatchObject({ statusCode: 409 })
    await expect(UpgradesService.commit(character.id, item.id, 'ARMOR', randomUUID(), () => 0)).rejects.toMatchObject({ statusCode: 409 })
    expect(await testPrisma.character.findUniqueOrThrow({ where: { id: character.id } })).toMatchObject({ money: 100_000, dollars: 5000 })
    // Очки раскладывать можно: ради них комплект и дарят.
    expect(await ItemStatsService.configure(character.id, item.id, { ARMOR: 100 }, { stats: {}, mastery: {}, minusMastery: {}, charms: {}, minusCharms: {} })).toMatchObject({ freePoints: 0 })
  })

  it('подарок надевается с 1 уровня, такая же своя вещь только со своего', async () => {
    await shop()
    const character = await player()
    await testPrisma.character.update({ where: { id: character.id }, data: { battleLevel: 1 } })
    await grantNewYearGift(character.id, await giftSet(), later())
    const gift = await testPrisma.itemInstance.findFirstOrThrow({ where: { ownerId: character.id, template: { armorSlot: 'CHEST' } } })
    const own = await testPrisma.itemInstance.create({ data: {
      templateId: gift.templateId, ownerId: character.id, quality: 'COMMON', durabilityCurrent: 100, durabilityMax: 100, weight: 1, sourceType: 'DONATE',
    } })
    const app = await buildApp()
    try {
      await app.ready()
      const jti = randomUUID()
      await storeSession(jti, character.userId)
      const headers = { authorization: `Bearer ${app.jwt.sign({ sub: character.userId, jti })}` }
      const wear = (itemInstanceId: string) => app.inject({ method: 'POST', url: '/api/inventory/equip', headers, payload: { itemInstanceId } })
      expect((await wear(own.id)).statusCode).toBe(400)
      expect((await wear(gift.id)).statusCode).toBe(200)
      const list = (await app.inject({ method: 'GET', url: '/api/inventory', headers })).json() as Array<{ id: string; sellPrice: number | null; template: { levelReq: number } }>
      expect(list.find(item => item.id === gift.id)).toMatchObject({ sellPrice: null, template: { levelReq: 0 } })
      expect(list.find(item => item.id === own.id)).toMatchObject({ template: { levelReq: 5 } })
    } finally { await app.close(); await disconnectRedis() }
  })

  it('в срок пропадает сам, здоровье пересчитано, свои вещи целы; в бою ждёт конца боя', async () => {
    await shop()
    const character = await player()
    const set = await giftSet()
    const own = await testPrisma.itemInstance.create({ data: {
      templateId: set[0].id, ownerId: character.id, quality: 'COMMON', durabilityCurrent: 100, durabilityMax: 100, weight: 1, sourceType: 'DONATE',
    } })
    await grantNewYearGift(character.id, set, later())
    const worn = await testPrisma.itemInstance.findFirstOrThrow({ where: { ownerId: character.id, template: { armorSlot: 'CHEST' } } })
    await ItemStatsService.configure(character.id, worn.id, {}, { stats: { end: 50 }, mastery: {}, minusMastery: {}, charms: {}, minusCharms: {} })
    await testPrisma.itemInstance.update({ where: { id: worn.id }, data: { isEquipped: true, status: 'EQUIPPED', armorSlot: 'CHEST' } })
    await testPrisma.character.update({ where: { id: character.id }, data: { hpMax: 9999, hpCurrent: 9999, status: 'IN_BATTLE' } })

    expect(await runTemporaryItems()).toBe(0)
    const after = new Date(Date.now() + 31 * DAY)
    expect(await runTemporaryItems(after)).toBe(0)
    await testPrisma.character.update({ where: { id: character.id }, data: { status: 'ACTIVE' } })
    expect(await runTemporaryItems(after)).toBe(17)
    expect(await runTemporaryItems(after)).toBe(0)

    const left = await testPrisma.itemInstance.findMany({ where: { ownerId: character.id, status: { not: 'DELETED' } } })
    expect(left.map(item => item.id)).toEqual([own.id])
    const now = await testPrisma.character.findUniqueOrThrow({ where: { id: character.id } })
    expect(now.hpMax).toBeLessThan(9999)
    expect(now.hpCurrent).toBeLessThanOrEqual(now.hpMax)
  })
})
