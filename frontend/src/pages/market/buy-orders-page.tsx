// =============================================================
// Скупка (Дима 23.11, 27.11): заявки покупателей на ресурсы.
// Покупатель ставит цену за штуку и количество, деньги уходят в резерв.
// Продавцы сдают по заявке частями и получают оплату сразу.
// =============================================================
import { useRef, useState } from 'react'
import { Link } from 'react-router-dom'
import { ProfileLink } from '../../shared/lib/profile-link'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { marketApi, type BuyOrderView } from '../../shared/api/market.api'
import { ApiError } from '../../shared/api/client'

const rub = (value: number) => `${value.toLocaleString('ru')} ₽`
const MAX_TOTAL = 1_000_000
const STATUS: Record<BuyOrderView['status'], string> = {
  ACTIVE: 'Идёт', FILLED: 'Собрана', CANCELLED: 'Снята', EXPIRED: 'Срок вышел',
}

function useRefresh() {
  const qc = useQueryClient()
  return () => {
    for (const key of ['market', 'resources', 'character', 'wallet']) void qc.invalidateQueries({ queryKey: [key] })
  }
}

/** Сдать по заявке: количество не больше остатка и своего свободного на складе. */
function FillEditor({ order, onDone }: { order: BuyOrderView; onDone: (text: string) => void }) {
  const [open, setOpen] = useState(false)
  const [amount, setAmount] = useState(order.canSell)
  // Один ключ на попытку: обрыв связи и повтор не сдадут дважды.
  const key = useRef<string | null>(null)
  const good = Number.isInteger(amount) && amount >= 1 && amount <= order.canSell
  const fill = useMutation({
    mutationFn: () => {
      key.current ??= crypto.randomUUID()
      return marketApi.fillBuyOrder(order.id, amount, order.revision, key.current)
    },
    onSuccess: result => {
      key.current = null
      setOpen(false)
      onDone(`Сдано: ${result.what} ×${result.amount}, на руки ${rub(result.payout)} после налога`)
    },
    onError: error => { if (error instanceof ApiError && error.status < 500) key.current = null },
  })
  if (order.canSell < 1) return <span className="text-dim">Нет на складе</span>
  if (!open) return <button type="button" className="btn btn-sm btn-gold" onClick={() => { setAmount(order.canSell); fill.reset(); setOpen(true) }}>Сдать</button>
  return <form className="market-edit" onSubmit={event => { event.preventDefault(); if (good && !fill.isPending) fill.mutate() }}>
    <input aria-label="Сколько сдать" type="number" min={1} max={order.canSell} step={1} value={amount || ''} autoFocus
      disabled={fill.isPending} onChange={event => { fill.reset(); key.current = null; setAmount(Math.floor(Number(event.target.value))) }} />
    {good && <span>{rub(amount * order.unitPrice)}</span>}
    {fill.isError && <span role="alert">{key.current ? 'Связь прервалась. Нажмите ещё раз, чтобы узнать результат.' : fill.error.message}</span>}
    <button className="btn btn-sm btn-primary" type="submit" disabled={!good || fill.isPending}>{fill.isPending ? 'Сдаём…' : 'Подтвердить'}</button>
    <button className="btn btn-sm" type="button" disabled={fill.isPending} onClick={() => setOpen(false)}>Отмена</button>
  </form>
}

function ResourceName({ order }: { order: BuyOrderView }) {
  return order.resource
    ? <Link to={`/recipes?product=${encodeURIComponent(order.resource.code)}`} title="Откуда берётся и куда идёт">{order.resource.name}</Link>
    : <>Неизвестно</>
}

