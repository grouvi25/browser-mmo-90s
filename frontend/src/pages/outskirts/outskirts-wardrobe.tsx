// =============================================================
// Пригород: вкладка «Вещи» в меню «Сумка» (задача 159, обещано Amadeus
// в ответе на №228). Снять, надеть и сменить комплект, не выходя в город.
// Правила те же, что на Складе: их держит сервер (inventory/equip), в бою
// он переодеться не даст. Чинить, продавать и запоминать комплекты — в городе.
// =============================================================
import { useRef } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { inventoryApi } from '../../shared/api/inventory.api'
import { charactersApi } from '../../shared/api/characters.api'
import { ApiError } from '../../shared/api/client'
import { itemHoverText } from '../../shared/lib/item-bonuses'
import { ARMOR_SLOT_LABELS, type ItemInstance } from '../../shared/types/api.types'

type Say = (text: string, tone?: 'ok' | 'bad') => void

/** Общий текст этого кода — про ход в бою, здесь он про другое. */
const IN_BATTLE = 'BATTLE_004'

const place = (slot: string | null) => (slot ? ARMOR_SLOT_LABELS[slot] ?? slot : '')
/** Куда ляжет вещь: у оружия места в шаблоне нет, рук две. */
const target = (item: ItemInstance) => item.template.type === 'WEAPON' ? 'Оружие' : item.template.armorSlot === 'RING' ? 'Кольцо' : place(item.template.armorSlot)
const isBroken = (item: ItemInstance) => item.status === 'BROKEN' || item.durabilityCurrent <= 0

export function OutskirtsWardrobe({ say }: { say: Say }) {
  const qc = useQueryClient()
  const items = useQuery({ queryKey: ['inventory'], queryFn: () => inventoryApi.getItems() })
  const outfits = useQuery({ queryKey: ['inventory', 'outfits'], queryFn: inventoryApi.outfits })
  const me = useQuery({ queryKey: ['character', 'me'], queryFn: charactersApi.getMe })

  const refresh = () => {
    void qc.invalidateQueries({ queryKey: ['inventory'] })
    void qc.invalidateQueries({ queryKey: ['character'] })
  }
  const fail = (error: unknown) => {
    refresh()
    say(error instanceof ApiError ? (error.code === IN_BATTLE ? 'Вы в бою, вещи меняют там' : error.message) : 'Не получилось, попробуйте ещё раз', 'bad')
  }
  // Двойной клик: второй приходит раньше, чем кнопка погаснет.
  const sending = useRef(false)
  const once = (act: () => void) => () => { if (!sending.current) { sending.current = true; act() } }
  const onSettled = () => { sending.current = false }
  const equip = useMutation({ mutationFn: (item: ItemInstance) => inventoryApi.equip(item.id), onSuccess: (_, item) => { refresh(); say(`Надето: ${item.template.name}`) }, onError: fail, onSettled })
  const unequip = useMutation({ mutationFn: (item: ItemInstance) => inventoryApi.unequip(item.id), onSuccess: (_, item) => { refresh(); say(`Снято: ${item.template.name}`) }, onError: fail, onSettled })
  const wear = useMutation({
    mutationFn: (slot: number) => inventoryApi.wearOutfit(slot),
    onSuccess: r => { refresh(); say(`Надето вещей: ${r.equipped}${r.skipped.length ? `. Не надето: ${r.skipped.join(', ')}` : ''}`, r.skipped.length ? 'bad' : 'ok') },
    onError: fail,
    onSettled,
  })
  // По одной за раз: запросы вперемешку мешают друг другу (видно было на кольцах).
  const busy = equip.isPending || unequip.isPending || wear.isPending

  if (items.isError) return <p className="outskirts-satchel__empty">Вещи не загрузились. Закройте сумку и откройте снова.</p>
  if (!items.data) return <p className="outskirts-satchel__empty">Загрузка…</p>

  const gear = items.data.filter(item => item.template.isEquippable && item.template.type !== 'CONSUMABLE' && !['DELETED', 'CONSUMED', 'ON_MARKET'].includes(item.status))
  const worn = gear.filter(item => item.isEquipped)
  const level = me.data?.battleLevel ?? Infinity
  const refusal = (item: ItemInstance) => isBroken(item) ? 'сломано' : item.template.levelReq > level ? `с ${item.template.levelReq} уровня` : null
  // Что надеть нельзя — в конец списка.
  const spare = gear.filter(item => !item.isEquipped && !item.helperId)
    .sort((a, b) => Number(!!refusal(a)) - Number(!!refusal(b)) || target(a).localeCompare(target(b), 'ru') || a.template.name.localeCompare(b.template.name, 'ru', { numeric: true }))
  const row = (item: ItemInstance, where: string, why: string | null, button: string, act: () => void) => (
    <li key={item.id} title={itemHoverText(item, where || undefined)}>
      <span>{item.template.name} <small>· {why ?? `${where ? `${where}, ` : ''}${item.durabilityCurrent}/${item.durabilityMax}`}</small></span>
      <button type="button" className="outskirts-satchel__act" disabled={busy || !!why} aria-label={`${button}: ${item.template.name}`} onClick={once(act)}>{button}</button>
    </li>
  )

  return (
    <>
      {!!outfits.data?.items.length && <>
        <h3>Комплекты</h3>
        <ul>
          {outfits.data.items.map(preset => (
            <li key={preset.slot}>
              <span>{preset.name} <small>· вещей: {preset.count}</small></span>
              <button type="button" className="outskirts-satchel__act" disabled={busy} aria-label={`Надеть комплект: ${preset.name}`} onClick={once(() => wear.mutate(preset.slot))}>Надеть</button>
            </li>
          ))}
        </ul>
      </>}
      <h3>На вас</h3>
      {worn.length
        ? <ul>{worn.map(item => row(item, place(item.armorSlot), null, 'Снять', () => unequip.mutate(item)))}</ul>
        : <p className="outskirts-satchel__empty">Ничего не надето</p>}
      <h3>Можно надеть</h3>
      {spare.length
        ? <ul>{spare.map(item => row(item, target(item), refusal(item), 'Надеть', () => equip.mutate(item)))}</ul>
        : <p className="outskirts-satchel__empty">Других вещей нет</p>}
    </>
  )
}
