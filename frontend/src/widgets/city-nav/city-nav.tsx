import { useMoscowTime } from '../../shared/lib/moscow-time'
import { useEffect, useRef, useState, type ReactNode } from 'react'
import { useNavigate, useLocation } from 'react-router-dom'
import { openProfile } from '../../shared/lib/profile-link'
import { useQuery, useQueryClient } from '@tanstack/react-query'

import { MENU } from '../../shared/lib/layout-map'
import { FitText, MIN_SQUEEZE, type StageBox } from '../../shared/lib/stage'
import { useAuth } from '../../app/providers/auth-provider'
import { authApi } from '../../shared/api/auth.api'
import { charactersApi } from '../../shared/api/characters.api'
import { useUnreadAnnouncements } from '../../shared/lib/unread-announcements'

interface StageTab {
  key: string
  label: string
  to: string
}

/** Keeps the visual centre stable while only compressing labels that need it. */
function FittedNavLabel({ children }: { children: ReactNode }) {
  const shellRef = useRef<HTMLSpanElement>(null)
  const textRef = useRef<HTMLSpanElement>(null)
  const [scale, setScale] = useState(1)

  useEffect(() => {
    const shell = shellRef.current
    const text = textRef.current
    if (!shell || !text) return

    const measure = () => {
      // Доступна ширина контента, то есть без собственных полей подписи.
      // Раньше здесь стояло фиксированное «минус 14» под абсолютную
      // раскладку; с полями в потоке оно поджимало текст на ровном месте.
      const style = getComputedStyle(shell)
      const padding = parseFloat(style.paddingLeft) + parseFloat(style.paddingRight)
      const available = Math.max(0, shell.clientWidth - padding)
      const natural = text.scrollWidth
      setScale(natural > 0 ? Math.min(1, available / natural) : 1)
    }

    measure()
    const observer = new ResizeObserver(measure)
    observer.observe(shell)
    if (document.fonts?.ready) void document.fonts.ready.then(measure)
    return () => observer.disconnect()
  }, [children])

  return (
    <span ref={shellRef} className="stage-nav__label">
      <span
        ref={textRef}
        className="stage-nav__label-text"
        style={{ transform: `scaleX(${scale})` }}
      >
        {children}
      </span>
    </span>
  )
}

/** Frame and label share one grid cell, so neither can drift from the other. */
function FramedTabs({
  tabs, box, gap, fontSize, activeKey, onSelect, variant,
}: {
  tabs: readonly StageTab[]
  box: StageBox
  gap: number
  fontSize: number
  activeKey: string
  onSelect: (tab: StageTab) => void
  /** Ряд комнат в макете залит белым, ряд районов — прозрачный. */
  variant?: 'rooms'
}) {
  return (
    <nav
      className={'stage-nav' + (variant ? ' stage-nav--' + variant : '')}
      style={{
        left: box.x,
        top: box.y,
        width: box.w,
        height: box.h,
        gap,
      }}
    >
      {tabs.map(tab => {
        const locked = tab.to.startsWith('/soon/')
        return (
          <button
            type="button"
            key={tab.key}
            className={'stage-nav__button t-sign'
              + (locked ? ' is-locked' : '')
              + (activeKey === tab.key ? ' is-active' : '')}
            style={{ fontSize }}
            onClick={() => onSelect(tab)}
            title={locked ? 'Откроется на следующих этапах' : tab.label}
            data-stage-nav={tab.key}
          >
            <span className="stage-nav__frame" aria-hidden="true" />
            <FittedNavLabel>{tab.label}</FittedNavLabel>
          </button>
        )
      })}
    </nav>
  )
}

/** Наличные в шапке: рубли и слева от них доллары. Тот же запрос, что у
 *  карточки персонажа, поэтому суммы и в шапке, и в «личном деле»
 *  обновляются одним ответом сервера. */
