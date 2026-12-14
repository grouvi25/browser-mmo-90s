// =============================================================
// Настройка именной вещи на Складе (заказчик 30.10): «удобнее, чтобы как
// столбики для заполнения были, а не плюсики. И было видно, сколько заполнили
// статов, сколько осталось. И в конце СОХРАНИТЬ». Образец — «Примерочная»
// клана «Инквизиция»: те же группы и столько же параметров.
//
// Здесь же итог всего надетого: те же группы, только считать ничего не надо.
// =============================================================
import { askConfirm } from '../../widgets/ask-text/ask-text'
import { useEffect, useState, type ReactNode } from 'react'
import { createPortal } from 'react-dom'
import { useMutation, useQueryClient } from '@tanstack/react-query'
import { X } from 'lucide-react'
import { inventoryApi } from '../../shared/api/inventory.api'
import { ApiError } from '../../shared/api/client'
import { squareImage } from '../../shared/lib/image-resize'
import { CHARM_LABELS, MASTERY_LABELS, STAT_LABELS, instanceImage } from '../../shared/lib/item-bonuses'
import { formatArmor, formatItemHp, itemDamageRange } from '../../shared/lib/combat-hp'
import type { Character, ItemBonuses, ItemInstance, ItemStatKey } from '../../shared/types/api.types'

// Урон оружия очками (обращение №89): единицы к нижней и верхней границе.
const DAMAGE_STATS: [ItemStatKey, string, string][] = [['MIN_DAMAGE', 'Мин. урон', '+4'], ['MAX_DAMAGE', 'Макс. урон', '+4']]
// №273 (13.12): все очки «Самой вещи» на любой вещи, и на кольцах. Урон единицами,
// меткость, крит и антикрит идут в бой с любой надетой вещи.
const ANY_STATS: [ItemStatKey, string, string][] = [...DAMAGE_STATS, ['ACCURACY', 'Точность', '+1%'], ['CRIT', 'Крит', '+0,5%'], ['ARMOR', 'Броня', ''], ['ANTI_CRIT', 'Защита от крита', '+0,5%']]
const BODY_STATS: [ItemStatKey, string, string][] = ANY_STATS.map(row => row[0] === 'ARMOR' ? ['ARMOR', 'Броня', '+6% или хотя бы +1'] : row)
const OWN_STATS: Record<string, [ItemStatKey, string, string][]> = {
  WEAPON: ANY_STATS,
  ACCESSORY: ANY_STATS,
  ARMOR: BODY_STATS,
  SHIELD: BODY_STATS,
}

type Numbers = Record<string, number>
const sum = (values: Numbers) => Object.values(values).reduce((total, value) => total + Math.abs(value || 0), 0)
const emptyBonuses = (): ItemBonuses => ({ stats: {}, mastery: {}, minusMastery: {}, charms: {}, minusCharms: {} })

function Section({ title, children }: { title: string; children: ReactNode }) {
  return <section className="inv-setup__group"><h4>{title}</h4>{children}</section>
}

function Field({ label, hint, value, min, onChange, disabled }: {
  label: string; hint?: string; value: number; min: number; disabled: boolean; onChange: (value: number) => void
}) {
  return (
    <label className="inv-setup__row">
      <input type="number" min={min} step={1} value={value || ''} placeholder="0" disabled={disabled}
        onChange={event => {
          const next = Math.trunc(Number(event.target.value.replace(',', '.'))) || 0
          onChange(Math.max(min, next))
        }} />
      <span>{label}{hint && <small> · {hint}</small>}</span>
    </label>
  )
}

/** №114 (Amadeus 14.11): обереги и мастерства вписываются сразу в процентах, очки считаются сами.
 *  Свой текст поля держим, пока игрок печатает: «1» на пути к «15» не превращается в ноль. */
function PercentField({ label, points, perPoint, onChange, disabled }: {
  label: string; points: number; perPoint: number; disabled: boolean; onChange: (points: number) => void
}) {
  const shown = (p: number) => (p ? String(p * perPoint) : '')
  const toPoints = (raw: string) => Math.max(0, Math.round((Number(raw.replace(',', '.')) || 0) / perPoint))
  const [text, setText] = useState(() => shown(points))
  useEffect(() => { setText(prev => (toPoints(prev) === points ? prev : shown(points))) }, [points]) // eslint-disable-line react-hooks/exhaustive-deps
  return (
    <label className="inv-setup__row">
      <input type="number" min={0} step={perPoint} value={text} placeholder="0" disabled={disabled}
        onChange={event => { setText(event.target.value); onChange(toPoints(event.target.value)) }}
        onBlur={() => setText(shown(points))} />
      <span>{label}<small> · {points ? `${points} очк.` : `шаг ${perPoint}%`}</small></span>
    </label>
  )
}

