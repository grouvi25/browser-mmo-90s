/**
 * Инструмент для пригорода (Дима 09.12): «кирка для камней, топор для дерева,
 * какие-то перчатки для металлолома». Продаётся в госмагазине, лежит на
 * складе, каждая добыча тратит одно использование. Цену и запас потом можно
 * поменять в админке: здесь они задаются только при первом заведении.
 */
import type { PrismaClient } from '@prisma/client'

export const OUTSKIRTS_TOOLS = [
  { code: 'tool_outskirts_axe', name: 'Топор', description: 'Пригород: рубить дерево. Хватает на 30 заготовок.', priceBase: 450, weight: 1.5 },
  { code: 'tool_outskirts_pickaxe', name: 'Кирка', description: 'Пригород: бить камень. Хватает на 30 заготовок.', priceBase: 500, weight: 2 },
  { code: 'tool_outskirts_gloves', name: 'Брезентовые рукавицы', description: 'Пригород: разбирать железо. Хватает на 30 заготовок.', priceBase: 250, weight: 0.3 },
]
const USES = 30

export async function seedOutskirtsTools(prisma: PrismaClient) {
  for (const tool of OUTSKIRTS_TOOLS) {
    const saved = await prisma.itemTemplate.upsert({
      where: { code: tool.code },
      // Название и описание держим своими; цену и запас меняет админка.
      // Уровень 1 (база требует больше нуля); на смены их не берут — FIELD_TOOLS в tool-substitutes.ts.
      update: { name: tool.name, description: tool.description, type: 'TOOL', toolTier: 1 },
      create: {
        code: tool.code, name: tool.name, description: tool.description, type: 'TOOL', sourceType: 'GOVERNMENT',
        isEquippable: false, isSellable: true, priceBase: tool.priceBase, weight: tool.weight, durabilityMax: 100, usesMax: USES, toolTier: 1,
      },
    })
    await prisma.governmentShopItem.upsert({ where: { templateId: saved.id }, update: {}, create: { templateId: saved.id } })
  }
  console.log('  Пригород: топор, кирка, рукавицы в госмагазине')
}
