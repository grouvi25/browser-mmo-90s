// =============================================================
// Инвентарь по макету «Инвентарь.psd» (холст 3200x1800).
//
// Композиция макета: два ряда вкладок категорий, слева плитки вещей
// с картинкой, названием, количеством, прочностью и блоком
// характеристик, справа панель с манекеном, слотами экипировки и
// кнопкой «снять всё».
//
// Категорий в макете четырнадцать, и пять из них в игре не
// существуют: колец, амулетов, цепочек, камней и специальных изделий
// нет ни как типа вещи, ни как слота. Они нарисованы, поэтому стоят
// на своих местах, но отключены — вести живую вкладку в пустоту хуже,
// чем показать её закрытой.
//
// Манекен и его ячейки взяты из макета по координатам слоёв. Рамок
// там 48, но это не 48 слотов: шестнадцать ячеек снаряжения, и в
// каждой по два гнезда под камни. Одиннадцать ячеек заняты нашими
// слотами, пять пустуют, гнёзда молчат — вставки камней в игре нет.
//
// Карманы (расходники на бой) — наша механика, в макете её нет.
// Держим отдельной полосой под плитками, чтобы не спорить с ним.
// =============================================================
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query'
import { useEffect, useMemo, useState } from 'react'
import { useSearchParams } from 'react-router-dom'
import { X } from 'lucide-react'
import { OutfitBar } from './outfit-bar'
import { GearSummaryDialog, ItemSetupDialog } from './item-setup'
import { inventoryApi } from '../../shared/api/inventory.api'
import { helpersApi } from '../../shared/api/strategy.api'
import { shopApi } from '../../shared/api/shop.api'
import { ARMOR_SLOT_LABELS, QUALITY_LABELS, effectLabel, healLabel, type ItemInstance } from '../../shared/types/api.types'
import { ApiError } from '../../shared/api/client'
import { charactersApi } from '../../shared/api/characters.api'
import { ARMOR_INVENTORY_TAB, tutorialWeaponTab, useCityTutorial } from '../../widgets/city-tutorial/use-city-tutorial'
import { instanceImage, itemBonusLines, itemHoverText } from '../../shared/lib/item-bonuses'
import { formatArmor, itemDamageRange, itemHp } from '../../shared/lib/combat-hp'
import { SPRITES } from '../../shared/ui/sprite'
import { rangeLabel } from '../../shared/lib/weapon-range'
import { POCKET_SLOTS, useBattleLoadout } from '../../shared/lib/battle-loadout'
import { askConfirm, askText } from '../../widgets/ask-text/ask-text'
import '../shop/shop.css'
import './inventory.css'

/** Зоны тела, куда игрок может направить броню вещи (Дима 03.12). */
const ARMOR_ZONE_LABELS: Record<string, string> = { HEAD: 'голова', CHEST: 'грудь', RIGHT_ARM: 'правая рука', LEFT_ARM: 'левая рука', LEGS: 'ноги' }
/** Вещь без своей зоны (кольцо, амулет, карман, оружие) делит броню на все зоны. */
const spreadsArmor = (item: ItemInstance) => {
  const slot = item.armorSlot ?? item.template.armorSlot
  return item.template.type === 'WEAPON' || !slot || !['HEAD', 'CHEST', 'BACK', 'BELT', 'RIGHT_HAND', 'GLOVES', 'HANDS', 'LEGS', 'FEET'].includes(slot)
}

/** Стрелковое отделено от рукопашного: в макете это разные вкладки. */
const GROUPED_KEY = 'mmo_inv_grouped'
const RANGED = new Set(['PISTOL', 'SHOTGUN', 'SMG', 'RIFLE', 'SNIPER', 'HEAVY', 'THROWN'])

type Match = (item: ItemInstance) => boolean
interface Tab { key: string; label: string; match?: Match }

const SOURCE: Record<string, string> = {
  GOVERNMENT: 'госмагазин', PRIVATE: 'частная лавка', WORKSHOP: 'мастерская', CRAFTED: 'сделана игроком',
  DONATE: 'за доллары', PREMIUM: 'за доллары', DROP: 'добыча в бою', ADMIN: 'выдана администрацией',
}

/** Порядок и подписи — как нарисовано (плюс «Обувь»): восемь вкладок в
 *  первом ряду, остальные во втором. Все вкладки открыты (правка заказчика
 *  28.10: «сделать все вкладки со шмотом активные»): где вещей пока нет,
 *  вкладка просто пустая. */
