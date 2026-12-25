import { useEffect } from 'react'
import { useLocation, useNavigate } from 'react-router-dom'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { activeTabKey, locationMenu, type LocationTab } from '../../shared/lib/location-menus'
import { ApiError } from '../../shared/api/client'
import { housingApi } from '../../shared/api/housing.api'
import { charactersApi } from '../../shared/api/characters.api'
import { ticketsApi } from '../../shared/api/tickets.api'
import { supportApi } from '../../shared/api/support.api'
import { LOCATION_HINTS, LOCATION_LEVELS, levelGateApplies } from '../../shared/lib/location-levels'
import { DESKTOP_INSTALLER, downloadDesktop, offerDesktop } from '../../shared/lib/desktop-app'
import { ANTHEM, stopAnthem, toggleAnthem, useAnthem, type AnthemState } from '../../shared/lib/anthem'

const within = (path: string, prefix: string) => path === prefix || path.startsWith(prefix + '/')

const ANTHEM_LABEL: Record<AnthemState, string> = {
  off: 'Гимн', loading: 'Гимн загружается', playing: 'Выключить гимн', error: 'Гимн: повторить',
}

/** Нижняя полоса: в Центре — локации города, в локации — ЦЕНТР и её разделы. */
export function LocationTabs() {
  const { pathname, search } = useLocation()
  const navigate = useNavigate()
  const qc = useQueryClient()
  const menu = locationMenu(pathname, search)
  // Вышел из дома туннелем — пока он на том месте, внизу «В дом» (правка
  // заказчика 22.10). Пришёл туда не из дома — вкладки нет.
  const exit = useQuery({ queryKey: ['housing', 'exit', pathname], queryFn: housingApi.exit, enabled: menu.key !== 'center', staleTime: 15_000, retry: false })
  const back = useMutation({
    mutationFn: housingApi.returnHome,
    onSuccess: r => { void qc.invalidateQueries({ queryKey: ['housing'] }); navigate(r.to) },
  })
  // Ушёл на другой экран — прошлый отказ к нему не относится.
  const { reset: forgetBack } = back
  useEffect(() => forgetBack(), [pathname, forgetBack])
  // Отказ сервера (не тот туннель, бой) показываем его словами, сбой — своими.
  const backError = !back.isError ? null
    : back.error instanceof ApiError && back.error.status === 409 ? back.error.message
    : 'Не получилось вернуться в дом. Проверьте связь и нажмите ещё раз.'
  const homeTab: LocationTab | null = exit.data?.via && exit.data.area.some(prefix => within(pathname, prefix))
    ? { key: 'home', label: 'В дом', to: '/housing/home' }
    : null
  const desktopTab: LocationTab | null = menu.key === 'center' && offerDesktop
    ? { key: 'desktop', label: 'Скачать для ПК', to: DESKTOP_INSTALLER }
    : null
  // Гимн включают в Центре, а выключить можно там, где игрок оказался.
  // В бою этой полосы нет, поэтому с уходом из города музыка замолкает.
  const anthem = useAnthem()
  useEffect(() => stopAnthem, [])
  const anthemTab: LocationTab | null = menu.key === 'center' || anthem !== 'off'
    ? { key: 'anthem', label: ANTHEM_LABEL[anthem], to: '' }
    : null
  const tabs = [...menu.tabs, ...(homeTab ? [homeTab] : []), ...(desktopTab ? [desktopTab] : []), ...(anthemTab ? [anthemTab] : [])]
  const active = activeTabKey(menu.tabs, pathname, search)
  const me = useQuery({ queryKey: ['character', 'me'], queryFn: charactersApi.getMe, staleTime: 30_000 })
  const level = me.data?.battleLevel ?? 1
  // Ответ поддержки — отметка на кнопке «Поддержка» (правка 29.10).
  const support = useQuery({ queryKey: ['support', 'unread'], queryFn: supportApi.unread, enabled: menu.key === 'center', refetchInterval: 60_000, retry: false })
  const supportNew = support.data?.count ?? 0
  // Билетик дня (Caesar №215): пока не стёрт — отметка на «Чёрном рынке» и на вкладке.
  const tickets = useQuery({ queryKey: ['tickets'], queryFn: ticketsApi.status, enabled: menu.key === 'center' || menu.key === 'black-market', staleTime: 60_000, retry: false })
  const ticketsLeft = tickets.data?.left ?? 0
  const badge = (key: string) => (key === 'support' && supportNew > 0) || ((key === 'black-market' || key === 'ticket') && ticketsLeft > 0)
  const gated = levelGateApplies(me.data)
  const lockOf = (key: string) => gated && menu.key === 'center' && (LOCATION_LEVELS[key]?.level ?? 0) > level ? LOCATION_LEVELS[key].level : null
  const hintOf = (key: string) => {
    if (key === 'anthem') return `«${ANTHEM.title}», прислал ${ANTHEM.sentBy}`
    if (menu.key !== 'center') return undefined
    const lock = lockOf(key)
    const hint = LOCATION_HINTS[key]
    return lock ? `Откроется с ${lock}-го боевого уровня. ${hint ?? ''}`.trim() : hint
  }
  // В пригороде вкладок нет: пустая рамка под картой не нужна.
  if (tabs.length === 0) return null
  return <nav className={'city-locations' + (menu.key === 'center' ? '' : ' city-locations--place')}
    aria-label={menu.key === 'center' ? 'Локации Центра' : 'Разделы локации'}>
    {tabs.map(item => {
      const lock = lockOf(item.key)
      return <button type="button" key={item.key}
        data-stage-nav={item.key} aria-current={active === item.key ? 'page' : undefined}
        className={(active === item.key || (item === anthemTab && anthem === 'playing') ? 'is-active' : '') + (badge(item.key) ? ' has-unread' : '') + (item.key === 'center' && menu.key !== 'center' ? ' is-center' : '') + (lock ? ' is-locked' : '')}
        title={item.key === 'support' && supportNew > 0 ? 'Поддержка ответила' : badge(item.key) ? 'Билетик дня ждёт' : hintOf(item.key)} aria-disabled={lock ? true : undefined}
        aria-pressed={item === anthemTab ? anthem === 'playing' : undefined}
        disabled={item === homeTab && back.isPending}
        onClick={() => lock ? undefined : item === homeTab ? back.mutate() : item === desktopTab ? downloadDesktop() : item === anthemTab ? void toggleAnthem() : navigate(item.to)}>
        {item.label}{lock ? <small className="city-locations__lock"> · с {lock} ур.</small> : null}
        {item.key === 'support' && supportNew > 0 ? <small className="city-locations__new"> · {supportNew}</small> : null}
        {item.key === 'black-market' && ticketsLeft > 0 ? <small className="city-locations__new"> · билетик</small> : null}</button>
    })}
    {backError && <p className="city-locations__error" role="alert">{backError}</p>}
  </nav>
}
