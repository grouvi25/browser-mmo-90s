/**
 * Ювелир, драгметаллы и украшения (30.11.2026): идея Metallica (обращение №142)
 * и просьба Mayday (№190, «нет рецептов колец»). Решение и цифры — отчёт
 * reports/Kooperativ-Jeweler-Balance-2026-11-30.md.
 *
 * Отдельно от книги Димы (economy-table.ts): её числа сверены тестами, а здесь
 * своя таблица того же вида. Цена изделия — по правилу книги:
 * 0,82 × (входы + минуты труда) в единицах книги, рубли = единицы × 3.
 *
 * Цепочка без тупиков:
 *   Юрист (или госмагазин) → Лицензия на драгметаллы из бланка (50 смен)
 *                             или Малая лицензия из офисной бумаги (10 смен)
 *   Металлург с лицензией → серебряная / золотая руда → заготовки в Плавильне
 *   Инструментальщик (или госмагазин) → Ювелирный набор
 *   Ювелир (Училище) → кольца и медальоны в Ювелирной мастерской
 */
import type { PrismaClient } from '@prisma/client'
import { TABLE_RESOURCES, tablePrice } from './economy-table'

/** Доля книги: цена изделия к его затратам (заготовки книги стоят 0,82 затрат). */
const BOOK_PRICE_SHARE = 0.82
const bookUnits = new Map(TABLE_RESOURCES.map(([code, , , units]) => [code, units]))

/** Лицензия на драгметаллы: смен добычи в одном документе. Metallica №206 (30.11):
 *  лицензия из бланка, а не из офисной бумаги; бланк в 7 раз дороже, поэтому и смен
 *  в 5 раз больше — цена одной смены добычи почти та же (+7%). */
export const LICENSE_USES = 50
/** Малая лицензия (Metallica №206, вечер 30.11): бланк — это ~100 часов цепочки
 *  разом. Малая из офисной бумаги на 10 смен — быстрый вход, цена смены та же. */
export const SMALL_LICENSE_CODE = 'tool_tb_u10m'
export const SMALL_LICENSE_USES = 10
/** Помощники не выходят на смены с этим уровнем инструмента (как на премиальные рецепты). */
export const PERSONAL_TOOL_TIER = 5
/** Обручальное кольцо: шаблон и бонус к опыту за бой, когда двое носят кольца с именами друг друга. */
export const WEDDING_RING_CODE = 'tb_jwl_r4'
export const WEDDING_EXP_BONUS = 0.05

type Inputs = readonly (readonly [string, number])[]
const units = new Map(bookUnits)
const priced = (inputs: Inputs, minutes: number) =>
  Math.round(BOOK_PRICE_SHARE * (inputs.reduce((sum, [code, amount]) => sum + amount * (units.get(code) ?? 0), 0) + minutes) * 100) / 100

export const JEWELRY_PROFESSION = 'jeweler'

// ── Инструменты: [код, имя, цена в единицах, применений] ──
const LICENSE_RECIPE: Inputs = [['tb_blank', 1]]
const LICENSE_MINUTES = 400
const SMALL_LICENSE_RECIPE: Inputs = [['tb_rune_base', 1]]
const KIT_RECIPE: Inputs = [['tb_scrap', 2], ['tb_wood', 1]]
const KIT_MINUTES = 200
export const JEWELRY_TOOLS: readonly [string, string, number, number][] = [
  ['tool_tb_u09', 'Ювелирный набор', priced(KIT_RECIPE, KIT_MINUTES), 100],
  ['tool_tb_u10', 'Лицензия на драгметаллы', priced(LICENSE_RECIPE, LICENSE_MINUTES), LICENSE_USES],
  [SMALL_LICENSE_CODE, 'Малая лицензия на драгметаллы', priced(SMALL_LICENSE_RECIPE, LICENSE_MINUTES), SMALL_LICENSE_USES],
]
units.set('tool_tb_u10', JEWELRY_TOOLS[1][2])
/** Доля лицензии в каждой смене добычи. */
const licensePerShift = JEWELRY_TOOLS[1][2] / LICENSE_USES