const TABS: Tab[] = [
  { key: 'caps',    label: 'Шапки',    match: i => i.template.armorSlot === 'HEAD' },
  { key: 'amulets', label: 'Амулеты',  match: i => i.template.armorSlot === 'ACCESSORY' },
  { key: 'belts',   label: 'Пояса',    match: i => i.template.armorSlot === 'BELT' },
  { key: 'cloaks',  label: 'Накидки',  match: i => i.template.armorSlot === 'BACK' },
  { key: 'pants',   label: 'Штаны',    match: i => i.template.armorSlot === 'LEGS' },
  // Обуви в макете нет, а вещи под ноги в игре есть (берцы): без вкладки
  // купленную обувь на складе было не найти (правка заказчика 22.10).
  { key: 'boots',   label: 'Обувь',    match: i => i.template.armorSlot === 'FEET' },
  { key: 'armor',   label: 'Броня',    match: i => i.template.armorSlot === 'CHEST' },
  { key: 'melee',   label: 'Оружие',   match: i => i.template.type === 'WEAPON' && !RANGED.has(i.template.weaponType ?? '') },
  { key: 'ranged',  label: 'Стрелковое оружие', match: i => i.template.type === 'WEAPON' && RANGED.has(i.template.weaponType ?? '') },
  { key: 'rings',   label: 'Кольца',   match: i => i.template.armorSlot === 'RING' },
  { key: 'bracers', label: 'Наручи',   match: i => i.template.armorSlot === 'GLOVES' || i.template.armorSlot === 'HANDS' },
  { key: 'chains',  label: 'Цепочки',  match: () => false },
  { key: 'stones',  label: 'Камни',    match: i => i.template.type === 'UPGRADE_MODULE' },
  { key: 'special', label: 'Специальные изделия', match: i => i.template.type === 'SHIELD' || i.template.type === 'COMPONENT' },
  { key: 'tools',   label: 'Инструменты', match: i => i.template.type === 'TOOL' },
  // Свитки и аптечки — не инструменты (обращение №64): своя вкладка.
  { key: 'consumables', label: 'Расходники и свитки', match: i => i.template.type === 'CONSUMABLE' },
]

interface Rect { x: number; y: number; w: number; h: number }
interface Cell { slot: string | null; box: Rect; sockets: Rect[] }

/** Манекен взят из макета как есть. Ячеек шестнадцать, у каждой два
 *  гнезда под камни — это и есть те 48 рамок «Прямоугольник 6».
 *  Числа ниже посчитаны из слоёв: доли панели «Прямоугольник 1 копия 4»
 *  (2314,350 · 709x1251), в которой они нарисованы.
 *
 *  Восемь маленьких боковых ячеек — кольца (заказчик 4.11: «в схеме шмота
 *  8 колец»). Штанам и перчаткам там места больше нет: штаны легли на
 *  ноги манекена, между поясом и обувью, перчатки — напротив плаща. Этих
 *  двух ячеек в макете нет, размеры взяты с соседних. Гнёзда под камни не
 *  работают — вставки камней в игре нет.
 */
/** Прибавка от очков, улучшений и камней к базовой характеристике. */
/** «осталось/всего» применений у инструмента или лицензии; у прочих вещей — null. */
function usesOf(item: ItemInstance): string | null {
  const left = (item as ItemInstance & { usesLeft?: number | null }).usesLeft
  const max = (item.template as { usesMax?: number | null }).usesMax
  if (!max || max <= 0) return null
  return `${Math.max(0, left ?? 0)}/${max}`
}

function Gain({ value }: { value: number }) {
  return value > 0 ? <span className="inv-card__gain"> (+{value.toLocaleString('ru-RU', { maximumFractionDigits: 3 })})</span> : null
}
/** Доли (0.05) в проценты с одним знаком после запятой, без хвостовых нулей. */
const pct = (share: number) => Math.round(share * 1000) / 10
/** Процентная характеристика: базовая — итогом с прибавкой, новая — «+N%». */
function PercentRow({ label, total, base }: { label: string; total: number; base: number }) {
  const gain = Math.round((total - base) * 1000) / 10
  return <div><dt>{label}</dt><dd>{base > 0 ? <>{pct(total)}%{gain > 0 && <span className="inv-card__gain"> (+{gain})</span>}</> : <>+{pct(total)}%</>}</dd></div>
}

