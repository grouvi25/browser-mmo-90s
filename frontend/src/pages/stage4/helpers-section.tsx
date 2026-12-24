// =============================================================
// Помощники.
//
// Помощник — второй работник под управлением игрока. Работает на 60% от
// смены игрока того же уровня и упирается в свой потолок профессии: два
// помощника дают ровно нижнюю границу дохода владельца объекта, поэтому
// нанимать живых людей остаётся выгоднее.
//
// Без подписки помощник остаётся в профиле, но не работает. Экран это
// показывает прямо, а не прячет кнопку.
// =============================================================
import { askConfirm } from '../../widgets/ask-text/ask-text'
import { useEffect, useState } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { UserPlus, Hammer, Moon, Trash2 } from 'lucide-react'
import { helpersApi, type Helper, type HelperObject } from '../../shared/api/strategy.api'
import { fmt, remaining, Skeleton, Fault, Empty, Note } from '../stage3/stage3-ui'
import { CombatHelperFacts } from './combat-helper-facts'

export function HelpersSection() {
  const qc = useQueryClient()
  const [name, setName] = useState('')
  const [pickedProfession, setProfession] = useState('')
  const [msg, setMsg] = useState('')
  const [bad, setBad] = useState(false)

  const [kind, setKind] = useState<'WORK' | 'COMBAT'>('WORK')
  const query = useQuery({ queryKey: ['helpers'], queryFn: helpersApi.list, refetchInterval: 30_000 })
  // Список считает сервер, чтобы экран и мутация не разошлись.
  const objects = useQuery({ queryKey: ['helpers', 'objects'], queryFn: helpersApi.objects })

  const done = (text: string) => {
    setBad(false); setMsg(text)
    void qc.invalidateQueries({ queryKey: ['helpers'] })
    void qc.invalidateQueries({ queryKey: ['character'] })
  }
  const fail = (e: Error) => { setBad(true); setMsg(e.message) }

  // Список профессий даёт сервер: новая профессия появляется здесь сама.
  const professions = query.data?.professions ?? []
  const profession = professions.some(row => row.code === pickedProfession) ? pickedProfession : professions[0]?.code ?? ''

  const hire = useMutation({
    mutationFn: () => helpersApi.hire(name, profession, kind),
    onSuccess: () => { setName(''); done('Помощник нанят') },
    onError: fail,
  })
  const renew = useMutation({ mutationFn: helpersApi.renew, onSuccess: r => done(`Аренда оплачена до ${new Date(r.rentPaidUntil).toLocaleDateString('ru')}`), onError: fail })
  const dismiss = useMutation({ mutationFn: helpersApi.dismiss, onSuccess: () => done('Помощник уволен, его прогресс потерян'), onError: fail })
  // Правка заказчика 21.10: двое — боевой и рабочий или два рабочих.
  const hasCombat = (query.data?.items ?? []).some(h => h.kind === 'COMBAT')
  const work = useMutation({
    mutationFn: ({ id, objectId }: { id: string; objectId: string }) => helpersApi.work(id, objectId),
    onSuccess: () => done('Помощник вышел на смену'),
  })
  const claim = useMutation({
    mutationFn: helpersApi.claim,
    onSuccess: result => done(`Смена закрыта: ${fmt(result.salary)} ₽`),
    onError: fail,
  })

  if (query.isLoading) return <Skeleton rows={3} />
  if (query.isError) return <Fault retry={() => query.refetch()} />

  const data = query.data
  const items = data?.items ?? []
  const slots = data?.slots ?? { used: 0, total: 0 }
  const noSubscription = slots.total === 0
  const busy = hire.isPending || renew.isPending || dismiss.isPending || work.isPending || claim.isPending

  return (
    <>
      <Note text={msg} kind={bad ? 'bad' : 'ok'} />

      <p className="s4-lead">
        Помощник работает за вас, пока вас нет. Длительность смены указана при выборе работы.
        Он делает 60% от вашей смены и растёт до третьего уровня профессии.
      </p>
      <p className="s4-lead">
        Работает на ваших объектах, объектах бригады и на государственной работе.
        На госработу ему нужен ваш инструмент, каждая смена тратит одно использование.
        {data?.dailyShiftCap != null && <> Норма для каждого рабочего помощника — {data.dailyShiftCap} смен в сутки. Лимит обновляется в 03:00 МСК. Смена учитывается по времени начала.</>}
      </p>

      <div className="s4-summary">
        <div className="s4-stat">
          <span className="s4-stat__label">Слотов занято</span>
          <b>{slots.used} из {slots.total}</b>
        </div>
      </div>

      {noSubscription && (
        <p className="s4-note-box">
          Помощники работают только при активной подписке. Уже нанятые
          остаются в профиле и ждут — увольнять их не нужно.
        </p>
      )}

      {slots.used < slots.total && (
        <form
          className="s4-hire"
          onSubmit={event => { event.preventDefault(); if (name.trim().length >= 2) hire.mutate() }}
        >
          <input
            value={name}
            onChange={event => setName(event.target.value)}
            placeholder="Имя помощника"
            maxLength={24}
            aria-label="Имя помощника"
          />
          <select value={kind} onChange={event => setKind(event.target.value as 'WORK' | 'COMBAT')} aria-label="Вид помощника">
            <option value="WORK">Рабочий</option>
            <option value="COMBAT" disabled={hasCombat}>Боевой{hasCombat ? ' (уже есть)' : ''}</option>
          </select>
          {kind === 'WORK' && (
            <select value={profession} onChange={event => setProfession(event.target.value)} aria-label="Профессия">
              {professions.map(item => <option key={item.code} value={item.code}>{item.name}</option>)}
            </select>
          )}
          <button type="submit" disabled={busy || name.trim().length < 2}>
            <UserPlus size={13} /> Нанять{data?.hirePrice ? ` · ${fmt(data.hirePrice.amount)} ${data.hirePrice.currency === 'RUB' ? `₽ за ${data.hirePrice.days} дней` : '$'}` : ''}
          </button>
          {/* №91: профессию потом не сменить, а наём при увольнении не возвращается. */}
          <p className="s4-muted">Первый помощник — аренда {fmt(2000)} ₽ каждые 30 дней, списывается сама; не хватит денег — он уснёт, пока аренду не оплатят. Второй — 100 $ разово. Профессию потом не сменить. При увольнении деньги за наём не возвращаются, даже если помощник не вышел ни на одну смену.</p>
        </form>
      )}

      {items.length === 0
        ? <Empty title="Помощников нет" hint="Двое: боевой и рабочий или два рабочих (два боевых нельзя). При увольнении прогресс рабочего теряется, а деньги за наём не возвращаются, даже если он не вышел ни на одну смену: профессию выбирайте внимательно." />
        : (
          <ul className="s4-helpers">
            {items.map(helper => (
              <HelperCard
                key={helper.id}
                helper={helper}
                busy={busy}
                objects={objects.data?.items ?? []}
                workError={work.error && work.variables?.id === helper.id
                  ? { objectId: work.variables.objectId, message: work.error.message }
                  : undefined}
                onWork={objectId => { setMsg(''); work.mutate({ id: helper.id, objectId }) }}
                onClaim={() => claim.mutate(helper.id)}
                onRenew={() => renew.mutate(helper.id)}
                onDismiss={() => dismiss.mutate(helper.id)}
                onTacticError={fail}
              />
            ))}
          </ul>
        )}
    </>
  )
}