function NavMoney({ currency }: { currency: 'rub' | 'usd' }) {
  const { data: char } = useQuery({
    queryKey: ['character', 'me'],
    queryFn: () => charactersApi.getMe(),
    retry: false,
    refetchInterval: 30_000,
  })
  const textRef = useRef<HTMLSpanElement>(null)
  const [squeeze, setSqueeze] = useState(1)
  const [fontScale, setFontScale] = useState(1)
  const cell = currency === 'usd' ? MENU.navDollars : MENU.navMoney
  const money = char ? (currency === 'usd' ? char.dollars ?? 0 : char.money).toLocaleString('ru') : ''

  // Сумма — единственная надпись шапки, длину которой задаёт не макет, а
  // игрок. Пока помещается в свою ячейку, кегль макетный; переросла —
  // подгоняется по тому же правилу, что и надписи макета в FitText:
  // сперва лёгкое сжатие, а глубже MIN_SQUEEZE остаток берётся кеглем,
  // иначе крупный баланс превращался бы в нечитаемую гармошку.
  useEffect(() => {
    const text = textRef.current
    if (!text) return
    const measure = () => {
      const prevTransform = text.style.transform
      const prevFont = text.style.fontSize
      text.style.transform = 'none'
      text.style.fontSize = `${MENU.navFontSize}px`
      const natural = text.offsetWidth
      text.style.transform = prevTransform
      text.style.fontSize = prevFont
      if (natural <= 0) return
      const fit = Math.min(1, cell.w / natural)
      if (fit >= MIN_SQUEEZE) { setSqueeze(fit); setFontScale(1) }
      else { setSqueeze(MIN_SQUEEZE); setFontScale(fit / MIN_SQUEEZE) }
    }
    measure()
    if (document.fonts?.ready) void document.fonts.ready.then(measure)
  }, [money, cell.w])

  if (!char) return null
  return (
    <div
      className="t-sign stage-money"
      style={{
        left: cell.x, top: cell.y, width: cell.w,
        fontSize: MENU.navFontSize,
        // Тот же сдвиг, что у пунктов меню: они рисуются через FitText
        // с MENU.navDy, и без него сумма садилась на четыре пикселя ниже.
        transform: `translateY(${MENU.navDy}px)`,
      }}
      title={currency === 'usd' ? `Доллары: ${money} $` : `Наличные: ${money} рублей`}
    >
      <span
        ref={textRef}
        className="stage-money__text"
        style={{ fontSize: MENU.navFontSize * fontScale, transform: `scaleX(${squeeze})` }}
      >
        <span className="stage-money__sum">{money}</span>
        <span className="stage-money__cur">{currency === 'usd' ? '$' : '₽'}</span>
      </span>
    </div>
  )
}

function NavClock() {
  const time = useMoscowTime()
  const cell = MENU.navClock
  return (
    <div className="t-sign stage-money stage-clock"
      style={{ left: cell.x, top: cell.y, width: cell.w, fontSize: MENU.navFontSize, transform: `translateY(${MENU.navDy}px)` }}
      title="Время города (Москва)">
      <span className="stage-money__text"><span className="stage-money__cur">мск</span> <span className="stage-money__sum">{time}</span></span>
    </div>
  )
}