// ── Сырьё и заготовки: [код, имя, тир, цена в единицах] ──
// №214 (Monnarhh 01.12): «слитки» переименованы в «заготовки», как у бронзы и меди.
const SILVER_SHIFT = 60
const GOLD_SHIFT = 100
const ore = (minutes: number) => Math.round(BOOK_PRICE_SHARE * (minutes + licensePerShift) * 100) / 100
units.set('tb_silver_ore', ore(SILVER_SHIFT))
units.set('tb_gold_ore', ore(GOLD_SHIFT))
const SILVER_BLANK: Inputs = [['tb_silver_ore', 2], ['tb_coal', 1]]
const GOLD_BLANK: Inputs = [['tb_gold_ore', 2], ['tb_coal', 1]]
units.set('tb_silver_blank', priced(SILVER_BLANK, 200))
units.set('tb_gold_blank', priced(GOLD_BLANK, 250))
export const JEWELRY_RESOURCES: readonly [string, string, number, number][] = [
  ['tb_silver_ore', 'Серебряная руда', 1, units.get('tb_silver_ore')!],
  ['tb_gold_ore', 'Золотая руда', 1, units.get('tb_gold_ore')!],
  ['tb_silver_blank', 'Серебряная заготовка', 2, units.get('tb_silver_blank')!],
  ['tb_gold_blank', 'Золотая заготовка', 2, units.get('tb_gold_blank')!],
]

// ── Объекты ──
export const JEWELRY_OBJECTS = [
  { code: 'obj_jwl_silver', name: 'Промзона: серебряная штольня', type: 'SCRAPYARD' as const, profession: 'metallurgist', district: 'industrial', gather: true, shiftMinutes: SILVER_SHIFT, resource: 'tb_silver_ore' },
  { code: 'obj_jwl_gold', name: 'Промзона: золотой прииск', type: 'SCRAPYARD' as const, profession: 'metallurgist', district: 'industrial', gather: true, shiftMinutes: GOLD_SHIFT, resource: 'tb_gold_ore' },
  { code: 'obj_jwl_workshop', name: 'Ювелирная мастерская', type: 'WORKSHOP' as const, profession: JEWELRY_PROFESSION, district: 'garages', gather: false, shiftMinutes: 60, resource: null },
]

// ── Изделия ──
export type JewelryItem = { code: string; name: string; slot: 'RING' | 'ACCESSORY'; points: number; level: number; description: string; inputs: Inputs; minutes: number; units: number }
const piece = (code: string, name: string, slot: 'RING' | 'ACCESSORY', points: number, level: number, description: string, inputs: Inputs, minutes: number): JewelryItem =>
  ({ code, name, slot, points, level, description, inputs, minutes, units: priced(inputs, minutes) })
const BRONZE: Inputs = [['tb_bronze_blank', 2], ['tb_copper_blank', 1]]
const SILVER: Inputs = [['tb_silver_blank', 2], ['tb_bronze_blank', 1]]
const GOLD: Inputs = [['tb_gold_blank', 2], ['tb_silver_blank', 1]]
export const JEWELRY_ITEMS: readonly JewelryItem[] = [
  piece('tb_jwl_r1', 'Бронзовое кольцо', 'RING', 40, 1, 'Кольцо из бронзы. Работа ювелира.', BRONZE, 300),
  piece('tb_jwl_r2', 'Серебряное кольцо', 'RING', 50, 5, 'Серебро с приисков по лицензии.', SILVER, 500),
  piece('tb_jwl_r3', 'Золотое кольцо', 'RING', 60, 8, 'Золото — для тех, кто поднялся.', GOLD, 700),
  piece(WEDDING_RING_CODE, 'Обручальное кольцо', 'RING', 50, 3, 'Выгравируйте имя второй половины. Когда вы носите кольца с именами друг друга, оба получаете +5% опыта за бой.', [['tb_gold_blank', 1], ['tb_silver_blank', 1]], 500),
  piece('tb_jwl_a1', 'Бронзовый медальон', 'ACCESSORY', 40, 1, 'Медальон на цепочке, бронза.', BRONZE, 300),
  piece('tb_jwl_a2', 'Серебряный медальон', 'ACCESSORY', 50, 5, 'Серебряный медальон.', SILVER, 500),
  piece('tb_jwl_a3', 'Золотой медальон', 'ACCESSORY', 60, 8, 'Золотой медальон.', GOLD, 700),
]

