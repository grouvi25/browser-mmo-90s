// =============================================================
// Карта территорий — шесть районов города как объект владения.
//
// Главное на экране не бонус, а ПРИЧИНА ОТКАЗА. Проверок у заявки восемь,
// и игрок обязан понимать, чего именно не хватает, не заглядывая в
// документацию. Причину считает сервер, клиент только показывает её
// словами: любое расхождение выглядело бы как сломанная кнопка.
// =============================================================
import { askConfirm } from '../../widgets/ask-text/ask-text'
import { useState } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { Link, useNavigate } from 'react-router-dom'
import { Flag, LogOut, Swords, ShieldCheck, Clock, Users } from 'lucide-react'
import {
  territoriesApi, type TerritoryRow, type ClaimBlockedReason,
} from '../../shared/api/strategy.api'
import { fmt, remaining, Skeleton, Fault, Empty, Note } from '../stage3/stage3-ui'
import { useMyClan } from '../stage3/use-my-clan'
import { charactersApi } from '../../shared/api/characters.api'

/** Причина отказа — словами. Требование раздела «Что появится в интерфейсе». */
const BLOCKED: Record<ClaimBlockedReason, string> = {
  NO_CLAN: 'вы не в бригаде',
  NO_PERMISSION: 'нет права на военные операции',
  PROTECTED: 'район под защитой после захвата',
  CONTESTED: 'на район уже подана заявка',
  LIMIT_REACHED: 'у бригады уже предел районов',
  NOT_ENOUGH_AUTHORITY: 'не хватает авторитета',
  // №276: игрок не знал, сколько нужно. Взнос — claimFee из balance.config.
  NOT_ENOUGH_MONEY: 'в общаке меньше 10 000 ₽, а взнос за заявку 10 000 ₽ (пополнить: Бригада → Общак)',
  CLAN_COOLDOWN: 'бригада подавала заявку меньше суток назад',
  ALLY_OWNED: 'район у союзной бригады',
}

const STATUS_TEXT: Record<TerritoryRow['status'], string> = {
  NEUTRAL: 'ничей',
  CONTROLLED: 'под контролем',
  CONTESTED: 'подана заявка',
  UNDER_ATTACK: 'идёт бой',
  PROTECTED: 'под защитой',
}

