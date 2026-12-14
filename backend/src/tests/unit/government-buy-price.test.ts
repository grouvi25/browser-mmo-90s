import { describe, expect, it } from 'vitest'
import { BalanceConfig } from '../../config/balance.config'
import { governmentBuyPrice } from '../../modules/government-shop/government-shop.service'

describe('Госскупка вещей (№275)', () => {
  const m = BalanceConfig.shop.sellBackMultiplier

  it('обычная вещь: доля базовой цены', () => {
    expect(governmentBuyPrice(3000)).toBe(Math.floor(3000 * m))
    expect(governmentBuyPrice(3000, { usesLeft: null, usesMax: null })).toBe(Math.floor(3000 * m))
  })

  it('лицензия или инструмент: по оставшимся применениям', () => {
    expect(governmentBuyPrice(3000, { usesLeft: 100, usesMax: 100 })).toBe(Math.floor(3000 * m))
    expect(governmentBuyPrice(3000, { usesLeft: 1, usesMax: 100 })).toBe(Math.floor(3000 * m / 100))
    expect(governmentBuyPrice(3000, { usesLeft: 0, usesMax: 100 })).toBe(0)
  })

  it('лишние применения не дороже целой', () => {
    expect(governmentBuyPrice(3000, { usesLeft: 150, usesMax: 100 })).toBe(Math.floor(3000 * m))
  })
})