// ── Рецепты ──
export type JewelryRecipe = { code: string; name: string; object: string; resource: string | null; item: string | null; minutes: number; profession: string; tool: string | null; inputs: Inputs; personalTool?: boolean }
export const JEWELRY_RECIPES: readonly JewelryRecipe[] = [
  // Добыча только с лицензией: смена списывает одно её применение.
  { code: 'rcp_tb_silver_ore', name: 'Серебряная руда', object: 'obj_jwl_silver', resource: 'tb_silver_ore', item: null, minutes: SILVER_SHIFT, profession: 'metallurgist', tool: 'tool_tb_u10', inputs: [], personalTool: true },
  { code: 'rcp_tb_gold_ore', name: 'Золотая руда', object: 'obj_jwl_gold', resource: 'tb_gold_ore', item: null, minutes: GOLD_SHIFT, profession: 'metallurgist', tool: 'tool_tb_u10', inputs: [], personalTool: true },
  { code: 'rcp_tb_silver_blank', name: 'Серебряная заготовка', object: 'obj_tb_smelter_iron', resource: 'tb_silver_blank', item: null, minutes: 200, profession: 'metallurgist', tool: 'tool_tb_u01', inputs: SILVER_BLANK },
  { code: 'rcp_tb_gold_blank', name: 'Золотая заготовка', object: 'obj_tb_smelter_iron', resource: 'tb_gold_blank', item: null, minutes: 250, profession: 'metallurgist', tool: 'tool_tb_u01', inputs: GOLD_BLANK },
  { code: 'rcp_tb_u09', name: 'Ювелирный набор', object: 'obj_tb_tools_1', resource: null, item: 'tool_tb_u09', minutes: KIT_MINUTES, profession: 'toolmaker', tool: null, inputs: KIT_RECIPE },
  { code: 'rcp_tb_u10', name: 'Лицензия на драгметаллы', object: 'obj_tb_rune_base', resource: null, item: 'tool_tb_u10', minutes: LICENSE_MINUTES, profession: 'rune_scribe', tool: 'tool_tb_u08', inputs: LICENSE_RECIPE },
  { code: 'rcp_tb_u10m', name: 'Малая лицензия на драгметаллы', object: 'obj_tb_rune_base', resource: null, item: SMALL_LICENSE_CODE, minutes: LICENSE_MINUTES, profession: 'rune_scribe', tool: 'tool_tb_u08', inputs: SMALL_LICENSE_RECIPE },
  ...JEWELRY_ITEMS.map(item => ({ code: `rcp_${item.code}`, name: item.name, object: 'obj_jwl_workshop', resource: null, item: item.code, minutes: item.minutes, profession: JEWELRY_PROFESSION, tool: 'tool_tb_u09', inputs: item.inputs })),
]

