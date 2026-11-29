// =============================================================
// Пополнение счёта (Дима 29.11: «на чёрном рынке надо сделать вкладку
// для оплаты»). Доллары за рубли картой или СБП через Т-Банк: игрок
// выбирает пакет, платит на странице банка, банк возвращает его сюда.
// Доллары зачисляет сервер по подписанному уведомлению банка.
// =============================================================
import { useEffect, useState } from 'react'
import { useSearchParams } from 'react-router-dom'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { paymentsApi, rub, type PaymentOffer, type PaymentStatus } from '../../shared/api/payments.api'
import { dollarsApi } from '../../shared/api/dollars.api'
import { ApiError } from '../../shared/api/client'
import { fmt } from '../stage3/stage3-ui'

const STATUS: Record<PaymentStatus, string> = {
  NEW: 'Создан', PENDING: 'Ждёт оплаты', CONFIRMED: 'Зачислено', REJECTED: 'Не прошёл', CANCELED: 'Отменён', REFUNDED: 'Возврат',
}

export function TopupSection() {
  const qc = useQueryClient()
  const [params] = useSearchParams()
  const returned = params.get('payment')
  const failed = params.get('failed') === '1'
  const offer = useQuery({ queryKey: ['payments', 'offer'], queryFn: paymentsApi.offer })
  const account = useQuery({ queryKey: ['dollars', 'me'], queryFn: dollarsApi.me })
  const mine = useQuery({
    queryKey: ['payments', 'mine'], queryFn: paymentsApi.mine,
    // Банк подтверждает не мгновенно: пока ждём, спрашиваем каждые 3 секунды.
    refetchInterval: query => (returned && query.state.data?.items.find(p => p.id === returned)?.status === 'PENDING' ? 3_000 : false),
  })
  const start = useMutation({
    mutationFn: (dollars: number) => paymentsApi.start(dollars),
    onSuccess: data => { window.location.href = data.paymentUrl },
  })
  const [amount, setAmount] = useState<number | ''>('')
  const back = returned ? mine.data?.items.find(p => p.id === returned) : undefined
  useEffect(() => { if (back?.status === 'CONFIRMED') void qc.invalidateQueries({ queryKey: ['dollars', 'me'] }) }, [back?.status, qc])

  if (offer.isLoading) return <p className="s4-muted">Загрузка…</p>
  const history = mine.data?.items ?? []

  return (
    <>
      <div className="s4-summary">
        <div className="s4-stat">
          <span className="s4-stat__label">Ваш счёт</span>
          <b>{account.data ? `${fmt(account.data.dollars)} $` : '—'}</b>
        </div>
        {offer.data && (
          <div className="s4-stat">
            <span className="s4-stat__label">Курс</span>
            <b>{rub(offer.data.priceKopecks)} за 1 $</b>
          </div>
        )}
      </div>

      <section className="dollars dollars--buy" aria-label="Пополнить счёт">
        {returned && (failed || back?.status === 'REJECTED' || back?.status === 'CANCELED'
          ? <p className="alert alert-error" role="alert">Оплата не прошла, деньги не списаны. Можно попробовать ещё раз.</p>
          : back?.status === 'CONFIRMED'
            ? <p className="alert alert-success" role="status">Оплата прошла, зачислено {fmt(back.dollars)} $.</p>
            : <p className="alert" role="status">Ждём подтверждение банка, доллары придут в течение минуты.</p>)}
        {!offer.data?.enabled
          ? <p className="s4-muted">Оплата картой скоро появится.</p>
          : <>
              <p className="s4-lead">Оплата на странице Т-Банка. Доллары приходят на счёт сразу после оплаты.</p>
              <BuyForm offer={offer.data} amount={amount} setAmount={setAmount} pending={start.isPending} onPay={dollars => start.mutate(dollars)} />
              {start.isPending && <p className="s4-muted" role="status">Переходим на страницу оплаты банка…</p>}
              {start.isError && <p className="alert alert-error" role="alert">{start.error instanceof ApiError ? start.error.message : 'Не получилось начать оплату'}</p>}
            </>}
      </section>

      {history.length > 0 && (
        <section className="dollars" aria-label="Мои платежи">
          <h4>Мои платежи</h4>
          <table className="data-table">
            <thead><tr><th>Когда</th><th>Доллары</th><th>Сумма</th><th>Статус</th></tr></thead>
            <tbody>{history.map(p => (
              <tr key={p.id}>
                <td>{new Date(p.createdAt).toLocaleString('ru')}</td>
                <td>{fmt(p.dollars)} $</td>
                <td>{rub(p.amountKopecks)}</td>
                <td>{STATUS[p.status]}</td>
              </tr>
            ))}</tbody>
          </table>
        </section>
      )}
    </>
  )
}

/** Игрок сам вводит, сколько долларов купить (Дима 29.11), и сразу видит цену со скидкой. */
function BuyForm({ offer, amount, setAmount, pending, onPay }: {
  offer: PaymentOffer; amount: number | ''; setAmount: (v: number | '') => void; pending: boolean; onPay: (dollars: number) => void
}) {
  const min = offer.minDollars ?? 100
  const max = offer.maxDollars ?? 49_999
  const tiers = offer.discounts ?? []
  const dollars = amount === '' ? 0 : amount
  const percent = tiers.reduce((best, t) => (dollars >= t.from ? Math.max(best, t.percent) : best), 0)
  const full = dollars * offer.priceKopecks
  const total = Math.round(full * (100 - percent) / 100)
  const valid = Number.isInteger(dollars) && dollars >= min && dollars <= max
  const next = tiers.find(t => t.from > dollars)
  return (
    <form className="dollars__buy" onSubmit={e => { e.preventDefault(); if (valid && !pending) onPay(dollars) }}>
      <div className="dollars__fields">
        <label htmlFor="topup-amount">Сколько долларов
          <input id="topup-amount" type="number" inputMode="numeric" min={min} max={max} step={1} value={amount} placeholder={String(min)}
            onChange={e => setAmount(e.target.value ? Math.max(0, Math.floor(Number(e.target.value))) : '')} />
        </label>
        <button className="btn btn-primary" disabled={!valid || pending}>
          {pending ? 'Переходим в банк…' : valid ? `Оплатить ${rub(total)}` : 'Оплатить'}
        </button>
      </div>
      {dollars > 0 && (dollars < min
        ? <p className="s4-muted">Минимум {fmt(min)} $.</p>
        : dollars > max
          ? <p className="s4-muted">От {fmt(max + 1)} $ цена по договорённости, напишите в поддержку.</p>
          : <p className="dollars__total">
              {percent > 0 && <><s>{rub(full)}</s> <em className="dollars__discount">скидка {percent}%</em> </>}
              {next && <span className="s4-muted">от {fmt(next.from)} $ скидка {next.percent}%</span>}
            </p>)}
      {dollars === 0 && tiers.length > 0 && (
        <p className="s4-muted">Скидки: {tiers.map(t => `от ${fmt(t.from)} $ ${t.percent}%`).join(', ')}. От {fmt(max + 1)} $ по договорённости через поддержку.</p>
      )}
    </form>
  )
}