export function TopNav() {
  const navigate = useNavigate()
  const location = useLocation()
  const qc = useQueryClient()
  const { signOut } = useAuth()
  // Отметка «новое»: администрация что-то опубликовала, игрок ещё не читал.
  const unread: Record<string, boolean> = {
    news: useUnreadAnnouncements('NEWS'),
    updates: useUnreadAnnouncements('PATCH'),
  }

  const handleLogout = async () => {
    try { await authApi.logout() } catch { /* Сессия могла истечь, выходим всё равно. */ }
    signOut()
    navigate('/login')
  }

  const go = (to: string) => {
    if (to === '/') { void qc.invalidateQueries(); navigate('/') }
    // Личное дело — новой вкладкой (Дима 01.12).
    else if (to === '/profile') openProfile(navigate)
    else navigate(to)
  }

  return (
    <>
      {MENU.nav.map(n => (
        <FitText
          key={n.key}
          x={n.x} y={n.y} w={n.w} size={MENU.navFontSize} dy={MENU.navDy}
          as="button"
          className={'t-sign stage-link'
            + (!n.action && location.pathname === n.to ? ' is-active' : '')
            + (unread[n.key] ? ' has-unread' : '')}
          onClick={() => go(n.to)}
          title={unread[n.key] ? n.label + ' — есть новое' : n.label}
        >
          {n.label}
        </FitText>
      ))}
      <FitText
        x={MENU.navExit.x} y={MENU.navExit.y} w={MENU.navExit.w}
        size={MENU.navFontSize} dy={MENU.navDy}
        as="button"
        className="t-sign stage-link stage-link--exit"
        onClick={handleLogout}
        title="Выйти из игры"
      >
        {MENU.navExit.label}
      </FitText>
      <NavClock />
      <NavMoney currency="usd" />
      <NavMoney currency="rub" />
    </>
  )
}

/** Какой район подсветить для текущего адреса. Порядок важен: более
 *  длинные пути проверяются раньше коротких, иначе /shops/private
 *  поймается на /shop. */
// Раньше сюда приходил pathname вместе с query: страница работы была
// комнатой сразу двух районов, и различить входы можно было только
// пометкой /work?from=agriculture. Аграрного района больше нет,
// спецслучай ушёл вместе с ним, и функция работает с чистым путём.
export function districtKey(path: string) {
  // Посадочная района называет его прямо — самый надёжный случай, поэтому
  // проверяется первым. Все остальные ветки разбирают адреса комнат.
  const landing = /^\/district\/([a-z]+)/.exec(path)
  if (landing) return landing[1]
  if (path === '/' || ['/inventory', '/wallet', '/skills', '/stats', '/battles/history', '/clans', '/premium', '/hospital', '/clinic', '/outskirts'].some(x => path.startsWith(x))) return 'center'
  if (['/industrial', '/work', '/dump', '/resources', '/objects', '/recipes', '/farm', '/plants', '/agriculture']
    .some(x => path.startsWith(x))) return 'industrial'
  if (['/garages', '/upgrades', '/repair'].some(x => path.startsWith(x))) return 'garages'
  if (['/market', '/shops/private', '/shop', '/bars'].some(x => path.startsWith(x))) return 'market'
  if (path.startsWith('/pvp') || path.startsWith('/territories')) return 'suburb'
  if (['/station', '/soon/logistics', '/soon/storage'].some(x => path.startsWith(x))) return 'station'
  return ''
}

export function DistrictTabs() {
  const navigate = useNavigate()
  const location = useLocation()
  const exact = MENU.districts.find(tab => tab.to === location.pathname)?.key
  const activeKey = districtKey(location.pathname + location.search) || exact || ''

  return (
    <FramedTabs
      tabs={MENU.districts}
      box={MENU.districtStrip}
      gap={MENU.districtGap}
      fontSize={MENU.navFontSize}
      activeKey={activeKey}
      onSelect={tab => navigate(tab.to)}
    />
  )
}

export function BottomTabs() {
  const navigate = useNavigate()
  const location = useLocation()
  const key = districtKey(location.pathname + location.search)
  const tabs = MENU.rooms[key]
  if (!tabs?.length) return null
  // Сначала точное совпадение с query — иначе «Колхозы» не подсветятся
  // никогда, их адрес отличается от пути только пометкой района.
  const activeKey = tabs.find(tab => tab.to === location.pathname + location.search)?.key
    ?? tabs.find(tab => tab.to === location.pathname)?.key ?? ''

  return (
    <FramedTabs
      tabs={tabs}
      variant="rooms"
      box={MENU.bottomStrip}
      gap={MENU.bottomGap}
      fontSize={MENU.bottomFontSize}
      activeKey={activeKey}
      onSelect={tab => navigate(tab.to)}
    />
  )
}
