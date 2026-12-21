// =============================================================
// Свалка (Caesar №215, 03.12): картинка Валерия, четыре кучи — кнопки.
// Нажал на кучу — порылся: сырьё этой кучи или изредка сломанная вещь.
// Раскладка куч снята из PSD «Лока Свалка» (сцена 2499.5 × 1395).
// =============================================================
import { useEffect, useState } from 'react'
import { Link } from 'react-router-dom'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { dumpApi, type DumpDigResult, type DumpStatus } from '../../shared/api/dump.api'
import { ViewportPanel } from '../../shared/ui/viewport-panel'
import { SCENES } from '../../shared/ui/sprite'
import heapBag from './assets/heap-1.webp'
import heapJunk from './assets/heap-2.webp'
import heapBuild from './assets/heap-3.webp'
import heapMetal from './assets/heap-4.webp'
import './dump.css'

const STAGE = { w: 2499.5, h: 1395 }
/** Кучи по слоям PSD: x, y, ширина, высота в координатах сцены. */
const HEAPS: Record<string, { src: string; x: number; y: number; w: number; h: number }> = {
  bag:   { src: heapBag,   x: 31,   y: 1076.5, w: 393,   h: 301.5 },
  junk:  { src: heapJunk,  x: 1207, y: 906.5,  w: 342.5, h: 247 },
  build: { src: heapBuild, x: 1839, y: 1067,   w: 431.5, h: 311 },
  metal: { src: heapMetal, x: 544,  y: 734,    w: 374.5, h: 264.5 },
}
const pct = (value: number, of: number) => `${(value / of) * 100}%`

function useNow(active: boolean) {
  const [now, setNow] = useState(() => Date.now())
  useEffect(() => {
    if (!active) return
    setNow(Date.now())
    const timer = window.setInterval(() => setNow(Date.now()), 1000)
    return () => window.clearInterval(timer)
  }, [active])
  return now
}

const rub = (value: number) => `${value.toLocaleString('ru-RU')} ₽`
const daysWord = (n: number) => {
  const tail = n % 100
  if (tail >= 11 && tail <= 14) return 'дней'
  return ['дней', 'день', 'дня', 'дня', 'дня', 'дней', 'дней', 'дней', 'дней', 'дней'][n % 10]
}

/** Серия (Дима 05.12): дни подряд со всей нормой и ближайшая премия. */
function Streak({ streak }: { streak: DumpStatus['streak'] }) {
  if (!streak.steps.length) return null
  return (
    <p className="dump__line dump__streak">
      <span>Серия: <b>{streak.days}</b> {daysWord(streak.days)} подряд со всей нормой</span>
      {streak.next && (
        <span className="dump__muted">
          {streak.next.left === 1 && !streak.todayFull
            ? <>Добей норму сегодня: премия {rub(streak.next.rub)}</>
            : <>До премии {rub(streak.next.rub)}: ещё {streak.next.left} {daysWord(streak.next.left)}</>}
        </span>
      )}
    </p>
  )
}

const mmss = (ms: number) => {
  const sec = Math.max(0, Math.ceil(ms / 1000))
  return `${Math.floor(sec / 60)}:${String(sec % 60).padStart(2, '0')}`
}

function Found({ result }: { result: DumpDigResult }) {
  const { found, profession } = result
  return (
    <div className="dump__found" role="status">
      {found.kind === 'ITEM'
        ? <>Нашёл сломанную вещь: <b>{found.name}</b>, прочность {found.durability} из {found.durabilityMax}. Лежит на <Link to="/inventory">Складе</Link>, починить можно в <Link to="/repair">Мастерской</Link>.</>
        : <>Нашёл: <b>{found.name}{found.amount > 1 ? ` ×${found.amount}` : ''}</b>. Лежит на <Link to="/resources">Складе</Link>.</>}
      {profession?.levelUp && <> Мусорщик теперь {profession.level}-го уровня.</>}
      {result.streak && (result.streak.reward > 0
        ? <> Норма дня выполнена, {result.streak.days}-й день подряд: премия <b>{rub(result.streak.reward)}</b>.</>
        : <> Норма дня выполнена, {result.streak.days}-й день подряд.</>)}
    </div>
  )
}

function Odds({ status }: { status: DumpStatus }) {
  return (
    <details className="dump__odds">
      <summary>Что лежит в кучах</summary>
      <div className="dump__odds-grid">
        {status.heaps.map(heap => (
          <section key={heap.key}>
            <h3>{heap.name}</h3>
            <ul>
              {heap.loot.map(row => (
                <li key={row.code}>
                  <span>{row.name}{row.max > 1 ? ` ${row.min}–${row.max}` : ''}</span>
                  <span className="dump__chance">{String(row.chance).replace('.', ',')}%</span>
                </li>
              ))}
            </ul>
          </section>
        ))}
      </div>
      <p className="dump__muted">В любой куче изредка попадается сломанная вещь: {String(status.brokenChance).replace('.', ',')}%.</p>
      {status.streak.steps.length > 0 && (
        <p className="dump__muted">
          Премия за дни подряд со всей нормой: {status.streak.steps.map(step => `${step.days} ${daysWord(step.days)} ${rub(step.rub)}`).join(', ')}.
        </p>
      )}
    </details>
  )
}