function HelperCard({
  helper, busy, objects, workError, onWork, onClaim, onRenew, onDismiss, onTacticError,
}: {
  helper: Helper
  busy: boolean
  objects: HelperObject[]
  workError?: { objectId: string; message: string }
  onWork: (objectId: string) => void
  onClaim: () => void
  onRenew: () => void
  onDismiss: () => void
  onTacticError: (e: Error) => void
}) {
  // Показываем только те объекты, куда помощник в принципе пройдёт: профессия
  // совпадает с требованием объекта, и уровня хватает.
  const suitable = objects.filter(object =>
    object.requiredProfessionCode === helper.professionCode && object.requiredProfessionLevel <= helper.professionLevel)
  // Выбор не запоминаем с первой отрисовки: список объектов приходит позже,
  // и пустой выбор держал «На смену» серой до перезагрузки (правка 28.10).
  const [picked, setObjectId] = useState('')
  const objectId = suitable.some(object => object.id === picked) ? picked : suitable[0]?.id ?? ''
  const shift = helper.activeShift
  // Часы для таймера: смена кончилась — «Забрать» включается сразу, без ожидания опроса.
  const [now, setNow] = useState(() => Date.now())
  // Норма на сегодня выбрана: тикаем до обнуления (№110).
  const capped = helper.dailyShiftCap != null && (helper.shiftsToday ?? 0) >= helper.dailyShiftCap
  useEffect(() => {
    if (!shift && !capped) return
    const timer = window.setInterval(() => setNow(Date.now()), shift ? 1000 : 30_000)
    return () => window.clearInterval(timer)
  }, [shift, capped])
  const ready = shift && new Date(shift.endsAt).getTime() <= now
  const shiftPlace = shift ? objects.find(object => object.id === shift.productionObjectId) : undefined
  const dormant = helper.status === 'DORMANT'

  return (
    <li className={`s4-helper ${dormant ? 's4-helper--dormant' : ''}`}>
      <div className="s4-helper__head">
        <b>{helper.name}</b>
        {dormant && <span className="s4-muted"><Moon size={12} /> {helper.sleepReason === 'rent' ? 'спит: аренда не оплачена' : helper.sleepReason === 'admin' ? 'спит' : 'спит без подписки'}</span>}
      </div>

      {helper.rent && <HelperRent rent={helper.rent} busy={busy} onRenew={onRenew} />}

      {helper.kind === 'COMBAT' ? (
        <CombatHelperFacts helper={helper} disabled={dormant} onError={onTacticError} />
      ) : <>
      <dl className="s4-helper__facts">
        <div><dt>Профессия</dt><dd>{helper.professionName ?? helper.professionCode}</dd></div>
        <div>
          <dt>Уровень</dt>
          <dd>{helper.professionLevel} из {helper.skillCap}{helper.professionExpNext != null && <> · опыт {helper.professionExp.toLocaleString('ru')} / {helper.professionExpNext.toLocaleString('ru')}</>}</dd>
        </div>
        {helper.dailyShiftCap != null && <div>
          <dt>Смен сегодня</dt>
          <dd>{helper.shiftsToday ?? 0} из {helper.dailyShiftCap} · {capped && helper.shiftsResetAt ? `новые через ${remaining(helper.shiftsResetAt, now)} (в 3:00 МСК)` : `осталось ${Math.max(0, helper.dailyShiftCap - (helper.shiftsToday ?? 0))}`}</dd>
        </div>}
      </dl>

      {shift ? (
        <div className="s4-helper__shift">
          <span><Hammer size={12} /> На смене{shiftPlace ? ` · ${shiftPlace.name}${shiftPlace.producesName ? ` (${shiftPlace.producesName})` : ''}` : ''} · {ready ? 'готово' : remaining(shift.endsAt, now)}</span>
          <button type="button" disabled={busy || !ready} onClick={onClaim}>Забрать смену</button>
        </div>
      ) : (
        <div className="s4-helper__shift">
          <select
            value={objectId}
            onChange={event => setObjectId(event.target.value)}
            disabled={dormant || suitable.length === 0}
            aria-label={`Объект для ${helper.name}`}
          >
            {suitable.length === 0
              ? <option value="">нет работы под эту профессию и уровень</option>
              : suitable.map(object => (
                <option key={object.id} value={object.id}>
                  {object.name}{object.producesName ? ` (${object.producesName})` : ''}{object.shiftDurationMinutes != null ? ` · ${object.shiftDurationMinutes} мин` : ''}{object.salary ? ` · ${fmt(object.salary)} ₽` : ''}{object.requiredToolName ? ` · ${object.requiredToolName}` : ''}
                </option>
              ))}
          </select>
          <button type="button" disabled={busy || dormant || !objectId} onClick={() => onWork(objectId)}>
            На смену
          </button>
        </div>
      )}
      {/* №294: без пояснения отсутствие серебра и золота в списке принимали за ошибку. */}
      {helper.professionCode === 'metallurgist' && <p className="s4-muted s4-helper__limit">
        Серебряную и золотую руду добываете только вы сами, по лицензии на драгметаллы. Помощник туда не выходит.
      </p>}
      {!shift && workError?.objectId === objectId && <Note kind="bad" text={workError.message} />}

      </>}

      <button
        type="button"
        className="s4-ghost s4-helper__dismiss"
        disabled={busy || !!shift}
        onClick={async () => { if (await askConfirm(`Уволить ${helper.name}? Весь его прогресс пропадёт: новый помощник начнёт с нуля.`)) onDismiss() }}
        title={shift ? 'Сначала закройте смену' : 'Уволить'}
      >
        <Trash2 size={12} /> Уволить
      </button>
    </li>
  )
}

/**
 * Аренда первого помощника (Дима 15.11): дата следующего списания и кнопка
 * «Продлить». Продлить можно, когда до конца оплаченного меньше 30 дней.
 */
function HelperRent({ rent, busy, onRenew }: { rent: NonNullable<Helper['rent']>; busy: boolean; onRenew: () => void }) {
  const until = rent.paidUntil ? new Date(rent.paidUntil) : null
  const expired = !until || until.getTime() <= Date.now()
  const canRenew = expired || until.getTime() - Date.now() <= rent.days * 24 * 3_600_000
  return (
    <div className="s4-helper__rent">
      <span>
        {expired
          ? <>Аренда не оплачена: {fmt(rent.priceRub)} ₽ за {rent.days} дней</>
          : <>Аренда оплачена до {until.toLocaleDateString('ru')}, следующее списание {fmt(rent.priceRub)} ₽</>}
      </span>
      <button type="button" disabled={busy || !canRenew} onClick={onRenew}
        title={canRenew ? undefined : 'Вперёд можно оплатить не больше двух сроков'}>
        Продлить · {fmt(rent.priceRub)} ₽
      </button>
    </div>
  )
}
