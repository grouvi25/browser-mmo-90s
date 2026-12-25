import { useState } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { Wallet } from 'lucide-react'
import { clansApi, type ClanMember } from '../../shared/api/clans.api'
import { pageNumbers } from '../../widgets/battle-journal/page-numbers'
import { fmt, Skeleton, Fault, Empty, Note } from './stage3-ui'
import { useMyClan } from './use-my-clan'

/** Общак: пополнение без ограничений, трата — только с причиной и в пределах суточного лимита. */
export function ClanTreasurySection() {
  const qc = useQueryClient()
  const { clan, member, can, isLoading, isError, refetch, hasClan } = useMyClan()
  const [amount, setAmount] = useState(500)
  const [reason, setReason] = useState('')
  const [msg, setMsg] = useState('')
  const [bad, setBad] = useState(false)

  const done = (text: string) => {
    setBad(false)
    setMsg(text)
    void qc.invalidateQueries({ queryKey: ['clan'] })
    void qc.invalidateQueries({ queryKey: ['character'] })
  }
  const fail = (e: Error) => { setBad(true); setMsg(e.message) }

  const deposit = useMutation({ mutationFn: () => clansApi.deposit(amount), onSuccess: () => done('Общак пополнен'), onError: fail })
  const spend = useMutation({ mutationFn: () => clansApi.spend(amount, reason), onSuccess: () => { setReason(''); done('Списано из общака') }, onError: fail })

  if (isLoading) return <Skeleton rows={3} />
  if (isError) return <Fault retry={refetch} />
  if (!hasClan) return <Empty title="Вы не в бригаде" hint="Общак открывается вместе с вступлением в бригаду." />
  if (!clan) return <Skeleton rows={3} />

  return (
    <>
      <div className="clan-ledger">
        <div><span>В общаке</span><b>{fmt(clan.treasury)} ₽</b></div>
        <div><span>Долг по содержанию</span><b className={clan.maintenanceDebt > 0 ? 'bad' : ''}>{fmt(clan.maintenanceDebt)} ₽</b></div>
        <div><span>Содержание</span><b>500 ₽/сутки</b></div>
        <div><span>Статус</span><b>{clan.isFrozen ? 'заморожен' : 'в норме'}</b></div>
        <div><span>Ваш долг перед общаком</span><b className={(member?.treasuryDebt ?? 0) > 0 ? 'bad' : ''}>{fmt(member?.treasuryDebt ?? 0)} ₽</b></div>
      </div>

      {clan.maintenanceDebt > 0 && (
        <p className="s3-hint s3-hint--warn">
          Пополнение сначала гасит долг и только потом ложится в общак.
          При долге от 1 500 ₽ бригада замораживается.
        </p>
      )}

      <Note text={msg} kind={bad ? 'bad' : 'ok'} />

      <section className="treasury-forms">
        <fieldset>
          <legend><Wallet size={14} /> Пополнить</legend>
          <input type="number" min={1} value={amount} aria-label="Сумма" onChange={e => setAmount(Number(e.target.value))} />
          <button onClick={() => deposit.mutate()} disabled={deposit.isPending || !can('TREASURY_PUT')}>
            Внести {fmt(amount)} ₽
          </button>
        </fieldset>

        <fieldset>
          <legend>Потратить</legend>
          {/* Причина обязательна и попадает в журнал: трата без причины — готовый конфликт в бригаде. */}
          <input
            value={reason}
            placeholder="Причина траты"
            aria-label="Причина траты"
            onChange={e => setReason(e.target.value)}
          />
          <button
            onClick={() => spend.mutate()}
            disabled={spend.isPending || !can('TREASURY_SPEND') || reason.trim().length < 3 || clan.isFrozen}
          >
            Списать {fmt(amount)} ₽
          </button>
          {!can('TREASURY_SPEND') && <small className="muted">Ваша роль не может тратить общак.</small>}
        </fieldset>
      </section>

      {/* Как журнал склада: видят главарь и бригадир, остальным запрос не шлём. */}
      {(member?.role?.rank ?? 0) >= 70 && <>
        <Debtors members={clan.members ?? []} />
        <TreasuryLog />
      </>}
    </>
  )
}