export function DumpPage() {
  const qc = useQueryClient()
  const status = useQuery({ queryKey: ['dump'], queryFn: dumpApi.status, refetchInterval: 60_000 })
  const [result, setResult] = useState<DumpDigResult | null>(null)
  const [digging, setDigging] = useState<string | null>(null)
  const dig = useMutation({
    mutationFn: dumpApi.dig,
    onMutate: heap => setDigging(heap),
    onSuccess: data => {
      setResult(data)
      void qc.invalidateQueries({ queryKey: ['dump'] })
      void qc.invalidateQueries({ queryKey: ['resources'] })
      void qc.invalidateQueries({ queryKey: ['inventory'] })
      // Премия за серию приходит рублями: деньги в шапке должны обновиться сразу.
      if (data.streak?.reward) void qc.invalidateQueries({ queryKey: ['character', 'me'] })
    },
    onSettled: () => setDigging(null),
  })
  const data = status.data
  const readyAt = data?.readyAt ? Date.parse(data.readyAt) : 0
  const now = useNow(readyAt > Date.now())
  const waiting = readyAt > now
  const spent = !!data && data.left <= 0
  const blocked = !data || spent || waiting || dig.isPending
  const names = new Map(data?.heaps.map(heap => [heap.key, heap.name]))
  const reason = spent ? 'На сегодня нарылся' : waiting ? `Копать снова через ${mmss(readyAt - now)}` : undefined

  const short = result ? (result.found.kind === 'ITEM' ? `${result.found.name} (сломана)` : `${result.found.name}${result.found.amount > 1 ? ` ×${result.found.amount}` : ''}`) : null
  const overlay = (
    <div className="dump-heaps">
      {data && (
        <div className="dump-hud" aria-live="polite">
          <span>Раскопок: <b>{data.left}</b> из {data.perDay}</span>
          <span className="dump__muted">{dig.isPending ? 'Роется…' : spent ? 'На сегодня всё' : waiting ? `Снова через ${mmss(readyAt - now)}` : 'Жми на кучу'}</span>
          {short && <span className="dump-hud__found">Нашёл: <b>{short}</b></span>}
        </div>
      )}
      {Object.entries(HEAPS).map(([key, heap]) => {
        const name = names.get(key) ?? 'Куча'
        return (
          <button key={key} type="button"
            className={'dump-heap' + (digging === key ? ' is-digging' : '')}
            style={{ left: pct(heap.x, STAGE.w), top: pct(heap.y, STAGE.h), width: pct(heap.w, STAGE.w), height: pct(heap.h, STAGE.h) }}
            disabled={blocked} aria-busy={digging === key || undefined}
            aria-label={`Порыться: ${name}`} title={reason ?? `Порыться: ${name}`}
            data-tutorial-focus={key === 'metal' ? 'dump-heap' : undefined}
            onClick={() => dig.mutate(key)}>
            <img src={heap.src} alt="" draggable={false} />
          </button>
        )
      })}
    </div>
  )

  return (
    <ViewportPanel title="Свалка" subtitle="Порыться в кучах" scene={SCENES.dump} overlay={overlay}>
      <div className="dump">
        {status.isPending && <p role="status">Сторож ищет ключи…</p>}
        {status.isError && (
          <div className="alert alert-error" role="alert">
            {status.error.message}{' '}
            <button type="button" className="btn btn-sm" onClick={() => status.refetch()}>Повторить</button>
          </div>
        )}
        {data && (
          <>
            <p className="dump__line">
              <span>Раскопок сегодня: <b>{data.left}</b> из {data.perDay}</span>
              <span className="dump__muted" aria-live="polite">
                {dig.isPending ? 'Роется…' : reason ?? 'Нажми на кучу, чтобы порыться'}
              </span>
            </p>
            <Streak streak={data.streak} />
            {dig.isError && <div className="alert alert-error" role="alert">{dig.error.message}</div>}
            {result && <Found result={result} />}
            <p className="dump__muted">
              {data.scavenger
                ? <>Мусорщик {data.scavenger.level}-го уровня. Профессия даёт +{data.bonusScavenger} раскопки в день, их число от уровня не растёт. С каждым уровнем чаще попадаются вещи: сейчас {String(data.brokenChance).replace('.', ',')}%.</>
                : <>Профессия «Мусорщик» в <Link to="/school">Училище</Link>: +{data.bonusScavenger} раскопки в день, и с каждым её уровнем чаще попадаются вещи.</>}
            </p>
            <Odds status={data} />
            {data.recent.length > 0 && (
              <details className="dump__odds">
                <summary>Последние находки</summary>
                <ul className="dump__recent">
                  {data.recent.map(row => (
                    <li key={row.at + row.code}>
                      <span>{row.name}{row.amount > 1 ? ` ×${row.amount}` : ''}{row.kind === 'ITEM' ? ' (сломана)' : ''}</span>
                      <span className="dump__muted">{names.get(row.heap) ?? row.heap}, {new Date(row.at).toLocaleTimeString('ru-RU', { timeZone: 'Europe/Moscow', hour: '2-digit', minute: '2-digit' })}</span>
                    </li>
                  ))}
                </ul>
              </details>
            )}
          </>
        )}
      </div>
    </ViewportPanel>
  )
}
