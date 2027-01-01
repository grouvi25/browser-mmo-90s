// =============================================================
// Переодевание в бою — Этап 4, шаг F7.
//
// Живёт в выдвижном ящике рядом с карманом, а не на самой сцене: макет
// боевого экрана переодевания не рисует, и вставлять кнопку в его
// геометрию значило бы ломать пиксель-перфект ради механики, которой там
// нет. Ящик — наложение, к макету он не относится.
//
// Цена показана на кнопке, потому что она и есть решение: смена оружия
// стоит одно очко хода из двух (то есть один удар), смена брони — весь
// ход. Игрок должен видеть размен до того, как нажмёт.
// =============================================================
import { useState } from 'react'
import { Repeat, Shirt } from 'lucide-react'
import type { AttackHand, BodyZone } from '../../../shared/api/battles.api'
import type { ItemInstance } from '../../../shared/types/api.types'
import { ZONE_LABEL } from '../battle-view-model'

export interface SwapPlan {
  weapon?: { hand: AttackHand; itemInstanceId: string }
  armor?: { zone: BodyZone; itemInstanceId: string }
}

/** Вместо оружия — пустая рука (№217: снять стрелковое и бить рукой). */
export const SWAP_FISTS = 'FISTS'

/** На какую боевую зону ложится слот брони (как ZONE_ARMOR_SLOTS на сервере). */
const ARMOR_ZONE: Partial<Record<string, BodyZone>> = {
  HEAD: 'HEAD', CHEST: 'CHEST', BACK: 'CHEST', BELT: 'CHEST',
  GLOVES: 'LEFT_ARM', HANDS: 'LEFT_ARM', LEGS: 'LEGS', FEET: 'LEGS',
}
const HAND_LABEL: Record<AttackHand, string> = { LEFT_HAND: 'левую руку', RIGHT_HAND: 'правую руку' }

/** Слот вещи: у надетой — куда надета, у лежащей в сумке — слот её шаблона. */
const slotOf = (item: ItemInstance) => item.armorSlot ?? item.template.armorSlot ?? ''