/** №295 (Metallica): кто сколько должен бригаде. Долг появляется за реанимацию из общака. */
function Debtors({ members }: { members: ClanMember[] }) {
  const debtors = members.filter(m => (m.treasuryDebt ?? 0) > 0).sort((a, b) => (b.treasuryDebt ?? 0) - (a.treasuryDebt ?? 0))
  return (
    <section className="storage-log" aria-label="Долги перед бригадой">
      <h3>Долги перед бригадой</h3>
      <p className="muted">Долг появляется, когда бригада оплатила бойцу реанимацию. Взнос в общак его гасит.</p>
      {debtors.length === 0 ? <p>Никто не должен.</p> : (
        <div className="s3-scroll">
          <table className="s3-table">
            <thead><tr><th>Кто</th><th>Должен</th></tr></thead>
            <tbody>{debtors.map(m => (
              <tr key={m.id}><td>{m.character?.nickname ?? '—'}</td><td className="log-out">{fmt(m.treasuryDebt ?? 0)} ₽</td></tr>
            ))}</tbody>
          </table>
        </div>
      )}
    </section>
  )
}

/** №295: журнал общака. Сначала взносы — о них и спрашивали; рядом все движения. */
function TreasuryLog() {
  const [depositsOnly, setDepositsOnly] = useState(true)
  const [page, setPage] = useState(1)
  const log = useQuery({ queryKey: ['clan', 'treasury-log', depositsOnly, page], queryFn: () => clansApi.treasuryLog(page, depositsOnly), retry: false, placeholderData: prev => prev })
  const show = (deposits: boolean) => { setDepositsOnly(deposits); setPage(1) }
  return (
    <section className="storage-log" aria-label="Журнал общака">
      <h3>Журнал общака</h3>
      <div className="storage-log__pages">
        <button type="button" aria-pressed={depositsOnly} className={depositsOnly ? 'is-active' : ''} onClick={() => show(true)}>Взносы</button>
        <button type="button" aria-pressed={!depositsOnly} className={depositsOnly ? '' : 'is-active'} onClick={() => show(false)}>Все движения</button>
      </div>
      {log.isLoading && <p role="status">Загрузка…</p>}
      {log.isError && <Fault retry={() => log.refetch()} />}
      {log.data && log.data.items.length === 0 && <p className="muted">{depositsOnly ? 'Взносов пока не было.' : 'Движений пока не было.'}</p>}
      {log.data && log.data.items.length > 0 && (
        <div className="s3-scroll">
          <table className="s3-table">
            <thead><tr><th>Когда</th><th>Кто</th><th>За что</th><th>Сумма</th><th>Стало</th></tr></thead>
            <tbody>
              {log.data.items.map(row => (
                <tr key={row.id}>
                  <td>{new Date(row.at).toLocaleString('ru-RU', { day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' })}</td>
                  <td>{row.nickname}</td>
                  <td>{row.reason}</td>
                  <td className={row.amount > 0 ? 'log-in' : 'log-out'}>{row.amount > 0 ? '+' : '−'}{fmt(Math.abs(row.amount))} ₽</td>
                  <td>{fmt(row.balanceAfter)} ₽</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      {log.data && log.data.pages > 1 && (
        <nav className="storage-log__pages" aria-label="Страницы журнала">
          {pageNumbers(log.data.page, log.data.pages).map((n, i) => n === null
            ? <span key={`gap-${i}`}>…</span>
            : <button key={n} type="button" aria-current={n === log.data.page ? 'page' : undefined}
                className={n === log.data.page ? 'is-active' : ''} onClick={() => setPage(n)}>{n}</button>)}
        </nav>
      )}
    </section>
  )
}