export function TerritoryMapSection() {
  const qc = useQueryClient()
  const [msg, setMsg] = useState('')
  const [bad, setBad] = useState(false)
  const [openCode, setOpenCode] = useState('')


  const query = useQuery({
    queryKey: ['territories'],
    queryFn: territoriesApi.list,
    refetchInterval: 30_000,
  })
  // Заявка — как налёт на дом (правка заказчика 28.10): главарь или бригадир
  // подаёт её одной кнопкой и сам встаёт в нападение, остальные записываются
  // в нападение и в оборону сами на карточке заявки. Состав никто не выбирает.
  const clan = useMyClan()
  const me = useQuery({ queryKey: ['character', 'me'], queryFn: () => charactersApi.getMe(), retry: false })
  const navigate = useNavigate()

  const finish = (text: string) => {
    setBad(false); setMsg(text)
    void qc.invalidateQueries({ queryKey: ['territories'] })
  }
  const fail = (e: Error) => { setBad(true); setMsg(e.message) }

  // После подачи уводим на карточку заявки: там видно обе стороны и отсчёт
  // до боя. Оставлять человека на карте значило бы прятать то, ради чего
  // он платил взнос.
  const claim = useMutation({
    mutationFn: ({ code, roster }: { code: string; roster: string[] }) =>
      territoriesApi.claim(code, roster),
    onSuccess: (result, vars) => {
      finish('Заявка подана. Бой назначен — зовите своих записываться в нападение.')
      navigate(`/territories/${vars.code}/claims/${result.claim.id}`)
    },
    onError: fail,
  })

  const leave = useMutation({
    mutationFn: territoriesApi.leave,
    onSuccess: () => finish('Район оставлен. Содержание за него больше не списывается.'),
    onError: fail,
  })

  if (query.isLoading) return <Skeleton rows={6} />
  if (query.isError) return <Fault retry={() => query.refetch()} />

  const items = query.data?.items ?? []
  const upkeep = query.data?.upkeepPerDay ?? 0
  const busy = claim.isPending || leave.isPending
  if (items.length === 0) {
    return <Empty title="Районов нет" hint="Карта районов ещё не заполнена сидом." />
  }

  return (
    <>
      <Note text={msg} kind={bad ? 'bad' : 'ok'} />

      <p className="s4-lead">
        Шесть районов города. Район даёт бригаде бонус и берётся боем, до пяти на пять на обычном поле.
        {upkeep > 0 && <> Содержание района {fmt(upkeep)} ₽ в сутки, его платит общак. Не хватает денег, копится долг: сначала отключается бонус, потом район уходит.</>}
      </p>

      <div className="s4-map">
        {items.map(territory => {
          const mine = territory.owner !== null
          const own = !!territory.owner && territory.owner.clanId === clan.clan?.id
          const open = openCode === territory.code
          const blocked = territory.myClan.blockedReason
          return (
            <article
              key={territory.code}
              className={`s4-district s4-district--${territory.status.toLowerCase()}`}
            >
              <header>
                <h3>{territory.name}</h3>
                <span className="s4-district__status">{STATUS_TEXT[territory.status]}</span>
              </header>

              <dl className="s4-district__facts">
                <div>
                  <dt>Владелец</dt>
                  <dd>{mine ? territory.owner!.name : '—'}</dd>
                </div>
                <div>
                  <dt>Бонус</dt>
                  {/* Строка приходит с сервера готовой: иначе клиент повторял
                      бы таблицу бонусов и расходился с ней при первой правке. */}
                  <dd>{territory.bonus.text}</dd>
                </div>
                <div>
                  <dt>Объектов в районе</dt>
                  <dd>{territory.objectCount}</dd>
                </div>
                {territory.protectedUntil && (
                  <div>
                    <dt><Clock size={12} /> Защита до</dt>
                    <dd>{remaining(territory.protectedUntil)}</dd>
                  </div>
                )}
              </dl>

              {territory.activeClaim && (
                <p className="s4-district__claim">
                  <Swords size={13} /> Заявка от [{territory.activeClaim.attackerTag}],
                  бой через {remaining(territory.activeClaim.battleStartsAt)}
                  {' · '}
                  <Link to={`/territories/${territory.code}/claims/${territory.activeClaim.id}`}>
                    кто идёт
                  </Link>
                </p>
              )}

              <div className="s4-district__actions">
                {!own && <button
                  type="button"
                  disabled={!territory.myClan.canClaim || busy || !me.data}
                  onClick={async () => {
                    if (await askConfirm(`Подать заявку на «${territory.name}»? Взнос 10 000 ₽ из общака не возвращается.${upkeep > 0 ? ` Если район станет вашим, общак будет платить за него ${fmt(upkeep)} ₽ в сутки.` : ''} Вы встанете в нападение, остальные запишутся сами.`)) {
                      claim.mutate({ code: territory.code, roster: [me.data!.id] })
                    }
                  }}
                >
                  <Flag size={13} /> Подать заявку
                </button>}
                {/* Оборона своего района — запись на карточке заявки, как на налёт. */}
                {own && territory.activeClaim && (
                  <Link className="btn" to={`/territories/${territory.code}/claims/${territory.activeClaim.id}`}>
                    <Swords size={13} /> В оборону
                  </Link>
                )}
                {own && clan.can('WAR') && !territory.activeClaim && (
                  <button
                    type="button"
                    disabled={busy}
                    onClick={async () => {
                      if (await askConfirm(`Оставить «${territory.name}»? Район станет ничьим, бонус пропадёт, платить за него больше не нужно. Взнос за заявку не вернётся, накопленный долг бригады останется.`)) {
                        leave.mutate(territory.code)
                      }
                    }}
                  >
                    <LogOut size={13} /> Оставить район
                  </button>
                )}
                <button type="button" className="s4-ghost" onClick={() => setOpenCode(open ? '' : territory.code)}>
                  {open ? 'Свернуть' : 'Подробнее'}
                </button>
              </div>


              {/* Почему нельзя — словами и всегда, а не тултипом на
                  выключенной кнопке: игрок должен понимать без наведения. */}
              {blocked && !own && (
                <p className="s4-district__blocked">Нельзя: {BLOCKED[blocked]}</p>
              )}

              {open && <DistrictDetails code={territory.code} />}
            </article>
          )
        })}
      </div>
    </>
  )
}

/** Подробности района: объекты внутри и последние события. */
function DistrictDetails({ code }: { code: string }) {
  const card = useQuery({ queryKey: ['territory', code], queryFn: () => territoriesApi.card(code) })
  if (card.isLoading) return <Skeleton rows={2} />
  if (card.isError) return <Fault retry={() => card.refetch()} />
  const data = card.data
  if (!data) return null

  return (
    <div className="s4-district__details">
      {data.upkeep && (
        <p className="s4-upkeep">
          <ShieldCheck size={13} /> Содержание {fmt(data.upkeep.perDay)} ₽/сутки
          {data.upkeep.debt > 0 && <> · долг {fmt(data.upkeep.debt)} ₽</>}
          {data.upkeep.bonusSuspended && <strong> · бонус отключён за долг</strong>}
        </p>
      )}

      {/* Списки читаем через запасной пустой массив: тип ответа объявлен
          на фронте вручную и ничем не проверяется, а отсутствие одного
          необязательного поля роняло весь раздел — так и случилось с
          history, которую ручка не отдавала. */}
      <h4><Users size={12} /> Объекты района</h4>
      {(data.objects ?? []).length === 0
        ? <p className="s4-muted">В районе нет объектов.</p>
        : (
          <ul className="s4-list">
            {(data.objects ?? []).map(object => (
              <li key={object.id}>
                <span>{object.name}</span>
                <span className="s4-muted">
                  {object.ownerTag ? `[${object.ownerTag}]` : 'государственный'}
                  {object.status === 'DAMAGED' && ' · повреждён'}
                </span>
              </li>
            ))}
          </ul>
        )}

      {(data.history ?? []).length > 0 && (
        <>
          <h4>Последние события</h4>
          <ul className="s4-list s4-list--log">
            {(data.history ?? []).map((row, index) => (
              <li key={index}>
                <span className="s4-muted">{new Date(row.at).toLocaleString('ru-RU')}</span>
                <span>{row.event} · [{row.clanTag}]</span>
              </li>
            ))}
          </ul>
        </>
      )}
    </div>
  )
}