/** Своя картинка вещи из ЦУМа: ужимается в браузере и сразу уходит на сервер. */
export function ItemIconPicker({ itemId, label = 'Загрузить картинку', onDone }: { itemId: string; label?: string; onDone?: () => void }) {
  const qc = useQueryClient()
  const [error, setError] = useState('')
  const save = useMutation({
    mutationFn: (dataUrl: string) => inventoryApi.setIcon(itemId, dataUrl),
    onSuccess: () => { setError(''); void qc.invalidateQueries({ queryKey: ['inventory'] }); onDone?.() },
    onError: err => setError(err instanceof ApiError ? err.message : 'Не сохранилось'),
  })
  return (
    <span className="inv-icon-picker">
      <label className={'btn btn-sm' + (save.isPending ? ' is-busy' : '')}>
        {save.isPending ? 'Загружаем…' : label}
        <input type="file" accept="image/png,image/jpeg,image/webp,image/gif" hidden disabled={save.isPending} onChange={async event => {
          const file = event.target.files?.[0]
          event.target.value = ''
          if (!file) return
          try { save.mutate(await squareImage(file, 128)) } catch (err) { setError(err instanceof Error ? err.message : 'Не вышло') }
        }} />
      </label>
      {error && <small role="alert" className="inv-setup__bad">{error}</small>}
    </span>
  )
}

function Dialog({ title, onClose, children }: { title: string; onClose: () => void; children: ReactNode }) {
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => { if (event.key === 'Escape') onClose() }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [onClose])
  return createPortal(
    <div className="inv-setup__back" onMouseDown={event => { if (event.target === event.currentTarget) onClose() }}>
      <div className="inv-setup" role="dialog" aria-modal="true" aria-label={title}>
        <header className="inv-setup__head">
          <h3>{title}</h3>
          <button type="button" className="inv-setup__close" aria-label="Закрыть" onClick={onClose}><X size={16} /></button>
        </header>
        {children}
      </div>
    </div>,
    document.body,
  )
}

