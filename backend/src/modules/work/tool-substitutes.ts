/**
 * Инструменты-заменители: рецепт просит основной инструмент, но подходит и
 * любой из его заменителей. Metallica №206 (30.11): малая лицензия на бумаге
 * (10 смен) пускает на прииск так же, как большая на бланке (50 смен).
 */
import type { Prisma, PrismaClient } from '@prisma/client'

export const TOOL_SUBSTITUTES: Readonly<Record<string, readonly string[]>> = {
  tool_tb_u10: ['tool_tb_u10m'],
}

/** Основной инструмент и все, что его заменяют. */
export const toolFamily = (code: string): string[] => [code, ...(TOOL_SUBSTITUTES[code] ?? [])]

/** Основной инструмент, которому служит заменой этот код (или сам код). */
export const mainToolOf = (code: string): string =>
  Object.entries(TOOL_SUBSTITUTES).find(([, subs]) => subs.includes(code))?.[0] ?? code

/**
 * Инструменты пригорода (топор, кирка, рукавицы, Дима 09.12): ими добывают находки,
 * на сменах они не годятся, хотя уровень у них 1 (база требует уровень больше нуля).
 */
export const FIELD_TOOLS: readonly string[] = ['tool_outskirts_axe', 'tool_outskirts_pickaxe', 'tool_outskirts_gloves']
export const isFieldTool = (code: string): boolean => FIELD_TOOLS.includes(code)

/** Заменители и инструменты пригорода: особые, не общего назначения. */
export const substituteCodes = (): string[] => [...Object.values(TOOL_SUBSTITUTES).flat(), ...FIELD_TOOLS]

type Db = Pick<PrismaClient, 'productionRecipe'> | Pick<Prisma.TransactionClient, 'productionRecipe'>

/**
 * Особые инструменты: их просят рецепты (лицензия, ювелирный набор, молот и клещи…)
 * плюс их заменители. На общее оборудование старых работ они не берутся —
 * ни игроком, ни помощником, — иначе смена на свалке тратила бы дорогую лицензию.
 */
export async function specialToolCodes(db: Db): Promise<string[]> {
  const rows = await (db.productionRecipe as PrismaClient['productionRecipe']).findMany({
    where: { requiredToolCode: { not: null } }, select: { requiredToolCode: true }, distinct: ['requiredToolCode'],
  })
  return [...rows.map(row => row.requiredToolCode as string), ...substituteCodes()]
}