const CELLS: Cell[] = [
  { slot: 'HEAD', box: { x: 39.77, y: 1.28, w: 20.31, h: 11.51 },
    sockets: [{ x: 40.9, y: 8.55, w: 6.35, h: 3.6 }, { x: 52.89, y: 8.55, w: 6.35, h: 3.6 }] },
  { slot: 'ACCESSORY', box: { x: 39.77, y: 13.51, w: 20.45, h: 6 },
    sockets: [{ x: 40.76, y: 15.11, w: 6.35, h: 3.6 }, { x: 52.89, y: 15.11, w: 6.35, h: 3.6 }] },
  { slot: 'CHEST', box: { x: 35.54, y: 20.46, w: 28.77, h: 27.5 },
    sockets: [{ x: 36.53, y: 39.57, w: 9.17, h: 7.59 }, { x: 53.88, y: 39.57, w: 9.17, h: 7.59 }] },
  { slot: 'BACK', box: { x: 71.65, y: 27.9, w: 18.05, h: 17.43 },
    sockets: [{ x: 72.78, y: 41.25, w: 6.35, h: 3.6 }, { x: 82.37, y: 41.25, w: 6.35, h: 3.6 }] },
  { slot: 'LEFT_HAND', box: { x: 3.1, y: 47.08, w: 28.91, h: 13.75 },
    sockets: [{ x: 4.23, y: 55.16, w: 9.17, h: 5.12 }, { x: 21.72, y: 55.16, w: 9.17, h: 5.12 }] },
  { slot: 'RIGHT_HAND', box: { x: 67.56, y: 47.08, w: 28.91, h: 13.75 },
    sockets: [{ x: 68.55, y: 55.16, w: 9.17, h: 5.12 }, { x: 86.32, y: 55.16, w: 9.17, h: 5.12 }] },
  { slot: 'BELT', box: { x: 39.77, y: 48.52, w: 20.45, h: 6 },
    sockets: [{ x: 40.76, y: 50.12, w: 6.35, h: 3.6 }, { x: 52.89, y: 49.64, w: 6.35, h: 3.6 }] },
  { slot: 'GLOVES', box: { x: 10.3, y: 27.9, w: 18.05, h: 17.43 },
    sockets: [{ x: 11.28, y: 41.25, w: 6.35, h: 3.6 }, { x: 20.87, y: 41.25, w: 6.35, h: 3.6 }] },
  { slot: 'LEGS', box: { x: 39.77, y: 56, w: 20.45, h: 21.8 },
    sockets: [{ x: 40.76, y: 73.6, w: 6.35, h: 3.6 }, { x: 52.89, y: 73.6, w: 6.35, h: 3.6 }] },
  { slot: 'RING', box: { x: 3.1, y: 61.71, w: 14.25, h: 7.51 },
    sockets: [{ x: 3.95, y: 65.23, w: 6.35, h: 3.52 }, { x: 10.16, y: 65.23, w: 6.35, h: 3.52 }] },
  { slot: 'RING_2', box: { x: 17.91, y: 61.71, w: 14.25, h: 7.51 },
    sockets: [{ x: 18.9, y: 65.23, w: 6.35, h: 3.52 }, { x: 25.11, y: 65.23, w: 6.35, h: 3.52 }] },
  { slot: 'RING_3', box: { x: 67.56, y: 61.71, w: 14.25, h: 7.51 },
    sockets: [{ x: 68.41, y: 65.23, w: 6.35, h: 3.52 }, { x: 74.61, y: 65.23, w: 6.35, h: 3.52 }] },
  { slot: 'RING_4', box: { x: 82.37, y: 61.71, w: 14.25, h: 7.51 },
    sockets: [{ x: 83.22, y: 65.23, w: 6.35, h: 3.52 }, { x: 89.42, y: 65.23, w: 6.35, h: 3.52 }] },
  { slot: 'RING_5', box: { x: 3.1, y: 70.5, w: 14.25, h: 7.51 },
    sockets: [{ x: 3.95, y: 74.02, w: 6.35, h: 3.52 }, { x: 10.16, y: 74.02, w: 6.35, h: 3.52 }] },
  { slot: 'RING_6', box: { x: 17.91, y: 70.5, w: 14.25, h: 7.51 },
    sockets: [{ x: 18.9, y: 74.02, w: 6.35, h: 3.52 }, { x: 25.11, y: 74.02, w: 6.35, h: 3.52 }] },
  { slot: 'RING_7', box: { x: 67.56, y: 70.5, w: 14.25, h: 7.51 },
    sockets: [{ x: 68.41, y: 74.02, w: 6.35, h: 3.52 }, { x: 74.61, y: 74.02, w: 6.35, h: 3.52 }] },
  { slot: 'RING_8', box: { x: 82.37, y: 70.5, w: 14.25, h: 7.51 },
    sockets: [{ x: 83.22, y: 74.02, w: 6.35, h: 3.52 }, { x: 89.42, y: 74.02, w: 6.35, h: 3.52 }] },
  { slot: 'FEET', box: { x: 35.83, y: 79.3, w: 28.21, h: 14.55 },
    sockets: [{ x: 36.67, y: 87.93, w: 9.17, h: 5.12 }, { x: 53.74, y: 87.93, w: 9.17, h: 5.12 }] },
]

