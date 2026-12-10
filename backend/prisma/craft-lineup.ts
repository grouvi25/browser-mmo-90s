import type { PrismaClient } from '@prisma/client'

// Дима 07.12: крафтовой одежды и украшений по одной вещи на слот, и это самая сложная
// в производстве. Остальные рецепты снимаются, вещи у игроков остаются. Обручальное
// кольцо не вариант кольца, а отдельная механика (гравировка и бонус пары), его не трогаем.
// Вернуть рецепт: убрать код из списка и поставить is_active обратно.
export const RETIRED_GEAR_RECIPES = [
  // Грудь: остаётся Бронежилет мастера (rcp_tb_c12)
  'rcp_tb_c01', 'rcp_tb_c07', 'rcp_tb_c09', 'rcp_quilted_jacket', 'rcp_jacket', 'rcp_prem_coat', 'rcp_prem_vest',
  // Ноги: Армированные ботинки (rcp_tb_c10)
  'rcp_tb_c02', 'rcp_boots',
  // Руки: Механизированные перчатки (rcp_tb_c11)
  'rcp_tb_c03',
  // Голова: Защитный шлем (rcp_tb_c08)
  'rcp_tb_c04', 'rcp_cap',
  // Штаны: Плотные брюки (rcp_tb_c05)
  'rcp_jeans',
  // Кольцо: Золотое (rcp_tb_jwl_r3) и Обручальное (rcp_tb_jwl_r4)
  'rcp_tb_jwl_r1', 'rcp_tb_jwl_r2', 'rcp_craft_signet',
  // Шея: Золотой медальон (rcp_tb_jwl_a3)
  'rcp_tb_jwl_a1', 'rcp_tb_jwl_a2', 'rcp_craft_chain',
]

// №236: Кованая сталь и Плотная ткань шли только в снятые выше вещи, а делать их
// было можно: игрок тратил смену и сырьё впустую. Вернутся вещи — вернуть и эти два.
// Бронепластина остаётся: она идёт на улучшение магазинной брони в Кузнице.
export const RETIRED_MATERIAL_RECIPES = ['rcp_prem_steel', 'rcp_prem_cloth']
const RETIRED = [...RETIRED_GEAR_RECIPES, ...RETIRED_MATERIAL_RECIPES]

// Дима 09.12: «у столяра забрали шмот весь производство? надо вернуть в эту профу
// производство шмота, если что, забрать у тех, кто уже делает, чтобы равномерно было».
// После отбора 07.12 у Столяра не осталось ни одной вещи, у Портного было шесть слотов.
// Три из них переходят Столяру в Швейный цех: у Портного остаются грудь, спина и руки,
// у Столяра голова, штаны и ноги, у Ювелира кольцо, обручальное кольцо и медальон.
export const MOVED_TO_CARPENTER = ['rcp_tb_c08', 'rcp_tb_c05', 'rcp_tb_c10']
const CARPENTER_OBJECT = 'obj_textile'

async function moveToCarpenter(prisma: PrismaClient) {
  const moved = await prisma.productionRecipe.findMany({ where: { code: { in: MOVED_TO_CARPENTER } }, select: { id: true, productionObjectCode: true } })
  await prisma.productionRecipe.updateMany({
    where: { code: { in: MOVED_TO_CARPENTER } },
    data: { productionObjectCode: CARPENTER_OBJECT, requiredProfessionCode: 'carpenter' },
  })
  // Цех Портного, у которого выбран ушедший рецепт, переключается на свой живой.
  for (const recipe of moved) {
    if (recipe.productionObjectCode === CARPENTER_OBJECT) continue
    const live = await prisma.productionRecipe.findFirst({ where: { productionObjectCode: recipe.productionObjectCode, isActive: true }, orderBy: { code: 'asc' }, select: { id: true } })
    await prisma.productionObject.updateMany({ where: { code: recipe.productionObjectCode, activeRecipeId: recipe.id }, data: { activeRecipeId: live?.id ?? null } })
    await prisma.productionObject.updateMany({ where: { code: recipe.productionObjectCode, pendingRecipeId: recipe.id }, data: { pendingRecipeId: null } })
  }
}

// Идёт после всех таблиц рецептов: они при каждом сиде ставят is_active заново.
export async function retireGearRecipes(prisma: PrismaClient) {
  await prisma.productionRecipe.updateMany({ where: { code: { in: RETIRED } }, data: { isActive: false } })
  // Цех, у которого выбран снятый рецепт, переключается на первый живой свой.
  const retired = await prisma.productionRecipe.findMany({ where: { code: { in: RETIRED } }, select: { id: true, productionObjectCode: true } })
  for (const recipe of retired) {
    const live = await prisma.productionRecipe.findFirst({ where: { productionObjectCode: recipe.productionObjectCode, isActive: true }, orderBy: { code: 'asc' }, select: { id: true } })
    await prisma.productionObject.updateMany({ where: { activeRecipeId: recipe.id }, data: { activeRecipeId: live?.id ?? null } })
  }
  await moveToCarpenter(prisma)
  console.log(`  ✓ Craft gear lineup: ${RETIRED.length} recipes retired, ${MOVED_TO_CARPENTER.length} moved to carpenter`)
}
