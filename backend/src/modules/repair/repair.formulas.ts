export function needsRepairParts(itemTier: number, upgradeLevel: number): boolean {
  return itemTier >= 2 || upgradeLevel >= 1
}
/** Сколько ремкомплектов уходит на ремонт, дробно: полная поломка вещи 2-го уровня = 2 комплекта. */
function exactRepairParts(lostDurability: number, durabilityMax: number, itemTier: number, upgradeLevel: number): number {
  if (!needsRepairParts(itemTier, upgradeLevel) || lostDurability <= 0 || durabilityMax <= 0) return 0
  const lossRatio = Math.min(1, lostDurability / durabilityMax)
  const tierCoeff = itemTier >= 2 ? 2 : 1
  const upgradeCoeff = 1 + Math.max(0, upgradeLevel) * 0.5
  return lossRatio * tierCoeff * upgradeCoeff
}
export function calcRequiredRepairParts(lostDurability: number, durabilityMax: number, itemTier: number, upgradeLevel: number): number {
  return Math.ceil(exactRepairParts(lostDurability, durabilityMax, itemTier, upgradeLevel))
}
/**
 * Обращение №222: за 1 потерянную прочность брали целый ремкомплект (68 ₽ при ремонте за 26 ₽).
 * С fractionInRub целые комплекты берутся комплектами, а неполный оплачивается рублями
 * по его цене: царапина стоит копейки, полная поломка как раньше.
 */
export function splitRepairParts(
  lostDurability: number, durabilityMax: number, itemTier: number, upgradeLevel: number,
  kitPrice: number, fractionInRub: boolean,
): { kits: number; rub: number } {
  const exact = exactRepairParts(lostDurability, durabilityMax, itemTier, upgradeLevel)
  if (exact <= 0) return { kits: 0, rub: 0 }
  if (!fractionInRub) return { kits: Math.ceil(exact), rub: 0 }
  const kits = Math.floor(exact + 1e-9)
  const rest = exact - kits
  return { kits, rub: rest > 1e-9 ? Math.ceil(rest * Math.max(0, kitPrice)) : 0 }
}
export function repairPartsCode(repairResourceCode: string | null | undefined): string {
  return repairResourceCode ?? 'comp_repair_kit'
}