const place = (r: Rect) => ({ left: `${r.x}%`, top: `${r.y}%`, width: `${r.w}%`, height: `${r.h}%` })
export function InventoryPage() {
  const qc = useQueryClient()
  const [params] = useSearchParams()
  const weaponTab = params.get('tab') === 'ranged' ? 'ranged' : 'melee'
  const [tabKey, setTabKey] = useState<string>(weaponTab)
  useEffect(() => setTabKey(weaponTab), [weaponTab])
  const tutorial = useCityTutorial().data
  // Урок брони (Дима 02.12) идёт теми же шагами, что оружие: надеть и вложить очки.
  const armorLesson = tutorial?.lesson === 'armor-equip' || tutorial?.lesson === 'armor-allocate'
  const tutorialItem = armorLesson ? tutorial?.armor?.itemId : tutorial?.weapon?.itemId
  const equipLesson = tutorial?.lesson === 'equip' || tutorial?.lesson === 'armor-equip'
  const allocateLesson = tutorial?.lesson === 'allocate' || tutorial?.lesson === 'armor-allocate'
  // Обучение: на чужой вкладке подсвечиваем вкладку с вещью урока.
  const tutorialTab = armorLesson && tutorial?.armor?.armorSlot ? ARMOR_INVENTORY_TAB[tutorial.armor.armorSlot] ?? null
    : (tutorial?.lesson === 'equip' || tutorial?.lesson === 'allocate') && tutorial.weapon
      ? tutorialWeaponTab(tutorial.weapon.weaponType) : null
  const [message, setMessage] = useState<{ type: 'success' | 'error'; text: string } | null>(null)
  const pocket = useBattleLoadout()
  const loadoutIds = pocket.ids
  // Полный карман молчал в ответ на «В карман». Подсказка у самой кнопки: плашка сверху сдвинула бы карточки.
  const [pocketFullFor, setPocketFullFor] = useState<string | null>(null)
  const toggleLoadout = (id: string) => {
    const full = !loadoutIds.includes(id) && loadoutIds.length >= POCKET_SLOTS
    setPocketFullFor(full ? id : null)
    if (!full) pocket.toggle(id)
  }
  useEffect(() => {
    if (!pocketFullFor) return
    const timer = setTimeout(() => setPocketFullFor(null), 4000)
    return () => clearTimeout(timer)
  }, [pocketFullFor])

  const { data: char } = useQuery({ queryKey: ['character', 'me'], queryFn: () => charactersApi.getMe() })
  const { data: items = [], isLoading } = useQuery({ queryKey: ['inventory'], queryFn: () => inventoryApi.getItems() })

  const showMsg = (type: 'success' | 'error', text: string) => {
    setMessage({ type, text })
    setTimeout(() => setMessage(null), 4000)
  }
  const fail = (err: unknown, fallback: string) =>
    showMsg('error', err instanceof ApiError ? err.message : fallback)

  // Дима 02.01: «надеть на себя или на помощника». Кого одеваем, решает переключатель над
  // вещами: фигура, «Надеть» и «Снять» работают с выбранным.
  const helpers = useQuery({ queryKey: ['helpers'], queryFn: helpersApi.list })
  const fighter = helpers.data?.items?.find(h => h.kind === 'COMBAT')
  const [forHelper, setForHelper] = useState(params.get('wearer') === 'helper')
  const helper = forHelper ? fighter : undefined

  const inBattle = char?.status === 'IN_BATTLE'
  const refresh = () => {
    void qc.invalidateQueries({ queryKey: ['helpers'] })
    void qc.invalidateQueries({ queryKey: ['inventory'] })
    void qc.invalidateQueries({ queryKey: ['character'] })
  }

  const equipMut = useMutation({
    mutationFn: async ({ id, hand }: { id: string; hand?: 'LEFT_HAND' | 'RIGHT_HAND' }) => { if (helper) await helpersApi.wear(helper.id, id, hand); else await inventoryApi.equip(id, hand) },
    onSuccess: () => { refresh(); showMsg('success', helper ? 'Надето на помощника' : 'Предмет надет') },
    onError: err => {
      const code = err instanceof ApiError ? err.code : ''
      const text = code === 'CHAR_003' ? 'Нельзя менять экипировку во время боя'
        : code === 'ITEM_004' ? 'Предмет уже надет'
        : code === 'ITEM_003' ? 'Предмет сломан — сначала починить'
        : code === 'ITEM_007' ? 'Недостаточный уровень'
        : null
      if (text) showMsg('error', text); else fail(err, 'Ошибка сервера')
    },
  })
  const unequipMut = useMutation({
    mutationFn: async (item: ItemInstance) => { if (item.helperId) await helpersApi.takeOff(item.helperId, [item.id]); else await inventoryApi.unequip(item.id) },
    onSuccess: () => { refresh(); showMsg('success', 'Предмет снят') },
    onError: err => fail(err, 'Ошибка сервера'),
  })
  // По одной вещи и по очереди: разом запросы мешали друг другу, и часть вещей
  // оставалась надетой с ошибкой сервера (видно на восьми кольцах).
  const unequipAllMut = useMutation({
    mutationFn: async (ids: string[]) => {
      if (helper) await helpersApi.takeOff(helper.id, ids)
      else for (const id of ids) await inventoryApi.unequip(id)
    },
    onSuccess: () => { refresh(); showMsg('success', 'Всё снято') },
    onError: err => { refresh(); fail(err, 'Ошибка сервера') },
  })
  const undressing = unequipMut.isPending || unequipAllMut.isPending
  const zoneMut = useMutation({
    mutationFn: ({ id, zone }: { id: string; zone: string | null }) => inventoryApi.armorZone(id, zone),
    onSuccess: data => { refresh(); showMsg('success', data.armorZone ? `Броня вещи идёт: ${ARMOR_ZONE_LABELS[data.armorZone]}` : 'Броня вещи идёт как обычно') },
    onError: (e: unknown) => fail(e, 'Не получилось сменить зону брони'),
  })
  /** Выбор зоны брони вещи: на карточке склада и в списке надетого. */
  const zoneSelect = (item: ItemInstance) => (
    <select className="inv-zone" aria-label={`Куда идёт броня: ${item.template.name}`} value={item.armorZone ?? ''}
      disabled={zoneMut.isPending || inBattle || item.status === 'ON_MARKET'}
      onChange={event => zoneMut.mutate({ id: item.id, zone: event.target.value || null })}>
      <option value="">{spreadsArmor(item) ? 'на все зоны поровну' : 'по месту вещи'}</option>
      {Object.entries(ARMOR_ZONE_LABELS).map(([key, label]) => <option key={key} value={key}>{label}</option>)}
    </select>
  )
  const engraveMut = useMutation({
    mutationFn: ({ id, nickname }: { id: string; nickname: string }) => inventoryApi.engrave(id, nickname),
    onSuccess: data => { refresh(); showMsg('success', `Выгравировано: ${data.engravedFor}`) },
    onError: err => fail(err, 'Не получилось выгравировать'),
  })
  const useItemMut = useMutation({
    mutationFn: (id: string) => inventoryApi.useItem(id),
    onSuccess: data => { refresh(); showMsg('success', data.effectText ? `${data.itemName}: ${data.effectText}` : data.alcoholLeft !== null
      ? `${data.itemName}: ${data.alcoholLeft > 0 ? `опьянение ${Math.round(data.alcoholLeft)}` : 'вы трезвы'}`
      : `${data.itemName}: +${data.hpRestored} HP (теперь ${data.newHp} HP)`) },
    onError: err => fail(err, 'Ошибка'),
  })
  // Столбики именной вещи и итог комплекта (заказчик 30.10) — отдельными окнами.
  const [setupId, setSetupId] = useState<string | null>(null)
  const [summaryOpen, setSummaryOpen] = useState(false)
  const [grouped, setGrouped] = useState(() => { try { return localStorage.getItem(GROUPED_KEY) !== '0' } catch { return true } })
  const toggleGrouped = () => setGrouped(prev => { try { localStorage.setItem(GROUPED_KEY, prev ? '0' : '1') } catch { /* приватный режим */ } return !prev })
  const setupItem = items.find(item => item.id === setupId)
  const sellMut = useMutation({
    mutationFn: (id: string) => shopApi.sell(id),
    onSuccess: data => { refresh(); showMsg('success', `Продано за ${data.sellPrice.toLocaleString('ru')} ₽`) },
    onError: err => fail(err, 'Ошибка'),
  })
  const discardMut = useMutation({
    mutationFn: (id: string) => shopApi.discard(id),
    onSuccess: () => { refresh(); showMsg('success', 'Предмет выброшен') },
    onError: err => fail(err, 'Ошибка'),
  })

  /** Надета на ком-то: на себе или на помощнике. */
  const isWorn = (i: ItemInstance) => i.isEquipped || !!i.helperId
  const helperId = helper?.id
  const equipped = useMemo(() => items.filter(i => helperId ? i.helperId === helperId : i.isEquipped), [items, helperId])
  const armoredWorn = equipped.filter(i => (i.effective?.armor ?? i.template.armor ?? 0) > 0)
  const consumables = useMemo(
    () => items.filter(i => i.template.type === 'CONSUMABLE' && !i.isEquipped && i.status !== 'DELETED' && i.status !== 'ON_MARKET'),
    [items],
  )
  const tab = TABS.find(t => t.key === tabKey) ?? TABS[0]
  // Обращение №88: надетое уходит из сумки, оно и так на фигуре слева (снять — нажать на ячейку).
  // Остаётся только надетая вещь с нераспределёнными очками, иначе её не настроить.
  // №208 (Mayday 30.11): выставленное на рынок на складе не показываем — оно в «Моих лотах» рынка.
  const visible = items.filter(i => i.status !== 'DELETED' && i.status !== 'ON_MARKET' && (tab.match?.(i) ?? false)
    && (!isWorn(i) || (i.template.allocationMode === 'PLAYER' && ((i.freePoints ?? 0) > 0
      || (allocateLesson && i.id === tutorialItem)))))
  // №112 (Mayday 14.11): одинаковые вещи одной карточкой с количеством. Только показ —
  // в базе каждая вещь своя, действия карточки идут к первой из пачки.
  const cards = useMemo(() => {
    if (!grouped) return visible.map(item => ({ item, count: 1 }))
    const loose = (i: ItemInstance) => i as ItemInstance & { usesLeft?: number | null; socketsJson?: unknown }
    const keyOf = (i: ItemInstance) => [i.template.id, i.quality, i.status, i.durabilityCurrent, i.durabilityMax, loose(i).usesLeft ?? '',
      i.expiresAt ?? '', i.namedLevel ?? 0, i.iconVersion ?? 0, i.freePoints ?? 0, i.isEquipped, i.helperId ?? '', JSON.stringify(i.statAllocation ?? {}),
      JSON.stringify(i.bonuses ?? {}), JSON.stringify(loose(i).socketsJson ?? null)].join('|')
    // №291: взятое в карман — отдельной карточкой, иначе у пачки нет кнопки «В карман» для остальных.
    // Она идёт после остатка пачки: «В карман» остаётся под курсором, и второй клик не попадает в «Использовать».
    const groups = new Map<string, { item: ItemInstance; count: number }>()
    const pocketed = new Map<string, { item: ItemInstance; count: number }>()
    for (const item of visible) {
      const key = keyOf(item)
      const pack = loadoutIds.includes(item.id) ? pocketed : groups
      const group = pack.get(key)
      if (group) {
        group.count++
        if (item.id === tutorialItem) group.item = item
      }
      else pack.set(key, { item, count: 1 })
    }
    return [...new Set(visible.map(keyOf))].flatMap(key => [groups.get(key), pocketed.get(key)].filter(card => card !== undefined))
  }, [visible, grouped, tutorialItem, loadoutIds])
  // Колец восемь, а на шаблоне слот один: у них смотрим только, куда надето.
  const bySlot = (slot: string) => equipped.find(i => i.armorSlot === slot || (!slot.startsWith('RING') && i.template.armorSlot === slot))

  if (isLoading) return <div className="loading"><span className="spinner" />Загрузка инвентаря…</div>

  const DollCell = ({ cell }: { cell: Cell }) => {
    const sockets = cell.sockets.map((s, n) => (
      <span key={n} className="inv-socket" style={place(s)} aria-hidden="true" />
    ))
    if (!cell.slot) {
      return <>
        <span className="inv-cell is-locked" style={place(cell.box)} aria-hidden="true" />
        {sockets}
      </>
    }
    const item = bySlot(cell.slot)
    const label = ARMOR_SLOT_LABELS[cell.slot] ?? cell.slot
    return <>
      <button type="button" className={'inv-cell' + (item ? '' : ' is-empty')} style={place(cell.box)} data-slot={cell.slot}
        disabled={!item || inBattle || undressing}
        title={item ? itemHoverText(item, 'снять') : `${label}: пусто`}
        aria-label={item ? `Снять: ${item.template.name}` : `${label}: пусто`}
        onClick={() => item && unequipMut.mutate(item)}>
        {item && <img src={instanceImage(item)} alt="" />}
      </button>
      {sockets}
    </>
  }

  return (
    <div className="inv">
      {message && <div className={`alert alert-${message.type} mb8`}>{message.text}</div>}
      {fighter && <div className="inv-wearer" role="group" aria-label="Кого одеваем">
        <span>Одеваем:</span>
        <button type="button" aria-pressed={!helper} onClick={() => setForHelper(false)}>Себя</button>
        <button type="button" aria-pressed={!!helper} onClick={() => setForHelper(true)}>Помощника: {fighter.name}</button>
        {helper && <small>Здоровье в бою {helper.combatHpMax ?? 0} HP. Требования вещей считаются по вам.</small>}
      </div>}
      {!helper && <OutfitBar disabled={inBattle} onMessage={showMsg} />}
      {char && !helper && <button type="button" className="inv-btn inv-summary-btn" onClick={() => setSummaryOpen(true)}>
        <img className="gshop-frame" src={SPRITES['shop-btn-frame']} alt="" draggable={false} />
        <span>Итог комплекта</span>
      </button>}
      <button type="button" className="inv-btn inv-summary-btn" aria-pressed={grouped} onClick={toggleGrouped}>
        <img className="gshop-frame" src={SPRITES['shop-btn-frame']} alt="" draggable={false} />
        <span>{grouped ? 'Показать по одной' : 'Собрать похожие'}</span>
      </button>
      {summaryOpen && char && <GearSummaryDialog char={char} onClose={() => setSummaryOpen(false)} />}
      {setupItem && <ItemSetupDialog key={setupItem.id} item={setupItem} disabled={inBattle}
        tutorial={allocateLesson && setupItem.id === tutorialItem}
        onClose={() => setSetupId(null)} onMessage={showMsg} />}

      <nav className="inv-tabs" aria-label="Категории вещей">
        {TABS.map(t => (
          <button key={t.key} type="button"
            className={tabKey === t.key ? 'active' : ''}
            aria-current={tabKey === t.key}
            title={t.label}
            data-tutorial-focus={tutorialTab && tutorialTab !== tabKey && t.key === tutorialTab ? 'inventory-tab' : undefined}
            onClick={() => setTabKey(t.key)}>
            <img className="gshop-frame" src={SPRITES['shop-tab-frame']} alt="" draggable={false} />
            <span>{t.label}</span>
          </button>
        ))}
      </nav>

      <div className="inv-body">
        <div>
          {visible.length === 0 ? (
            <p className="inv-empty">В этой категории пусто.</p>
          ) : (
            <section className="inv-grid">
              {cards.map(({ item, count }) => {
                const t = item.template
                const broken = item.status === 'BROKEN' || item.durabilityCurrent <= 0
                const tooLow = (char?.battleLevel ?? 0) < t.levelReq
                const eff = item.effective
                return (
                  <article key={item.id} className="inv-card">
                    <img src={instanceImage(item)} alt="" />
                    <div>
                      <div className="inv-card__head">
                        <h3 className={`q-${item.quality}`}>{t.name}{!!item.namedLevel && <small> · ур. {item.namedLevel}</small>}</h3>
                        <span className="inv-card__count">Количество: {count}</span>
                      </div>
                      <div className="inv-card__body">
                        <dl>
                          <div><dt>Прочность</dt><dd>{item.durabilityCurrent}/{item.durabilityMax}</dd></div>
                          {/* №274 (Monnarhh 14.12): у инструментов и лицензий видно, сколько применений осталось. */}
                          {usesOf(item) && <div><dt>Применений</dt><dd>{usesOf(item)}</dd></div>}
                          {/* №132 (Monnarhh 16.11): откуда вещь и за сколько её купит государство. */}
                          {item.expiresAt && <div><dt>Подарок до</dt><dd>{new Date(item.expiresAt).toLocaleDateString('ru-RU', { day: 'numeric', month: 'long' })}</dd></div>}
                          {item.sourceType && SOURCE[item.sourceType] && <div><dt>Откуда</dt><dd>{SOURCE[item.sourceType]}</dd></div>}
                          {item.sellPrice != null && <div><dt>Продажа государству</dt><dd>{item.sellPrice.toLocaleString('ru-RU')} ₽</dd></div>}
                          <div><dt>Качество</dt><dd>{QUALITY_LABELS[item.quality]}</dd></div>
                          <div><dt>Требуемый уровень</dt><dd>{t.levelReq > 0 ? t.levelReq : '—'}</dd></div>
                          {t.minDamage != null && <div><dt>Урон</dt><dd>{itemDamageRange(eff?.minDamage ?? t.minDamage, eff?.maxDamage ?? t.maxDamage ?? t.minDamage)}<Gain value={itemHp((eff?.maxDamage ?? t.maxDamage ?? 0) - (t.maxDamage ?? 0))} /></dd></div>}
                          {t.type === 'WEAPON' && !!t.maxRange && <div><dt>Дальность</dt><dd>{rangeLabel(t.maxRange)}</dd></div>}
                          {!!(eff?.armor ?? t.armor) && <div><dt>Броня тела</dt><dd>+{formatArmor(eff?.armor ?? t.armor ?? 0)}<Gain value={(eff?.armor ?? t.armor ?? 0) - (t.armor ?? 0)} /></dd></div>}
                          {/* Дима 03.12: на каждой вещи, даже на кольце, выбрать, куда идёт её броня. */}
                          {!!(eff?.armor ?? t.armor) && <div><dt>Броня идёт</dt><dd>{zoneSelect(item)}</dd></div>}
                          {(!!t.hpBonus || !!t.healPercent) && <div><dt>{t.type === 'CONSUMABLE' ? 'Восстановит' : 'Здоровье'}</dt><dd>+{healLabel(t)}</dd></div>}
                          {!!t.useEffect && <div><dt>Эффект</dt><dd>{effectLabel(t.useEffect)}</dd></div>}
                          {/* №192: у договора подряда игрок не видел, что он даёт. */}
                          {t.description && <div><dt>Описание</dt><dd>{t.description}</dd></div>}
                          {/* Обручальное кольцо (30.11): имя второй половины гравируется один раз. */}
                          {item.wedding && <div><dt>Гравировка</dt><dd>{item.wedding.engravedFor
                            ? item.wedding.engravedFor
                            : <button type="button" className="inv-engrave" disabled={engraveMut.isPending} onClick={() => {
                                void askText('Чьё имя выгравировать? Изменить потом нельзя: для другого имени понадобится новое кольцо.', '', { maxLength: 64 }).then(nick => {
                                  if (nick && nick.trim()) engraveMut.mutate({ id: item.id, nickname: nick.trim() })
                                })
                              }}>Выгравировать имя</button>}</dd></div>}
                          {!!t.soberAmount && <div><dt>Опьянение</dt><dd>{t.soberAmount >= 100 ? 'снимает полностью' : `−${t.soberAmount}`}</dd></div>}
                          {/* Заказчик 30.10: «обереги не все в карточке шмота». Теперь здесь всё:
                              статы, мастерства и обереги, и базовые, и вписанные игроком. */}
                          {itemBonusLines(t, item).map(line => <div key={line.key}><dt>{line.label}</dt><dd>{line.value}</dd></div>)}
                          {t.strReq > 0 && <div><dt>Требует силы</dt><dd>{t.strReq}</dd></div>}
                          {/* Характеристики, которых у вещи в базе нет, — новой строкой внизу. */}
                          {/* Есть в базе — итог и прибавка (точность ножа 70% → «71% (+1)»);
                              нет в базе — «+N%» новой строкой. */}
                          {t.type === 'WEAPON' && !!eff?.weaponAccuracy && <PercentRow label="Точность" total={eff.weaponAccuracy} base={t.weaponAccuracy ?? 0} />}
                          {!!eff?.critBonus && <PercentRow label="Крит" total={eff.critBonus} base={t.critBonus ?? 0} />}
                        </dl>
                        <div className="inv-card__side">
                          {t.allocationMode === 'PLAYER' && (item.budget ?? 0) > 0 && (
                            <div className="inv-card__actions">
                              <span className="inv-card__count">Очки: {item.freePoints} из {item.budget}</span>
                              <button type="button" className="inv-btn" disabled={inBattle} onClick={() => setSetupId(item.id)}
                                data-tutorial-focus={allocateLesson && tutorialItem === item.id ? 'setup' : undefined}>
                                <img className="gshop-frame" src={SPRITES['shop-btn-frame']} alt="" draggable={false} />
                                <span>Настроить</span>
                              </button>
                            </div>
                          )}

                          <div className="inv-card__actions">
                            {isWorn(item) ? (
                              <button type="button" className="inv-btn" disabled={inBattle || undressing}
                                onClick={() => unequipMut.mutate(item)}>
                                <img className="gshop-frame" src={SPRITES['shop-btn-frame']} alt="" draggable={false} />
                                <span>{item.helperId ? 'Снять с помощника' : 'Снять'}</span>
                              </button>
                            ) : t.type === 'CONSUMABLE' ? (
                              <>
                                {/* Дима 30.11: договор подряда применяют со склада, это не боевой свиток. */}
                                {(!!t.hpBonus || !!t.healPercent || !!t.soberAmount || !!t.useEffect?.minutes || !!t.useEffect?.extraShifts) && <button type="button" className="inv-btn" disabled={useItemMut.isPending}
                                  onClick={() => useItemMut.mutate(item.id)}>
                                  <img className="gshop-frame" src={SPRITES['shop-btn-frame']} alt="" draggable={false} />
                                  <span>Использовать</span>
                                </button>}
                                {/* №291: пока карман сохраняется, второй клик ушёл бы со старым списком и потерялся. */}
                                {!t.useEffect?.extraShifts && <span className="inv-pocket-btn"><button type="button" className="inv-btn" disabled={pocket.saving}
                                  onClick={() => toggleLoadout(item.id)}>
                                  <img className="gshop-frame" src={SPRITES['shop-btn-frame']} alt="" draggable={false} />
                                  <span>{loadoutIds.includes(item.id) ? 'Из кармана' : 'В карман'}</span>
                                </button>
                                {pocketFullFor === item.id && <small role="alert" onClick={() => setPocketFullFor(null)}>Карман полон: максимум {POCKET_SLOTS}</small>}</span>}
                              </>
                            ) : !t.isEquippable ? (
                              // Обращение №44: «Надеть» у рабочего набора давало «Товара нет в продаже».
                              // Инструмент не надевают, смена берёт его со склада сама.
                              <span className="inv-card__note">{t.type === 'TOOL' ? 'Берётся на смену сам' : 'Не надевается'}</span>
                            ) : (
                              <button type="button" className="inv-btn"
                                data-tutorial-focus={equipLesson && tutorialItem === item.id ? 'equip' : undefined}
                                disabled={inBattle || broken || tooLow || equipMut.isPending}
                                title={broken ? 'Сломан — сначала починить' : tooLow ? `Нужен ${t.levelReq}-й уровень` : undefined}
                                onClick={() => equipMut.mutate({ id: item.id })}>
                                <img className="gshop-frame" src={SPRITES['shop-btn-frame']} alt="" draggable={false} />
                                <span>Надеть</span>
                              </button>
                            )}
                            {!isWorn(item) && (
                              <>
                                {!item.expiresAt && <button type="button" className="inv-btn" disabled={sellMut.isPending}
                                  onClick={async () => { if (await askConfirm(`Продать «${t.name}»${item.sellPrice != null ? ` за ${item.sellPrice.toLocaleString('ru-RU')} ₽` : ''}? Вернуть вещь будет нельзя.`)) sellMut.mutate(item.id) }}>
                                  <img className="gshop-frame" src={SPRITES['shop-btn-frame']} alt="" draggable={false} />
                                  <span>Продать</span>
                                </button>}
                                <button type="button" className="inv-btn" disabled={discardMut.isPending}
                                  onClick={async () => { if (await askConfirm(`Выбросить «${t.name}»? Вещь пропадёт насовсем.`)) discardMut.mutate(item.id) }}>
                                  <img className="gshop-frame" src={SPRITES['shop-btn-frame']} alt="" draggable={false} />
                                  <span>Выбросить</span>
                                </button>
                              </>
                            )}
                          </div>
                        </div>
                      </div>
                    </div>
                  </article>
                )
              })}
            </section>
          )}

          {armoredWorn.length > 0 && (
            <section className="inv-zones" aria-label="Куда идёт броня надетого">
              <b>Куда идёт броня надетого</b>
              <ul>
                {armoredWorn.map(item => (
                  <li key={item.id}>
                    <span>{item.template.name} <small>+{formatArmor(item.effective?.armor ?? item.template.armor ?? 0)}</small></span>
                    {zoneSelect(item)}
                  </li>
                ))}
              </ul>
            </section>
          )}

          <section className="inv-pockets" aria-label="Боевой карман">
            <div className="inv-pockets__head">
              <b>Карманы — взять в бой, максимум 4</b>
              <small>Наполни перед боем: расходники будут доступны прямо в схватке</small>
              {pocket.error && <small role="alert" className="inv-pockets__error">
                {pocket.error instanceof ApiError ? pocket.error.message : 'Не удалось сохранить карман'}
              </small>}
            </div>
            <div className="inv-pockets__list">
              {[0, 1, 2, 3].map(i => {
                const id = loadoutIds[i]
                const item = id ? consumables.find(x => x.id === id) : null
                return (
                  <button key={i} type="button" className="inv-btn"
                    disabled={!item || pocket.saving} onClick={() => item && toggleLoadout(item.id)}
                    title={item ? 'Убрать из кармана' : 'Пусто'}>
                    <img className="gshop-frame" src={SPRITES['shop-btn-frame']} alt="" draggable={false} />
                    <span>{i + 1}. {item ? item.template.name : '— пусто —'}{item && <X size={9} />}</span>
                  </button>
                )
              })}
            </div>
          </section>
        </div>

        <aside className="inv-doll" aria-label={helper ? `Надето на помощника: ${helper.name}` : 'Надетое снаряжение'}>
          <div className="inv-doll__figure" aria-hidden="true" />
          {CELLS.map((cell, n) => <DollCell key={cell.slot ?? `empty-${n}`} cell={cell} />)}
          <button type="button" className="inv-doll__all"
            disabled={inBattle || equipped.length === 0 || undressing}
            onClick={async () => { if (await askConfirm(helper ? 'Снять с помощника все вещи?' : 'Снять все вещи?')) unequipAllMut.mutate(equipped.map(i => i.id)) }}>
            {unequipAllMut.isPending ? 'Снимаем…' : 'Снять всё'}
          </button>
        </aside>
      </div>
    </div>
  )
}
