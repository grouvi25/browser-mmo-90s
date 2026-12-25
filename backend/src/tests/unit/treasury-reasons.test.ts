import { describe, expect, it } from 'vitest'
import { treasuryReasonTitle } from '../../modules/clans/treasury-reasons'

describe('причины движений общака', () => {
  it('код переводит, текст игрока оставляет, незнакомый код не показывает', () => {
    expect(treasuryReasonTitle('DEPOSIT')).toBe('Взнос')
    expect(treasuryReasonTitle('Реанимация: Mayday')).toBe('Реанимация: Mayday')
    expect(treasuryReasonTitle('на ремонт')).toBe('на ремонт')
    expect(treasuryReasonTitle('SOME_NEW_CODE')).toBe('Другое')
  })
})
