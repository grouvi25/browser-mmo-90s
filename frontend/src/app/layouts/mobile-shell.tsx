// =============================================================
// Мобильная оболочка города.
//
// Макет заказчика — фиксированная сцена 1550×900: на телефоне она
// ужимается целиком и подписи становятся мельче шести пикселей.
// Поэтому на узких экранах композиция другая — потоковая, — но
// собрана из тех же данных и той же графики: районы и разделы
// берутся из layout-map, карточка персонажа вырезается из общей
// подложки (CardCutout), содержимое разделов рендерится тем же
// ViewportPanel, что и на большом экране.
// =============================================================
import { useMoscowTime } from '../../shared/lib/moscow-time'
import { useEffect, useRef, useState } from 'react'
import { Outlet, useLocation, useNavigate } from 'react-router-dom'
import { openProfile } from '../../shared/lib/profile-link'
import { useQuery, useQueryClient } from '@tanstack/react-query'

import { charactersApi } from '../../shared/api/characters.api'
import { authApi } from '../../shared/api/auth.api'
import { useAuth } from '../providers/auth-provider'
import { MENU } from '../../shared/lib/layout-map'
import { LevelGate } from '../../widgets/level-gate/level-gate'
import { LocationTabs } from '../../widgets/city-nav/location-tabs'
import { MobileChat } from '../../widgets/city-feed/mobile-chat'
import { useTableLabels } from '../../shared/lib/use-table-labels'
import { ErrorBoundary } from '../error-boundary'
import { useUnreadAnnouncements } from '../../shared/lib/unread-announcements'
import { downloadDesktop, offerDesktop } from '../../shared/lib/desktop-app'
import { RUSTORE_APP } from '../../shared/lib/rustore'

type Sheet = 'chat' | 'menu' | null

export function MobileShell() {
  const navigate = useNavigate()
  const location = useLocation()
  const qc = useQueryClient()
  const { signOut } = useAuth()
  const unread: Record<string, boolean> = {
    news: useUnreadAnnouncements('NEWS'),
    updates: useUnreadAnnouncements('PATCH'),
  }
  const [sheet, setSheet] = useState<Sheet>(null)
  const viewRef = useRef<HTMLElement>(null)
  const sheetCloseRef = useRef<HTMLButtonElement>(null)

  const { data: char } = useQuery({
    queryKey: ['character', 'me'],
    queryFn: () => charactersApi.getMe(),
    retry: false,
  })

  // переход между разделами закрывает открытую шторку
  useEffect(() => setSheet(null), [location.pathname])

  useEffect(() => {
    if (!sheet) return
    sheetCloseRef.current?.focus()
    const closeOnEscape = (event: KeyboardEvent) => {
      if (event.key === 'Escape') setSheet(null)
    }
    window.addEventListener('keydown', closeOnEscape)
    return () => window.removeEventListener('keydown', closeOnEscape)
  }, [sheet])

  // подписи колонок для таблиц, свёрнутых в карточки
  useTableLabels(viewRef, true)

  const logout = async () => {
    try { await authApi.logout() } catch { /* сессия могла истечь */ }
    signOut()
    navigate('/login')
  }

  const go = (to: string) => {
    if (to === '/') void qc.invalidateQueries()
    // Личное дело — новой вкладкой (Дима 01.12).
    if (to === '/profile') return openProfile(navigate)
    navigate(to)
  }

  const clock = useMoscowTime()
  return (
    <div className="m-shell">
      <header className="m-top">
        <button type="button" className="m-top__who" onClick={() => openProfile(navigate)}>
          <span className="m-top__nick">{char?.nickname ?? '—'}</span>
          <span className="m-top__stats">
            <b className="stat-num--energy" title="Боевой уровень">{char?.battleLevel ?? 0}</b>
            <b className="stat-num--hp" title="Здоровье">{char?.hpCurrent ?? 0}</b>
          </span>
        </button>
        <span className="m-top__money">{(char?.money ?? 0).toLocaleString('ru')} ₽{char?.dollars ? ` · ${char.dollars.toLocaleString('ru')} $` : ''}</span>
        <button type="button" className="m-top__exit" onClick={logout} title="Выйти из игры">выход</button>
      </header>


      <main className="m-view" ref={viewRef}>
        <ErrorBoundary><LevelGate><Outlet /></LevelGate></ErrorBoundary>
      </main>

      <LocationTabs />

      <nav className="m-tabbar">
        <button type="button" className={'m-tabbar__btn' + (location.pathname === '/' ? ' is-active' : '')}
          onClick={() => go('/')}>Город</button>
        <button type="button" className={'m-tabbar__btn' + (sheet === 'chat' ? ' is-active' : '')}
          onClick={() => setSheet(sheet === 'chat' ? null : 'chat')}>Чат</button>
        <button type="button" className={'m-tabbar__btn' + (sheet === 'menu' ? ' is-active' : '')}
          onClick={() => setSheet(sheet === 'menu' ? null : 'menu')}>Ещё{(unread.news || unread.updates) && <i className="m-unread" aria-label="есть новое" />}</button>
      </nav>

      {sheet && (
        <div
          className="m-sheet"
          role="dialog"
          aria-modal="true"
          aria-label={sheet === 'chat' ? 'Чат и игроки онлайн' : 'Главное меню'}
        >
          <button type="button" className="m-sheet__scrim" aria-label="Закрыть" onClick={() => setSheet(null)} />
          <div className="m-sheet__body">
            <button ref={sheetCloseRef} type="button" className="m-sheet__close" onClick={() => setSheet(null)}>закрыть ✕</button>
            {/* №110: единое время города. В шапке телефона ему нет места, поэтому оно здесь. */}
            <p className="m-sheet__clock">Время города <b>{clock}</b> МСК</p>

            {sheet === 'chat' && <MobileChat />}
            {sheet === 'menu' && (
              <div className="m-menu">
                {MENU.nav.filter(n => !n.action).map(n => (
                  <button key={n.key} type="button" className="m-menu__item" onClick={() => go(n.to)}>
                    {n.label}{unread[n.key] && <i className="m-unread" aria-label="есть новое" />}
                  </button>
                ))}
                <button type="button" className="m-menu__item" onClick={() => go('/inventory')}>склад</button>
                <button type="button" className="m-menu__item" onClick={() => go('/stats')}>навыки</button>
                <button type="button" className="m-menu__item" onClick={() => go('/battles/history')}>история боёв</button>
                <button type="button" className="m-menu__item" onClick={() => go('/premium')}>чёрный рынок</button>
                <button type="button" className="m-menu__item" onClick={() => go('/library')}>библиотека</button>
                <a className="m-menu__item" href={RUSTORE_APP} target="_blank" rel="noreferrer">скачать в RuStore</a>
                {offerDesktop && <button type="button" className="m-menu__item" onClick={downloadDesktop}>скачать для ПК</button>}
                <button type="button" className="m-menu__item m-menu__item--exit" onClick={logout}>выход</button>
              </div>
            )}
          </div>
        </div>
      )}
    </div>
  )
}
