/**
 * Ювелир и драгметаллы (30.11, идея Metallica №142, просьба Mayday №190).
 * Вся цепочка на настоящем сиде: лицензия пускает на прииск и списывается по
 * сменам, без неё — понятный отказ, помощник по лицензии не работает, ювелир
 * делает кольца с нужными очками, обручальные кольца дают бонус только паре.
 */
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import { cleanDatabase, testPrisma, uid } from './helpers'
import { disconnectRedis, getRedis } from '../../shared/db/redis'
import { WorkService } from '../../modules/work/work.service'
import { runWorkShiftFinalize } from '../../workers/work-shift-finalize.worker'
import { CityService } from '../../modules/city/city.service'
import { HelpersService } from '../../modules/premium/helpers.service'
import { PremiumService } from '../../modules/premium/premium.service'
import { engraveRing, spouseOf, WEDDING_EXP_BONUS, WEDDING_RING_CODE } from '../../modules/items/wedding'
import { seedEconomyTable } from '../../../prisma/seed-economy-table'
import { JEWELRY_ITEMS, JEWELRY_TOOLS, SMALL_LICENSE_CODE, SMALL_LICENSE_USES, LICENSE_USES, WEDDING_EXP_BONUS as SEED_BONUS, WEDDING_RING_CODE as SEED_RING, seedJewelry } from '../../../prisma/jewelry-table'
import { retireGearRecipes } from '../../../prisma/craft-lineup'
import { GovernmentShopService } from '../../modules/government-shop/government-shop.service'

async function player(professions: string[]) {
  const login = uid('jw')
  const user = await testPrisma.user.create({ data: { login, email: `${login}@test.local`, passwordHash: 'x' } })
  const character = await testPrisma.character.create({ data: { userId: user.id, nickname: login.slice(0, 20), archetype: 'WORKER', hpCurrent: 80, hpMax: 80, money: 50_000, battleLevel: 10 } })
  for (const professionCode of professions) await testPrisma.characterProfession.create({ data: { characterId: character.id, professionCode } })
  return character
}
const tool = async (ownerId: string, code: string, usesLeft: number) => {
  const template = await testPrisma.itemTemplate.findUniqueOrThrow({ where: { code } })
  return testPrisma.itemInstance.create({ data: { templateId: template.id, ownerId, quality: 'COMMON', durabilityCurrent: 1, durabilityMax: 1, weight: 0.2, sourceType: 'GOVERNMENT', usesLeft } })
}
const give = async (characterId: string, code: string, amount: number) => {
  const template = await testPrisma.resourceTemplate.findUniqueOrThrow({ where: { code } })
  await testPrisma.resourceStack.upsert({ where: { characterId_resourceTemplateId: { characterId, resourceTemplateId: template.id } }, update: { amount }, create: { characterId, resourceTemplateId: template.id, amount } })
}
const amountOf = async (characterId: string, code: string) => {
  const template = await testPrisma.resourceTemplate.findUniqueOrThrow({ where: { code } })
  return (await testPrisma.resourceStack.findUnique({ where: { characterId_resourceTemplateId: { characterId, resourceTemplateId: template.id } } }))?.amount ?? 0
}
const finish = async (shiftId: string) => {
  await testPrisma.workShift.update({ where: { id: shiftId }, data: { startedAt: new Date(Date.now() - 30 * 3_600_000), endsAt: new Date(Date.now() - 29 * 3_600_000) } })
  await runWorkShiftFinalize()
}
const object = (code: string) => testPrisma.productionObject.findUniqueOrThrow({ where: { code } })

