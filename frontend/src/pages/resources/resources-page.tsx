import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { governmentPayout, resourcesApi, type ResourceStackView } from '../../shared/api/resources.api'
import { Link } from 'react-router-dom'
import { useEffect, useState } from 'react'
import { barsApi, type BarOffer } from '../../shared/api/bars.api'
import { ApiError } from '../../shared/api/client'
import { LoadError } from '../../shared/ui/load-error'

/**
 * Продажа государству нужным количеством (Дима 01.12: «выставлять количество,
 * а не тыкать по 1 единице»). На кнопке сразу видно, сколько придёт.
 */
function SellControl({ stack, rate, limit, busy, onSell }: {
  stack: ResourceStackView; rate: number; limit: number; busy: boolean; onSell: (amount: number) => void
}) {
  const max = Math.min(stack.availableAmount, limit)
  const [text, setText] = useState('1')
  // Продали часть или ресурс ушёл в залог — поле не держит больше, чем есть.
  useEffect(() => { setText(current => (Number(current) > max ? String(Math.max(1, max)) : current)) }, [max])
  const typed = Math.floor(Number(text))
  const amount = Number.isFinite(typed) && typed >= 1 ? Math.min(typed, max) : 0
  const payout = governmentPayout(amount, stack.template.basePrice, rate)
  const name = stack.template.name
  // Всё в залоге (лот на рынке, сырьё смены) — продавать нечего, «за 0 ₽» только путало.
  if (!max) return <span className="text-dim">всё в залоге</span>
  return <span className="res-sell">
    <input className="res-sell__qty" type="number" inputMode="numeric" min={1} max={max} step={1} value={text}
      disabled={!max || busy} aria-label={`Сколько продать: ${name}`}
      onChange={event => setText(event.target.value)}
      onBlur={() => setText(String(Math.max(1, Math.min(max, amount || 1))))} />
    <button type="button" className="btn btn-sm" disabled={!max || busy || amount === max} onClick={() => setText(String(max))}
      aria-label={`Всё: ${max} шт.`}>Всё</button>
    <button type="button" className="btn btn-sm btn-gold res-sell__go" disabled={!amount || busy} aria-busy={busy}
      onClick={() => onSell(amount)}>Продать за {payout.toLocaleString('ru')} ₽</button>
  </span>
}

export function ResourcesPage() {
  const qc = useQueryClient()
  const stock = useQuery({ queryKey: ['resources'], queryFn: resourcesApi.list })
  const { data, isLoading } = stock
  const [note, setNote] = useState<{ ok: boolean; text: string } | null>(null)
  const sell = useMutation({
    mutationFn: ({ code, amount }: { code: string; amount: number; name: string }) => resourcesApi.sell(code, amount),
    onSuccess: (result, { amount, name }) => {
      setNote({ ok: true, text: `Продано: ${name} ×${amount} за ${result.payout.toLocaleString('ru')} ₽` })
      qc.invalidateQueries({ queryKey: ['resources'] }); qc.invalidateQueries({ queryKey: ['character'] })
    },
    onError: err => setNote({ ok: false, text: err instanceof ApiError ? err.message : 'Не получилось продать' }),
  })
  // №117 (Metallica 15.11): еда и выпивка со склада, как заказ в баре, только без оплаты.
  const bars = useQuery({ queryKey: ['bars'], queryFn: barsApi.list, staleTime: 5 * 60_000 })
  const edible = new Map<string, BarOffer>()
  for (const bar of bars.data?.items ?? []) for (const offer of bar.barOffers) if (offer.resourceCode && !edible.has(offer.resourceCode)) edible.set(offer.resourceCode, offer)
  const eat = useMutation({
    mutationFn: (code: string) => barsApi.eat(code),
    onSuccess: (result, code) => {
      setNote({ ok: true, text: `${edible.get(code)?.name ?? 'Готово'}: здоровье ${result.hpCurrent}` })
      qc.invalidateQueries({ queryKey: ['resources'] }); qc.invalidateQueries({ queryKey: ['character'] })
    },
    onError: err => setNote({ ok: false, text: err instanceof ApiError ? err.message : 'Не получилось' }),
  })
  if (isLoading) return <div className="loading"><span className="spinner" />Загружаем склад…</div>
  return <div className="panel">
    <div className="panel-header"><span className="panel-title">Сырьё</span><span>Общий вес: {stock.isLoadingError ? '—' : data?.totalWeight?.toFixed(2) ?? '0.00'}</span></div>
    <div className="panel-body">
      {note && <p className={note.ok ? 'alert alert-success' : 'alert alert-error'} role="status">{note.text}</p>}
      {stock.isLoadingError ? <LoadError text="Сырьё не загрузилось." query={stock} />
        : !data?.items?.length ? <div className="text-dim">Пока ничего нет.</div> : <table className="data-table">
        <thead><tr><th>Ресурс</th><th>Уровень</th><th>Есть</th><th>В залоге</th><th>Вес</th><th /></tr></thead>
        <tbody>{data.items.map(stack => <tr key={stack.id}>
          <td><Link to={`/recipes?product=${encodeURIComponent(stack.template.code)}`} title="Откуда берётся и куда идёт">{stack.template.name}</Link></td><td>{stack.template.tier}</td><td>{stack.availableAmount}</td><td>{stack.reservedAmount}</td>
          <td>{(stack.amount * stack.template.weight).toFixed(2)}</td>
          <td><span className="res-actions">
            {edible.has(stack.template.code) && <button className="btn btn-sm" disabled={!stack.availableAmount || eat.isPending}
              onClick={() => eat.mutate(stack.template.code)}>{(edible.get(stack.template.code)!.alcoholDegrees > 0) ? 'Выпить' : 'Съесть'}</button>}
            <SellControl stack={stack} rate={data.sellRate ?? 0} limit={data.sellMax ?? 10_000} busy={sell.isPending}
              onSell={amount => { setNote(null); sell.mutate({ code: stack.template.code, amount, name: stack.template.name }) }} />
          </span></td>
        </tr>)}</tbody>
      </table>}
    </div>
  </div>
}
