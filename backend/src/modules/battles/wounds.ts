// =============================================================
// Раны по зонам (правка заказчика 22.10):
//
// «Изначально части на человечке зелёные. После 1 попадания, когда
// нанесётся урон, она жёлтая, второе попадание (или если с двух рук в
// одно место наносится урон) — оранжевый, а на 3-е попадание красное, и
// снимается оружие (или броня)».
//
// Счёт ведётся в живом состоянии боя: попадание — это удар, прошедший
// уворот и блок и снявший здоровье. На третьем попадании в руку из неё
// выбивается оружие (дальше эта рука бьёт кулаком), в любую другую
// зону — сбивается броня этой зоны (дальше она её не прикрывает).
// Сами вещи у игрока остаются: всё это только до конца боя.
// =============================================================
import type { BodyZone } from '@prisma/client'
import { canonZone, type AttackHand } from './zones'
import { isTwoHanded } from '../items/hands'

export const WOUND_STRIP_AT = 3

export type Wounds = Partial<Record<BodyZone, number>>
interface Wounded { wounds?: Wounds }

const HAND_ZONE: Record<AttackHand, BodyZone> = { LEFT_HAND: 'LEFT_ARM', RIGHT_HAND: 'RIGHT_ARM' }

/** Ноги — одна зона: раздельные из старых боёв считаем общей. */
const canon = canonZone

const ZONE_NAME: Record<BodyZone, string> = {
  HEAD: 'голове', CHEST: 'корпусе', LEFT_ARM: 'левой руке', RIGHT_ARM: 'правой руке',
  LEFT_LEG: 'левой ноге', RIGHT_LEG: 'правой ноге', LEGS: 'ногах',
}

export function woundsOf(part: Wounded, zone: BodyZone): number {
  return part.wounds?.[canon(zone)] ?? 0
}

export function isStripped(part: Wounded, zone: BodyZone): boolean {
  return woundsOf(part, zone) >= WOUND_STRIP_AT
}

export function isDisarmed(part: Wounded, hand: AttackHand): boolean {
  return isStripped(part, HAND_ZONE[hand])
}

/** Чем заняты руки (№205, Amadeus 30.11): двуручное занимает обе. */
export type ArmsHolding = Partial<Record<'LEFT_ARM' | 'RIGHT_ARM', boolean>>
const twoHandedHeld = (weapon: unknown) => isTwoHanded((weapon as { template?: { type?: string | null; weaponType?: string | null } } | null)?.template)
export function armsHolding(left: unknown, right: unknown): ArmsHolding {
  return { LEFT_ARM: !!left || twoHandedHeld(right), RIGHT_ARM: !!right || twoHandedHeld(left) }
}

/**
 * Попадание по зоне. Возвращает строку для журнала, когда этим ударом
 * с зоны снята вещь, иначе null. Рука без оружия (у бота правая, №205)
 * выводится из строя — писать «оружие выбито» про пустую руку нельзя.
 */
export function registerWound(part: Wounded, zone: BodyZone, damage: number, holding?: ArmsHolding): string | null {
  if (damage <= 0) return null
  const key = canon(zone)
  const before = part.wounds?.[key] ?? 0
  if (before >= WOUND_STRIP_AT) return null
  part.wounds = { ...part.wounds, [key]: before + 1 }
  if (before + 1 < WOUND_STRIP_AT) return null
  if (key === 'LEFT_ARM') return holding && holding.LEFT_ARM === false ? 'левая рука выведена из строя' : 'оружие выбито из левой руки'
  if (key === 'RIGHT_ARM') return holding && holding.RIGHT_ARM === false ? 'правая рука выведена из строя' : 'оружие выбито из правой руки'
  return `броня на ${ZONE_NAME[key]} сбита`
}

/** Броня зоны с учётом ран: сбитая броня больше не прикрывает. */
export function woundedArmor(part: Wounded, armorFor: (zone: BodyZone) => number): (zone: BodyZone) => number {
  return zone => isStripped(part, zone) ? 0 : armorFor(zone)
}

/** Оружие руки с учётом ран: выбитое — как пустая рука. Двуручное держат
 *  обеими руками: оно выпадает, когда выведена любая из них (№205). */
export function heldWeapon<T>(part: Wounded, hand: AttackHand, weapon: T | null): T | null {
  // Сломалось посреди боя — вещь уже в сумке (№131), дальше бьёт рука.
  if ((weapon as { status?: string } | null)?.status === 'BROKEN') return null
  if (weapon && twoHandedHeld(weapon)) return isDisarmed(part, 'LEFT_HAND') || isDisarmed(part, 'RIGHT_HAND') ? null : weapon
  return isDisarmed(part, hand) ? null : weapon
}

/** Снаряжение бота с учётом ран: оружие у бота одно, в левой (основной) руке. */
export function woundedBotEquip(part: Wounded, equip: Record<string, unknown>): Record<string, unknown> {
  if (!isDisarmed(part, 'LEFT_HAND')) return equip
  const rest = { ...equip }
  delete rest.weapon
  return rest
}