export function BuyOrdersPage() {
  const refresh = useRefresh()
  const [message, setMessage] = useState('')
  const [resourceId, setResourceId] = useState('')
  const [amount, setAmount] = useState(10)
  const [price, setPrice] = useState(10)
  const [filter, setFilter] = useState('')
  const board = useQuery({ queryKey: ['market', 'buy-orders'], queryFn: marketApi.buyOrders })
  const bounds = useQuery({
    queryKey: ['market', 'bounds', resourceId], queryFn: () => marketApi.priceBounds(resourceId), enabled: !!resourceId, staleTime: 5 * 60_000,
  }).data?.bounds ?? null
  const total = price * amount
  const outOfBounds = !!bounds && !!price && (price < bounds.min || price > bounds.max)
  const create = useMutation({
    mutationFn: () => marketApi.createBuyOrder(resourceId, price, amount),
    onSuccess: () => { setMessage(`Заявка поставлена, в резерве ${rub(total)}`); refresh() },
    onError: (e: Error) => setMessage(e.message),
  })
  const cancel = useMutation({
    mutationFn: marketApi.cancelBuyOrder,
    onSuccess: r => { setMessage(r.refunded ? `Заявка снята, вернулось ${rub(r.refunded)}` : 'Заявка снята'); refresh() },
    onError: (e: Error) => setMessage(e.message),
  })
  const done = (text: string) => { setMessage(text); refresh() }
  const resources = board.data?.resources ?? []
  const orders = (board.data?.orders ?? []).filter(order => !filter || order.resource?.id === filter)
  const mine = board.data?.mine ?? []

  return <div>
    {message && <div className="alert mb8" role="status">{message}</div>}
    <div className="panel">
      <div className="panel-header"><span className="panel-title">Поставить заявку</span></div>
      <div className="panel-body market-form">
        <label className="market-field"><span>Ресурс</span>
          <select value={resourceId} onChange={e => setResourceId(e.target.value)}>
            <option value="">Выберите ресурс</option>
            {resources.map(r => <option key={r.id} value={r.id}>{r.name}</option>)}
          </select></label>
        <label className="market-field"><span>Количество</span>
          <input type="number" min={1} max={10_000} value={amount || ''} onChange={e => setAmount(Math.floor(Number(e.target.value)))} /></label>
        <label className="market-field"><span>Цена за штуку{bounds ? ` (${bounds.min}–${bounds.max} ₽)` : ''}</span>
          <input type="number" min={1} value={price || ''} aria-invalid={outOfBounds || undefined} onChange={e => setPrice(Math.floor(Number(e.target.value)))} /></label>
        <span>В резерв {rub(total)}{total > MAX_TOTAL ? ' · больше 1 000 000 нельзя' : ''}</span>
        <button className="btn btn-primary" disabled={create.isPending || !resourceId || !amount || !price || amount > 10_000 || total > MAX_TOTAL || outOfBounds}
          title={outOfBounds && bounds ? `Цена за штуку от ${bounds.min} до ${bounds.max} ₽` : undefined}
          onClick={() => create.mutate()}>{create.isPending ? 'Ставим…' : 'Поставить'}</button>
      </div>
    </div>

    <div className="panel mb8">
      <div className="panel-body market-form">
        <select aria-label="Какой ресурс скупают" value={filter} onChange={e => setFilter(e.target.value)}>
          <option value="">Все ресурсы</option>
          {resources.filter(r => board.data?.orders.some(o => o.resource?.id === r.id)).map(r => <option key={r.id} value={r.id}>{r.name}</option>)}
        </select>
      </div>
    </div>

    <div className="panel"><div className="panel-body">
      {board.isLoading ? <div className="text-dim">Загрузка…</div> : <>
        <table className="data-table"><thead><tr><th>Ресурс</th><th>Покупатель</th><th>Нужно</th><th>За штуку</th><th>До</th><th /></tr></thead>
          <tbody>{orders.map(order => <tr key={order.id}>
            <td><ResourceName order={order} /></td>
            <td>{order.buyerNickname ? <ProfileLink nickname={order.buyerNickname} /> : '—'}</td>
            <td>{order.remaining} из {order.amountTotal}</td>
            <td>{rub(order.unitPrice)}</td>
            <td>{new Date(order.expiresAt).toLocaleString('ru')}</td>
            <td>{order.mine ? <span className="text-dim">Ваша</span> : <FillEditor key={order.revision} order={order} onDone={done} />}</td>
          </tr>)}</tbody>
        </table>
        {!orders.length && <div className="text-dim">Заявок пока нет.</div>}
      </>}
    </div></div>

    {mine.length > 0 && <div className="panel">
      <div className="panel-header"><span className="panel-title">Мои заявки</span></div>
      <div className="panel-body">
        <table className="data-table"><thead><tr><th>Ресурс</th><th>Собрано</th><th>За штуку</th><th>В резерве</th><th>Статус</th><th /></tr></thead>
          <tbody>{mine.map(order => <tr key={order.id}>
            <td><ResourceName order={order} /></td>
            <td>{order.amountFilled} из {order.amountTotal}</td>
            <td>{rub(order.unitPrice)}</td>
            <td>{order.status === 'ACTIVE' ? rub(order.remaining * order.unitPrice) : '—'}</td>
            <td>{STATUS[order.status]}</td>
            <td>{order.status === 'ACTIVE' && <button className="btn btn-sm" disabled={cancel.isPending} onClick={() => cancel.mutate(order.id)}>Снять</button>}</td>
          </tr>)}</tbody>
        </table>
      </div>
    </div>}
  </div>
}
