import { describe, expect, it } from 'vitest'
import { governmentAnalogPrice, type GovernmentOffer, type UpgradeBaseTemplate } from '../../modules/upgrades/upgrades.price-base'
import { calcUpgradeCost } from '../../modules/upgrades/upgrades.formulas'

const club = (levelReq: number, price: number): GovernmentOffer => ({ price, template: { type: 'WEAPON', weaponType: 'CLUB', armorSlot: null, levelReq } })
const knife = (levelReq: number, price: number): GovernmentOffer => ({ price, template: { type: 'WEAPON', weaponType: 'KNIFE', armorSlot: null, levelReq } })
const armor = (slot: string, levelReq: number, price: number): GovernmentOffer => ({ price, template: { type: 'ARMOR', weaponType: null, armorSlot: slot, levelReq } })

// Бита из ЦУМа (№225): продаётся за 2000 $, рублёвая цена условная.
const bat: UpgradeBaseTemplate = { id: 'bat', type: 'WEAPON', weaponType: 'CLUB', armorSlot: null, levelReq: 1, priceBase: 99_999 }

describe('upgrade price base for dollar items (№225)', () => {
  it('takes the government item of the same kind and closest level not above', () => {
    expect(governmentAnalogPrice(bat, [club(0, 350), club(1, 900), club(3, 2500), knife(1, 200)])).toBe(900)
  })

  it('falls back to the lowest level when every analog is above the item', () => {
    expect(governmentAnalogPrice({ ...bat, levelReq: 0 }, [club(2, 800), club(4, 1500)])).toBe(800)
  })

  it('picks the dearer one when two analogs share the level', () => {
    expect(governmentAnalogPrice(bat, [club(1, 400), club(1, 600)])).toBe(600)
  })

  it('matches armor by slot', () => {
    const pants: UpgradeBaseTemplate = { id: 'pants', type: 'ARMOR', weaponType: null, armorSlot: 'LEGS', levelReq: 1, priceBase: 99_999 }
    expect(governmentAnalogPrice(pants, [armor('CHEST', 0, 300), armor('LEGS', 0, 200)])).toBe(200)
  })

  it('returns null without an analog of the same kind', () => {
    expect(governmentAnalogPrice(bat, [knife(0, 200), armor('LEGS', 0, 200)])).toBeNull()
    expect(governmentAnalogPrice(bat, [club(0, 0)])).toBeNull()
  })

  it('makes the bat upgrade cost like an ordinary club, not 15 000 ₽', () => {
    expect(calcUpgradeCost(bat.priceBase, 1)).toBe(15_000)
    const base = governmentAnalogPrice(bat, [club(0, 400)])!
    expect(calcUpgradeCost(base, 1)).toBe(60)
  })
})
