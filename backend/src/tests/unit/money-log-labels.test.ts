import { describe, expect, it } from 'vitest'
import { CurrencyLogReason } from '@prisma/client'
import { REASON } from '../../modules/economy/money-log'

// №133: в кошельке у каждой причины своя подпись, а не «Операция».
describe('Кошелёк: подписи причин', () => {
  it('у каждой причины журнала денег есть подпись', () => {
    const missing = Object.values(CurrencyLogReason).filter(code => !REASON[code])
    expect(missing).toEqual([])
  })
})
