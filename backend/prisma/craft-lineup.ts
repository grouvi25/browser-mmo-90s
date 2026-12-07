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

// Идёт после всех таблиц рецептов: они при каждом сиде ставят is_active заново.
export async function retireGearRecipes(prisma: PrismaClient) {
  await prisma.productionRecipe.updateMany({ where: { code: { in: RETIRED_GEAR_RECIPES } }, data: { isActive: false } })
  // Цех, у которого выбран снятый рецепт, переключается на первый живой свой.
  const retired = await prisma.productionRecipe.findMany({ where: { code: { in: RETIRED_GEAR_RECIPES } }, select: { id: true, productionObjectCode: true } })
  for (const recipe of retired) {
    const live = await prisma.productionRecipe.findFirst({ where: { productionObjectCode: recipe.productionObjectCode, isActive: true }, orderBy: { code: 'asc' }, select: { id: true } })
    await prisma.productionObject.updateMany({ where: { activeRecipeId: recipe.id }, data: { activeRecipeId: live?.id ?? null } })
  }
  console.log(`  ✓ Craft gear lineup: ${RETIRED_GEAR_RECIPES.length} recipes retired`)
}