export async function seedJewelry(prisma: PrismaClient) {
  for (const [code, name, tier, value] of JEWELRY_RESOURCES) {
    const data = { name, tier, basePrice: tablePrice(value), category: tier === 1 ? 'PRIMARY' as const : 'COMPONENT' as const, isActive: true }
    await prisma.resourceTemplate.upsert({ where: { code }, update: data, create: { code, weight: 0.3, ...data } })
  }
  // Набор и лицензию продаёт и государство: цепочка не встаёт без Инструментальщика или Юриста.
  for (const [code, name, value, uses] of JEWELRY_TOOLS) {
    const description = code === 'tool_tb_u09' ? 'Инструмент ювелира для колец и медальонов.'
      : `Допуск на серебряную штольню и золотой прииск: ${uses} смен добычи. Документ личный: помощники по нему не работают.`
    // Описание инструментов наше: число смен в лицензии меняется вместе с ним (№206).
    const saved = await prisma.itemTemplate.upsert({
      where: { code },
      update: { usesMax: uses, priceBase: tablePrice(value), description },
      create: { code, name, type: 'TOOL', toolTier: 1, usesMax: uses, weight: 0.2, durabilityMax: 1, priceBase: tablePrice(value), sourceType: 'GOVERNMENT', isEquippable: false, description },
    })
    await prisma.governmentShopItem.upsert({ where: { templateId: saved.id }, update: {}, create: { templateId: saved.id } })
  }
  for (const item of JEWELRY_ITEMS) {
    const fields = {
      type: 'ACCESSORY' as const, armorSlot: item.slot, isEquippable: true, levelReq: item.level, durabilityMax: 100, itemTier: 3, weight: 0.1,
      sourceType: 'CRAFTED' as const, privateShopAllowed: true, upgradeAllowed: true, allocationMode: 'PLAYER' as const, statBudget: item.points,
      craftProfessionCode: JEWELRY_PROFESSION, repairResourceCode: 'tb_copper_blank',
    }
    // Шаблон только создаётся: правки Димы в админке выкат не стирает.
    await prisma.itemTemplate.upsert({
      where: { code: item.code },
      update: { priceBase: tablePrice(item.units) },
      create: { code: item.code, name: item.name, description: item.description, priceBase: tablePrice(item.units), ...fields },
    })
  }
  for (const object of JEWELRY_OBJECTS) {
    const data = {
      name: object.name, type: object.type, requiredProfessionCode: object.profession, shiftDurationMinutes: object.shiftMinutes,
      producesResourceCode: object.resource, outputAmountMin: object.gather ? 1 : 0, outputAmountMax: object.gather ? 1 : 0,
      baseProductionExp: object.gather ? 10 : 20, locationId: object.district, storageCapacity: 1000,
    }
    await prisma.productionObject.upsert({
      where: { code: object.code },
      update: data,
      create: { code: object.code, baseSalary: 0, isForSale: !object.gather, purchasePrice: object.gather ? null : 15_000, ownerType: 'SYSTEM', ...data },
    })
  }
  for (const recipe of JEWELRY_RECIPES) {
    const data = {
      name: recipe.name, productionObjectCode: recipe.object, outputResourceCode: recipe.resource, outputItemTemplateCode: recipe.item,
      outputAmount: 1, cycleMinutes: 1, laborRequired: recipe.minutes, requiredProfessionCode: recipe.profession, requiredToolCode: recipe.tool,
      requiredToolTier: recipe.personalTool ? PERSONAL_TOOL_TIER : 1, isActive: true,
    }
    const saved = await prisma.productionRecipe.upsert({ where: { code: recipe.code }, update: data, create: { code: recipe.code, ...data } })
    await prisma.productionRecipeInput.deleteMany({ where: { recipeId: saved.id } })
    if (recipe.inputs.length) await prisma.productionRecipeInput.createMany({ data: recipe.inputs.map(([resourceCode, amount]) => ({ recipeId: saved.id, resourceCode, amount })) })
    await prisma.productionObject.updateMany({ where: { code: recipe.object, activeRecipeId: null }, data: { activeRecipeId: saved.id } })
  }
  console.log(`  Ювелирка: ресурсов ${JEWELRY_RESOURCES.length}, изделий ${JEWELRY_ITEMS.length}, рецептов ${JEWELRY_RECIPES.length}`)
}

export const _forTests = { units }
