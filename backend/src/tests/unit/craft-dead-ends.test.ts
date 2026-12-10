/**
 * №236: материал, который можно сделать, должен куда-то идти. Снимая рецепты вещей,
 * легко оставить производство сырья под них: игрок тратит смены впустую.
 */
import { describe, expect, it } from 'vitest'
import { PRODUCTION_RECIPES } from '../../../prisma/economy-data'
import { RETIRED_GEAR_RECIPES, RETIRED_MATERIAL_RECIPES } from '../../../prisma/craft-lineup'

type Recipe = { code: string; outputResourceCode: string | null; inputs: ReadonlyArray<{ resourceCode: string }> }

/** Идут не в рецепты: улучшение вещей и ремонт. */
const USED_ELSEWHERE = ['comp_armor_plate', 'comp_weapon_part', 'comp_repair_kit']

describe('материалы без применения', () => {
  it('нет живого рецепта компонента, который никто не тратит', () => {
    const retired = new Set([...RETIRED_GEAR_RECIPES, ...RETIRED_MATERIAL_RECIPES])
    const live = (PRODUCTION_RECIPES as unknown as Recipe[]).filter(r => !retired.has(r.code))
    const spent = new Set(live.flatMap(r => r.inputs.map(i => i.resourceCode)))
    const dead = live.map(r => r.outputResourceCode).filter((code): code is string => !!code && /^(comp|res_prem)_/.test(code))
      .filter(code => !spent.has(code) && !USED_ELSEWHERE.includes(code))
    expect(dead).toEqual([])
  })
})