describe('Ювелир и драгметаллы', () => {
  beforeAll(async () => { await testPrisma.$connect(); await getRedis().ping() })
  beforeEach(async () => {
    await cleanDatabase(); await getRedis().flushdb()
    await seedEconomyTable(testPrisma)
    await seedJewelry(testPrisma)
    await retireGearRecipes(testPrisma)
  })
  afterAll(async () => { await testPrisma.$disconnect(); await disconnectRedis() })

  it('серверу и сиду нужны одни и те же числа обручальных колец', () => {
    expect(SEED_RING).toBe(WEDDING_RING_CODE)
    expect(SEED_BONUS).toBe(WEDDING_EXP_BONUS)
  })

  it('без лицензии на прииск не пускает, с ней — руда, а лицензия тратится по сменам', async () => {
    const miner = await player(['metallurgist'])
    const gold = await object('obj_jwl_gold')
    await expect(WorkService.start(miner.id, gold.id)).rejects.toThrow('Лицензия на драгметаллы')

    const license = await tool(miner.id, 'tool_tb_u10', 10)
    const { shift } = await WorkService.start(miner.id, gold.id)
    expect(shift.toolInstanceId).toBe(license.id)
    await finish(shift.id)
    await WorkService.claim(miner.id, shift.id, uid('key'))
    expect(await amountOf(miner.id, 'tb_gold_ore')).toBe(1)
    expect((await testPrisma.itemInstance.findUniqueOrThrow({ where: { id: license.id } })).usesLeft).toBe(9)
  })

  it('малая лицензия на бумаге пускает на прииск, смена у неё почти той же цены', async () => {
    const miner = await player(['metallurgist'])
    const small = await tool(miner.id, SMALL_LICENSE_CODE, SMALL_LICENSE_USES)
    const silver = await object('obj_jwl_silver')
    const list = await WorkService.listObjects(miner.id)
    expect(list.items.find(item => item.id === silver.id)).toMatchObject({ toolAvailable: true })
    const { shift } = await WorkService.start(miner.id, silver.id)
    expect(shift.toolInstanceId).toBe(small.id)
    await finish(shift.id)
    await WorkService.claim(miner.id, shift.id, uid('key'))
    expect(await amountOf(miner.id, 'tb_silver_ore')).toBe(1)
    expect((await testPrisma.itemInstance.findUniqueOrThrow({ where: { id: small.id } })).usesLeft).toBe(SMALL_LICENSE_USES - 1)
    const perShift = (code: string, uses: number) => JEWELRY_TOOLS.find(row => row[0] === code)![2] / uses
    const ratio = perShift(SMALL_LICENSE_CODE, SMALL_LICENSE_USES) / perShift('tool_tb_u10', LICENSE_USES)
    expect(ratio).toBeGreaterThan(0.8)
    expect(ratio).toBeLessThan(1.2)
    const recipe = await testPrisma.productionRecipe.findUniqueOrThrow({ where: { code: 'rcp_tb_u10m' }, include: { inputs: true } })
    expect(recipe).toMatchObject({ outputItemTemplateCode: SMALL_LICENSE_CODE, requiredProfessionCode: 'rune_scribe' })
    expect(recipe.inputs.map(input => [input.resourceCode, input.amount])).toEqual([['tb_rune_base', 1]])
  })

  it('на общем оборудовании лицензия не тратится; в госмагазине подписана только металлургу', async () => {
    const worker = await player(['metallurgist'])
    const license = await tool(worker.id, 'tool_tb_u10', 10)
    // Свалка со старым общим оборудованием 1 уровня: раньше смена брала любой инструмент, лицензию тоже.
    const generic = await testPrisma.productionObject.create({ data: {
      code: uid('obj'), name: 'Свалка', type: 'SCRAPYARD', locationId: 'industrial', requiredProfessionCode: 'metallurgist',
      shiftDurationMinutes: 30, baseSalary: 100, baseProductionExp: 10, workerSlots: 5,
    } })
    await testPrisma.productionEquipment.create({ data: { productionObjectId: generic.id, code: uid('eq'), name: 'Пресс', tier: 1, requiredToolTier: 1 } })
    // Экран не обещает того, чего не даст сервер: «Выйти» с одной лицензией недоступно.
    expect((await WorkService.listObjects(worker.id)).items.find(item => item.id === generic.id)).toMatchObject({ toolAvailable: false })
    await expect(WorkService.start(worker.id, generic.id)).rejects.toMatchObject({ code: 'WORK_011' })
    expect((await testPrisma.itemInstance.findUniqueOrThrow({ where: { id: license.id } })).status).toBe('NORMAL')
    const items = await GovernmentShopService.listItems()
    for (const code of ['tool_tb_u10', SMALL_LICENSE_CODE]) {
      const row = items.find((item: { template: { code: string } }) => item.template.code === code) as { fits?: { code: string }[] } | undefined
      expect(row?.fits?.map(fit => fit.code)).toEqual(['metallurgist'])
    }
  })

  it('лицензию и ювелирный набор продаёт государство: цепочка не встаёт без Юриста', async () => {
    for (const code of ['tool_tb_u09', 'tool_tb_u10', SMALL_LICENSE_CODE]) {
      const template = await testPrisma.itemTemplate.findUniqueOrThrow({ where: { code } })
      expect(await testPrisma.governmentShopItem.count({ where: { templateId: template.id } })).toBe(1)
    }
  })

  it('помощник по лицензии не работает: документ личный', async () => {
    const miner = await player(['metallurgist'])
    await PremiumService.grant({ characterId: miner.id, productCode: 'prem_sub_30' })
    const helper = await HelpersService.hire(miner.id, 'Витёк', 'metallurgist')
    await expect(HelpersService.startShift(miner.id, helper.id, (await object('obj_jwl_silver')).id)).rejects.toThrow('только сам игрок')
  })

  it('Столяру вернули снаряжение: шлем, брюки, ботинки; у Портного осталось три (Дима 09.12)', async () => {
    const gear = await testPrisma.productionRecipe.findMany({
      where: { isActive: true, outputItemTemplateCode: { not: null }, requiredProfessionCode: { in: ['carpenter', 'tailor'] } },
      select: { code: true, requiredProfessionCode: true, productionObjectCode: true },
    })
    const of = (prof: string) => gear.filter(row => row.requiredProfessionCode === prof).map(row => row.code).sort()
    expect(of('carpenter')).toEqual(['rcp_tb_c05', 'rcp_tb_c08', 'rcp_tb_c10'])
    expect(of('tailor')).toEqual(['rcp_tb_c06', 'rcp_tb_c11', 'rcp_tb_c12'])
    expect(gear.filter(row => row.requiredProfessionCode === 'carpenter').every(row => row.productionObjectCode === 'obj_textile')).toBe(true)
    // Повторный сид ничего не ломает.
    await retireGearRecipes(testPrisma)
    expect((await testPrisma.productionRecipe.findUniqueOrThrow({ where: { code: 'rcp_tb_c08' } })).requiredProfessionCode).toBe('carpenter')
  })

  it('ювелир делает кольцо из своего сырья, очки по таблице', async () => {
    const jeweler = await player(['jeweler'])
    await tool(jeweler.id, 'tool_tb_u09', 100)
    await give(jeweler.id, 'tb_gold_blank', 2)
    await give(jeweler.id, 'tb_silver_blank', 1)
    const workshop = await object('obj_jwl_workshop')
    // Дима 07.12: из колец крафтятся только Золотое и Обручальное, бронза и серебро сняты.
    const bronze = await testPrisma.productionRecipe.findUniqueOrThrow({ where: { code: 'rcp_tb_jwl_r1' } })
    expect(bronze.isActive).toBe(false)
    await expect(WorkService.start(jeweler.id, workshop.id, bronze.id)).rejects.toMatchObject({ statusCode: 422 })
    const recipe = await testPrisma.productionRecipe.findUniqueOrThrow({ where: { code: 'rcp_tb_jwl_r3' } })
    const { shift } = await WorkService.start(jeweler.id, workshop.id, recipe.id)
    await finish(shift.id)
    const claimed = await WorkService.claim(jeweler.id, shift.id, uid('key'))
    expect(claimed).toMatchObject({ crafted: { kind: 'item', name: 'Золотое кольцо' } })
    const ring = await testPrisma.itemInstance.findFirstOrThrow({ where: { ownerId: jeweler.id, template: { code: 'tb_jwl_r3' } }, include: { template: true } })
    expect(ring.freePoints).toBe(60)
    expect(ring.template).toMatchObject({ type: 'ACCESSORY', armorSlot: 'RING', allocationMode: 'PLAYER', upgradeAllowed: true, privateShopAllowed: true, craftProfessionCode: 'jeweler' })
    const gold = await testPrisma.itemTemplate.findUniqueOrThrow({ where: { code: 'tb_jwl_r3' } })
    expect(gold).toMatchObject({ statBudget: 60, levelReq: 8 })
  })

  it('обручальные кольца: бонус и «Жена/Муж» только когда оба носят кольца с именами друг друга', async () => {
    const he = await player([]), she = await player([])
    const template = await testPrisma.itemTemplate.findUniqueOrThrow({ where: { code: WEDDING_RING_CODE } })
    const ring = (ownerId: string) => testPrisma.itemInstance.create({ data: { templateId: template.id, ownerId, quality: 'COMMON', durabilityCurrent: 100, durabilityMax: 100, weight: 0.1, sourceType: 'CRAFTED', isEquipped: true, armorSlot: 'RING' } })
    const hisRing = await ring(he.id), herRing = await ring(she.id)

    await engraveRing(he.id, hisRing.id, she.nickname.toUpperCase())
    expect(await spouseOf(he.id)).toBeNull() // одностороннее — ещё не пара
    await expect(engraveRing(he.id, hisRing.id, she.nickname)).rejects.toMatchObject({ statusCode: 409 })
    await expect(engraveRing(she.id, herRing.id, she.nickname)).rejects.toMatchObject({ statusCode: 422 })

    await engraveRing(she.id, herRing.id, he.nickname)
    expect(await spouseOf(he.id)).toMatchObject({ id: she.id })
    expect(await spouseOf(she.id)).toMatchObject({ id: he.id })
    expect(await CityService.expBonus(he.id)).toBeCloseTo(WEDDING_EXP_BONUS, 6)

    await testPrisma.itemInstance.update({ where: { id: herRing.id }, data: { isEquipped: false, armorSlot: null } })
    expect(await spouseOf(he.id)).toBeNull()
    expect(await CityService.expBonus(he.id)).toBe(0)
  })

  it('цены растут с металлом, очко дороже госовского и дешевле донатного', () => {
    const perPoint = (code: string) => { const item = JEWELRY_ITEMS.find(row => row.code === code)!; return item.units * 3 / item.points }
    expect(perPoint('tb_jwl_r1')).toBeGreaterThan(500 / 20) // госкольцо 500 ₽ за 20 очков
    expect(perPoint('tb_jwl_r1')).toBeLessThan(perPoint('tb_jwl_r2'))
    expect(perPoint('tb_jwl_r2')).toBeLessThan(perPoint('tb_jwl_r3'))
  })
})
