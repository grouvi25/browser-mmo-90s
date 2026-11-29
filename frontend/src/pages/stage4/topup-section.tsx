// =============================================================
// Пополнение счёта (Дима 29.11: «на чёрном рынке надо сделать вкладку
// для оплаты»). Доллары за рубли картой или СБП через Т-Банк: игрок
// выбирает пакет, платит на странице банка, банк возвращает его сюда.
// Доллары зачисляет сервер по подписанному уведомлению банка.
// =============================================================
import { useEffect } from 'react'
import { useSearchParams } from 'react-router-dom'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { paymentsApi, rub, type PaymentStatus } from '../../shared/api/payments.api'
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
              <div className="dollars__packs">
                {offer.data.packs.map(pack => (
                  <button key={pack.dollars} type="button" className="btn dollars__pack" disabled={start.isPending} onClick={() => start.mutate(pack.dollars)}>
                    <b>{fmt(pack.dollars)} $</b>
                    <span>{rub(pack.amountKopecks)}</span>
                    {!!pack.discountPercent && <em className="dollars__discount">скидка {pack.discountPercent}%</em>}
                  </button>
                ))}
              </div>
              <p className="s4-muted">От 50 000 $ цена по договорённости, напишите в поддержку.</p>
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