export function ItemSetupDialog({ item, disabled, tutorial, onClose, onMessage }: {
  item: ItemInstance
  disabled: boolean
  tutorial?: boolean
  onClose: () => void
  onMessage: (type: 'success' | 'error', text: string) => void
}) {
  const qc = useQueryClient()
  const t = item.template
  // У вещей ЦУМа «Сама вещь» та же, что у остальных (№273), кроме процентов урона. Старые очки в процентный
  // урон видны, пока они есть: их можно снять и переложить.
  const [own, setOwn] = useState<Numbers>(() => ({ ...(item.statAllocation ?? {}) }) as Numbers)
  const ownStats: [ItemStatKey, string, string][] = [
    ...(OWN_STATS[t.type] ?? []),
    ...(t.type === 'WEAPON' && (item.statAllocation?.DAMAGE ?? 0) > 0 ? [['DAMAGE', 'Урон', '+4%, прежний расклад'] as [ItemStatKey, string, string]] : []),
  ]
  const perDamage = item.damagePerPoint ?? 4
  const fixed = item.fixedDamageAllocation ?? t.statAllocation
  const legacyDamagePoints = (fixed?.DAMAGE ?? 0) + (own.DAMAGE ?? 0)
  // Та же надбавка за прежние процентные очки, что в applyUpgradeModifiers.
  const damageWithLegacyPoints = (base: number) => base + Math.max(legacyDamagePoints, Math.round(base * 0.04 * legacyDamagePoints))
  const damage = t.type === 'WEAPON' ? {
    min: damageWithLegacyPoints(t.minDamage ?? 0) + perDamage * ((fixed?.MIN_DAMAGE ?? 0) + (own.MIN_DAMAGE ?? 0)),
    max: damageWithLegacyPoints(t.maxDamage ?? 0) + perDamage * ((fixed?.MAX_DAMAGE ?? 0) + (own.MAX_DAMAGE ?? 0)),
  } : null
  const inverted = !!damage && damage.min > damage.max
  const [bonuses, setBonuses] = useState<ItemBonuses>(() => ({ ...emptyBonuses(), ...(item.bonuses ?? {}) }))
  const budget = item.budget ?? t.statBudget
  const perPoint = item.percentPerPoint ?? 5
  // Очки прочности — старые записи: в полях их нет, но бюджет они занимают.
  const spent = sum(own) + sum(bonuses.stats as Numbers) + sum(bonuses.mastery as Numbers) + sum(bonuses.minusMastery as Numbers)
    + sum(bonuses.charms as Numbers) + sum(bonuses.minusCharms as Numbers)
  const left = budget - spent
  const damagePoints = (own.MIN_DAMAGE ?? 0) + (own.MAX_DAMAGE ?? 0)
  // Обучение (Дима 26.11): одно очко давало пистолету 0–1,75 HP. Кнопка кладёт
  // все свободные очки в урон: 40% в минимум, остальное в максимум.
  const fillDamage = () => {
    const total = damagePoints + Math.max(0, left)
    const min = Math.floor(total * 0.4)
    setOwn(prev => ({ ...prev, MIN_DAMAGE: min, MAX_DAMAGE: total - min }))
  }
  const refresh = () => {
    void qc.invalidateQueries({ queryKey: ['inventory'] })
    void qc.invalidateQueries({ queryKey: ['character'] })
  }
  const save = useMutation({
    mutationFn: () => inventoryApi.configure(item.id, own as Partial<Record<ItemStatKey, number>>, bonuses),
    onSuccess: () => { refresh(); onMessage('success', 'Вещь настроена'); onClose() },
    onError: err => onMessage('error', err instanceof ApiError ? err.message : 'Не сохранилось'),
  })
  const levelUp = useMutation({
    mutationFn: () => inventoryApi.levelUp(item.id),
    onSuccess: result => { refresh(); onMessage('success', `Уровень вещи: ${result.namedLevel}. Очков стало больше`); onClose() },
    onError: err => onMessage('error', err instanceof ApiError ? err.message : 'Не получилось'),
  })
  const set = <G extends keyof ItemBonuses>(group: G, key: string) => (value: number) =>
    setBonuses(prev => ({ ...prev, [group]: { ...prev[group], [key]: value } }))
  const offer = item.levelUp
  const busy = disabled || save.isPending || levelUp.isPending
  const percentField = (group: 'mastery' | 'minusMastery' | 'charms' | 'minusCharms', key: string, label: string) => {
    const value = (bonuses[group] as Numbers)[key] ?? 0
    return <PercentField key={key} label={label} points={value} perPoint={perPoint} disabled={busy} onChange={set(group, key)} />
  }

  return (
    <Dialog title={t.name} onClose={onClose}>
      <div className="inv-setup__top">
        <img src={instanceImage(item)} alt="" width={64} height={64} />
        <div>
          <div className={'inv-setup__count' + (left < 0 ? ' is-over' : '')} role="status">
            Заполнено <b>{spent}</b> из <b>{budget}</b> · осталось <b>{left}</b>
          </div>
          <small>Статы вписываются очками, обереги и мастерства процентами: {perPoint}% = 1 очко. Стат можно увести в минус, очки это не возвращает.</small>
          {item.canSetIcon && <ItemIconPicker itemId={item.id} label={item.iconVersion ? 'Сменить картинку' : 'Загрузить картинку'} />}
        </div>
      </div>

      <div className="inv-setup__groups">
        {ownStats.length > 0 && <Section title="Сама вещь">
          {ownStats.map(([key, label, hint]) => <Field key={key} label={label} hint={key === 'MIN_DAMAGE' || key === 'MAX_DAMAGE' ? `+${formatItemHp(perDamage)} к урону за очко` : key === 'ARMOR' ? `+${formatArmor(item.armorPerPoint ?? 5)} защиты` : hint} min={0} disabled={busy} value={own[key] ?? 0}
            onChange={value => setOwn(prev => ({ ...prev, [key]: value }))} />)}
          {tutorial && damage && !damagePoints && <button type="button" className="btn btn-sm" disabled={busy || left <= 0}
            data-tutorial-focus="fill-damage" onClick={fillDamage}>Все очки в урон</button>}
          {/* Урок брони (Дима 02.12): статы в вещь — одной кнопкой в выносливость, больше здоровья. */}
          {tutorial && !damage && spent === 0 && <button type="button" className="btn btn-sm" disabled={busy || left <= 0}
            data-tutorial-focus="fill-stats" onClick={() => set('stats', 'end')(left)}>Все очки в выносливость</button>}
          {damage && <div className={'inv-setup__damage' + (inverted ? ' is-over' : '')}>
            {((t.minDamage ?? 0) > 0 || (t.maxDamage ?? 0) > 0) && <div>Базовый урон оружия <b>{itemDamageRange(t.minDamage ?? 0, t.maxDamage ?? 0)}</b></div>}
            <div>Урон оружия с этим раскладом <b>{itemDamageRange(damage.min, damage.max)}</b></div>
            {inverted && <small>Минимум выше максимума. Перераспределите очки урона.</small>}
          </div>}
        </Section>}
        <Section title="Статы">
          {STAT_LABELS.map(([key, label]) => <Field key={key} label={label} min={-budget} disabled={busy} value={bonuses.stats[key] ?? 0} onChange={set('stats', key)} />)}
        </Section>
        <Section title="Мастерства, %">
          {MASTERY_LABELS.map(([key, label]) => percentField('mastery', key, label))}
        </Section>
        <Section title="Минус мастерства, %">
          {MASTERY_LABELS.map(([key, label]) => percentField('minusMastery', key, `${label} [противнику]`))}
        </Section>
        <Section title="Обереги, %">
          {CHARM_LABELS.map(([key, label]) => percentField('charms', key, label))}
        </Section>
        <Section title="Минус обереги, %">
          {CHARM_LABELS.map(([key, label]) => percentField('minusCharms', key, `${label} [противнику]`))}
        </Section>
      </div>

      <footer className="inv-setup__foot">
        {offer && (item.namedLevel ?? 0) < offer.maxLevel && (
          <button type="button" className="btn btn-sm" disabled={busy}
            onClick={async () => { if (await askConfirm(`Поднять уровень вещи за ${offer.priceUsd.toLocaleString('ru')} $? Добавится ${offer.points} очков.`)) levelUp.mutate() }}>
            {levelUp.isPending ? 'Поднимаем…' : `Уровень ${(item.namedLevel ?? 0) + 1}: +${offer.points} очков за ${offer.priceUsd.toLocaleString('ru')} $`}
          </button>
        )}
        <button type="button" className="btn btn-primary" disabled={busy || left < 0 || inverted}
          data-tutorial-focus={tutorial && (damage ? damagePoints > 0 : spent > 0) ? 'save' : undefined}
          title={left < 0 ? `Лишних очков: ${-left}` : inverted ? 'Мин. урон выше макс.' : undefined} onClick={() => save.mutate()}>
          {save.isPending ? 'Сохраняем…' : 'Сохранить'}
        </button>
      </footer>
    </Dialog>
  )
}

