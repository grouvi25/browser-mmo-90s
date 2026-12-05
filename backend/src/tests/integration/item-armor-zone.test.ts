/**
 * Дима 03.12: «на каждой шмотке можно было выбирать, куда натягивается броня,
 * даже на кольцах». Без выбора кольцо делит броню поровну на пять зон, с
 * выбором вся броня идёт в выбранную. В бою менять нельзя, вещи без брони
 * зону не выбирают.
 */
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import { ItemStatsService } from '../../modules/items/item-stats.service'
import { armorListFromEquipped } from '../../modules/battles/battles.service'
import { armorOfZone } from '../../modules/battles/zones'
import { cleanDatabase, testPrisma, uid } from './helpers'

async function owner() {
  const login = uid('zone')
  const user = await testPrisma.user.create({ data: { login, email: `${login}@test.local`, passwordHash: 'x' } })
  return testPrisma.character.create({ data: { userId: user.id, nickname: login, archetype: 'WORKER', hpCurrent: 80, hpMax: 80 } })
}

async function ring(ownerId: string, armor: number) {
  const t = await testPrisma.itemTemplate.create({ data: { code: uid('ring'), name: 'Кольцо', type: 'ACCESSORY', armorSlot: 'RING', armor, weight: 0.1, durabilityMax: 100, priceBase: 100 } })
  return testPrisma.itemInstance.create({ data: { templateId: t.id, ownerId, durabilityCurrent: 100, durabilityMax: 100, weight: 0.1, sourceType: 'DROP', isEquipped: true, armorSlot: 'RING' }, include: { template: true } })
}

describe('зона брони на вещи', () => {
  beforeAll(async () => testPrisma.$connect())
  beforeEach(async () => cleanDatabase())
  afterAll(async () => testPrisma.$disconnect())

  it('кольцо без выбора делит броню на пять зон, с выбором отдаёт всю в одну', async () => {
    const c = await owner()
    const r = await ring(c.id, 50)
    const spread = armorListFromEquipped([r])
    expect(armorOfZone(spread, 'HEAD')).toBe(10)
    expect(armorOfZone(spread, 'LEGS')).toBe(10)

    expect(await ItemStatsService.setArmorZone(c.id, r.id, 'HEAD')).toMatchObject({ armorZone: 'HEAD' })
    const chosen = armorListFromEquipped([await testPrisma.itemInstance.findUniqueOrThrow({ where: { id: r.id }, include: { template: true } })])
    expect(armorOfZone(chosen, 'HEAD')).toBe(50)
    expect(armorOfZone(chosen, 'CHEST')).toBe(0)

    await ItemStatsService.setArmorZone(c.id, r.id, null)
    expect((await testPrisma.itemInstance.findUniqueOrThrow({ where: { id: r.id } })).armorZone).toBeNull()
  })

  it('в бою не меняется, без брони зону не выбрать, чужую вещь не тронуть', async () => {
    const c = await owner()
    const bare = await ring(c.id, 0)
    await expect(ItemStatsService.setArmorZone(c.id, bare.id, 'HEAD')).rejects.toMatchObject({ statusCode: 409 })
    const r = await ring(c.id, 30)
    const stranger = await owner()
    await expect(ItemStatsService.setArmorZone(stranger.id, r.id, 'HEAD')).rejects.toMatchObject({ statusCode: 403 })
    await testPrisma.character.update({ where: { id: c.id }, data: { status: 'IN_BATTLE' } })
    await expect(ItemStatsService.setArmorZone(c.id, r.id, 'LEGS')).rejects.toMatchObject({ statusCode: 409 })
  })
})
