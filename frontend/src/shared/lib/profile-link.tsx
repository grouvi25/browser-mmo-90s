// =============================================================
// Личное дело персонажа — своё и чужое — открывается в новой вкладке
// браузера (Дима 01.12): игра остаётся на месте, дело смотрят рядом.
// В приложении для телефона и в программе для ПК вкладок нет — там
// переход в том же окне, как раньше.
// =============================================================
import type { ReactNode } from 'react'
import { Link } from 'react-router-dom'

/** Адрес личного дела: без ника — своё. */
export function profileUrl(nickname?: string | null): string {
  return nickname ? `/u/${encodeURIComponent(nickname)}` : '/profile'
}

/** Обычный браузер: есть вкладки. В обёртках (телефон, ПК) — нет. */
export function profileOpensInNewTab(): boolean {
  if (typeof window === 'undefined') return false
  if (window.KooperativApp) return false
  return !/KooperativDesktop/.test(navigator.userAgent)
}

/** Открыть личное дело по кнопке. Вкладку не дали — откроем здесь же. */
export function openProfile(navigate: (to: string) => void, nickname?: string | null): void {
  const url = profileUrl(nickname)
  if (profileOpensInNewTab()) {
    const tab = window.open(url, '_blank')
    if (tab) { tab.opener = null; return }
  }
  navigate(url)
}

/** Ссылка на личное дело: в браузере — новой вкладкой. */
export function ProfileLink({ nickname, children, className, title, onClick }: {
  nickname?: string | null
  children?: ReactNode
  className?: string
  title?: string
  onClick?: () => void
}) {
  const newTab = profileOpensInNewTab()
  return (
    <Link to={profileUrl(nickname)} className={className} title={title} onClick={onClick}
      target={newTab ? '_blank' : undefined} rel={newTab ? 'noopener noreferrer' : undefined}>
      {children ?? nickname}
    </Link>
  )
}
