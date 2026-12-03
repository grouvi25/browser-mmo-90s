// =============================================================
// Билетик дня (Caesar №215, 03.12): «моментальный бумажный самостирающийся
// билетик, 1 без подписки, 2 с подпиской, призы с честным рандомом».
// Шансы всех призов — на экране, а не в справке.
// =============================================================
import { useState } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { ticketsApi, prizeText, type TicketRow } from '../../shared/api/tickets.api'
import { ApiError } from '../../shared/api/client'
import { Skeleton, Fault } from '../stage3/stage3-ui'

export function TicketSection() {
  const qc = useQueryClient()
  const status = useQuery({ queryKey: ['tickets'], queryFn: ticketsApi.status })
  const [won, setWon] = useState<TicketRow | null>(null)
  const scratch = useMutation({
    mutationFn: ticketsApi.scratch,
    onSuccess: result => {
      setWon(result.ticket)
      for (const key of ['tickets', 'character', 'dollars', 'premium']) void qc.invalidateQueries({ queryKey: [key] })
    },
  })

  if (status.isLoading) return <Skeleton rows={4} />
  if (status.isError || !status.data) return <Fault retry={() => status.refetch()} />
  const data = status.data
  const next = new Date(data.nextAt).toLocaleString('ru-RU', { timeZone: 'Europe/Moscow', day: 'numeric', month: 'long', hour: '2-digit', minute: '2-digit' })

  return (
    <section className="ticket">
      <p className="s4-lead">
        Каждый день — {data.perDay === 1 ? 'один билетик' : `${data.perDay} билетика`}
        {data.premium ? ' (с подпиской)' : `, с подпиской — ${data.perDayPremium}`}. Сотри и забери приз.
      </p>

      <div className={'ticket__card' + (won ? ' is-open' : '')} aria-live="polite">
        {won
          ? <><span className="ticket__label">Выигрыш</span><b className="ticket__prize">{prizeText(won)}</b><small>уже у тебя</small></>
          : data.left > 0
            ? <><span className="ticket__label">Билетик дня</span><b className="ticket__cover">░░░░░░░░</b><small>осталось сегодня: {data.left}</small></>
            : <><span className="ticket__label">На сегодня всё</span><small>новые билетики — {next} по Москве</small></>}
      </div>

      <div className="ticket__actions">
        {data.left > 0 && <button type="button" className="btn btn-primary" disabled={scratch.isPending}
          onClick={() => { setWon(null); scratch.mutate() }}>{scratch.isPending ? 'Стираем…' : won ? 'Стереть ещё' : 'Стереть билетик'}</button>}
      </div>
      {scratch.isError && <p className="alert alert-error" role="alert">{scratch.error instanceof ApiError ? scratch.error.message : 'Не получилось'}</p>}

      {data.today.length > 0 && <>
        <h4>Сегодня выпало</h4>
        <ul className="s4-list s4-list--log">
          {data.today.map(row => <li key={row.slot}><span>Билетик {row.slot}</span><b>{prizeText(row)}</b></li>)}
        </ul>
      </>}

      <h4>Шансы</h4>
      {/* Списком, а не таблицей: на телефоне таблица разваливалась на карточки по строке. */}
      <ul className="s4-list ticket__odds">
        {data.odds.map(row => <li key={`${row.kind}-${row.amount}`}><span>{prizeText(row)}</span><b>{row.chance.toLocaleString('ru-RU')}%</b></li>)}
      </ul>
    </section>
  )
}