export function BattleSwap({
  inventory, plan, canAct, open, onOpenChange, onChange, onSubmit, submitting = false,
}: {
  inventory: ItemInstance[]
  plan: SwapPlan
  canAct: boolean
  open: boolean
  /** Нет обработчика — нечего сворачивать: подпись остаётся заголовком. */
  onOpenChange?: (open: boolean) => void
  onChange: (plan: SwapPlan) => void
  /** Отправить ход с переодеванием сразу (Дима 05.12: «нет кнопки самой»). */
  onSubmit?: () => void
  submitting?: boolean
}) {
  const usable = (item: ItemInstance) => item.status !== 'BROKEN' && item.status !== 'DELETED' && !item.helperId && item.durabilityCurrent > 0
  const weapons = inventory.filter(item => item.template.type === 'WEAPON' && !item.isEquipped && usable(item))
  const held = (hand: AttackHand) => inventory.find(item => item.isEquipped && item.template.type === 'WEAPON' && item.armorSlot === hand)
  const armor = inventory.filter(item =>
    item.template.type === 'ARMOR' && !item.isEquipped && usable(item) && ARMOR_ZONE[slotOf(item)])
  const picked = (plan.weapon ? 1 : 0) + (plan.armor ? 1 : 0)
  // Рука выбирается и без нового оружия: иначе «убрать, бить рукой» для
  // правой руки не открывался (чат 05.12, «оружие невозможно снять»).
  // По умолчанию та рука, где оружие есть.
  const [handPick, setHandPick] = useState<AttackHand | null>(null)
  const hand = plan.weapon?.hand ?? handPick ?? (held('LEFT_HAND') || !held('RIGHT_HAND') ? 'LEFT_HAND' : 'RIGHT_HAND')
  const inHand = held(hand)

  return (
    <section className="battle-disclosure battle-swap-block">
      {onOpenChange ? (
        <button
          type="button"
          className="battle-disclosure__toggle"
          aria-expanded={open}
          onClick={() => onOpenChange(!open)}
        >
          <Repeat size={14} /> <span>Переодеться{picked > 0 ? ` · ${picked}` : ''}</span>
        </button>
      ) : (
        <h4 className="battle-disclosure__toggle">
          <Repeat size={14} /> <span>Переодеться{picked > 0 ? ` · ${picked}` : ''}</span>
        </h4>
      )}

      {open && (
        <div className="battle-pocket-list battle-swap">
          <p className="battle-swap__hint">
            За раунд меняется одна вещь. Смена оружия стоит одно очко хода:
            вместо двух ударов останется один. Смена брони съедает ход целиком.
          </p>

          <label className="battle-swap__row">
            <span><Repeat size={12} /> Рука</span>
            <select
              value={hand}
              disabled={!canAct}
              onChange={event => {
                const next = event.target.value as AttackHand
                setHandPick(next)
                onChange({ ...plan, weapon: plan.weapon ? { ...plan.weapon, hand: next } : undefined })
              }}
            >
              <option value="LEFT_HAND">Левая{held('LEFT_HAND') ? ` · ${held('LEFT_HAND')!.template.name}` : ' · пусто'}</option>
              <option value="RIGHT_HAND">Правая{held('RIGHT_HAND') ? ` · ${held('RIGHT_HAND')!.template.name}` : ' · пусто'}</option>
            </select>
          </label>

          <label className="battle-swap__row">
            <span><Repeat size={12} /> Оружие в {HAND_LABEL[hand]}</span>
            <select
              value={plan.weapon?.itemInstanceId ?? ''}
              disabled={!canAct || (weapons.length === 0 && !inHand)}
              onChange={event => onChange({
                // Одна вещь за раунд: новое оружие снимает выбранную броню.
                weapon: event.target.value ? { hand, itemInstanceId: event.target.value } : undefined,
                armor: event.target.value ? undefined : plan.armor,
              })}
            >
              <option value="">не менять</option>
              {inHand && <option value={SWAP_FISTS}>убрать {inHand.template.name}, бить рукой</option>}
              {weapons.map(item => (
                <option key={item.id} value={item.id}>{item.template.name}</option>
              ))}
            </select>
          </label>

          <label className="battle-swap__row">
            <span><Shirt size={12} /> Броня</span>
            <select
              value={plan.armor?.itemInstanceId ?? ''}
              disabled={!canAct || armor.length === 0}
              onChange={event => {
                const item = armor.find(x => x.id === event.target.value)
                const zone = item ? ARMOR_ZONE[slotOf(item)] : undefined
                const next = item && zone ? { zone, itemInstanceId: item.id } : undefined
                // Одна вещь за раунд: выбранная броня снимает смену оружия.
                onChange({ weapon: next ? undefined : plan.weapon, armor: next })
              }}
            >
              <option value="">не менять</option>
              {armor.map(item => (
                <option key={item.id} value={item.id}>
                  {item.template.name} · {ZONE_LABEL[ARMOR_ZONE[slotOf(item)]!]}
                </option>
              ))}
            </select>
          </label>

          {weapons.length === 0 && armor.length === 0 && !held('LEFT_HAND') && !held('RIGHT_HAND') && (
            <p className="battle-swap__hint">В сумке нет ничего, во что можно переодеться.</p>
          )}

          {plan.armor && (
            <p className="battle-swap__hint battle-swap__hint--warn">
              Смена брони заберёт весь ход: ни ударов, ни блоков не будет.
            </p>
          )}

          {onSubmit && (
            <button type="button" className="battle-swap__go"
              disabled={!canAct || picked === 0 || submitting}
              onClick={onSubmit}>
              <Repeat size={13} /> Переодеться
            </button>
          )}
        </div>
      )}
    </section>
  )
}