const pct = (share = 0) => `${Math.round(share * 1000) / 10}%`
const minusPct = (share = 0) => (share > 0 ? `−${pct(share)}` : '0%')

function Totals({ rows }: { rows: [key: string, label: string, value: string][] }) {
  return <dl className="inv-setup__totals">{rows.map(([key, label, value]) => <div key={key}><dt>{label}</dt><dd>{value}</dd></div>)}</dl>
}

/** Итог всего надетого: статы персонажа с прибавками, мастерства и обереги. */
export function GearSummaryDialog({ char, onClose }: { char: Character; onClose: () => void }) {
  const gear = char.gear
  return (
    <Dialog title="Итог комплекта" onClose={onClose}>
      <div className="inv-setup__groups">
        <Section title="Статы">
          <Totals rows={STAT_LABELS.map(([key, label]) => {
            const base = char.stats?.[key] ?? 0
            const plus = gear?.stats[key] ?? 0
            return [key, label, plus ? `${base + plus} (${plus > 0 ? '+' : '−'}${Math.abs(plus)})` : String(base)]
          })} />
        </Section>
        <Section title="Мастерства">
          <Totals rows={MASTERY_LABELS.map(([key, label]) => [key, label, pct(gear?.mastery?.[key])])} />
        </Section>
        <Section title="Минус мастерства">
          <Totals rows={MASTERY_LABELS.map(([key, label]) => [key, `${label} [противнику]`, minusPct(gear?.minusMastery?.[key])])} />
        </Section>
        <Section title="Обереги">
          <Totals rows={CHARM_LABELS.map(([key, label]) => [key, label, pct(gear?.[key])])} />
        </Section>
        <Section title="Минус обереги">
          <Totals rows={CHARM_LABELS.map(([key, label]) => [key, `${label} [противнику]`, minusPct(gear?.minus?.[key])])} />
        </Section>
      </div>
    </Dialog>
  )
}
