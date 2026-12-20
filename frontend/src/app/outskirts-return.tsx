import { useMemo, type ReactNode } from 'react'
import { Navigate, Outlet, useLocation } from 'react-router-dom'
import { useQuery } from '@tanstack/react-query'
import { cityApi } from '../shared/api/city.api'

/**
 * Admin №231: «если в пригороде находишься, после боя любого переносит только
 * в город; открыл из пригорода Обновления, есть кнопка В центр — и выкидывает,
 * а должно возвращать туда же». Пока игрок не вышел через ворота или «Выйти»,
 * сервер отдаёт флаг outskirts — центр отправляет обратно, к мешку. Не path:
 * там бывает lastLocation /outskirts, и после «Выйти» кидало назад (Дима 09.12).
 */
/**
 * №280, №286 (Monnarhh): «из леса есть возможность прыгать в город и в другие
 * локации» — меню и адрес открывали любую локацию прямо из пригорода, с мешком.
 * Пока игрок в пригороде, локации города ведут обратно на карту. Открыты бой,
 * поддержка, чтение (новости, Библиотека, Кодекс, форум) и своё (характеристики,
 * навыки, кошелёк), больница и ЧМЦ: раненому из леса нужно лечение.
 */
const OPEN_FROM_OUTSKIRTS = ['/outskirts', '/battle', '/battles/history', '/support', '/news', '/updates', '/library', '/codex', '/novichok', '/training', '/forum', '/stats', '/skills', '/wallet', '/profile', '/hospital', '/clinic']
export const openFromOutskirts = (path: string) => OPEN_FROM_OUTSKIRTS.some(prefix => path === prefix || path.startsWith(prefix + '/'))

export function OutskirtsGate() {
  const { pathname } = useLocation()
  const open = openFromOutskirts(pathname)
  // Охранник живёт над всеми страницами и не пересоздаётся при переходе: место
  // спрашиваем заново на каждом адресе и верим только ответу после перехода,
  // иначе после «В город» старый ответ вернул бы игрока в лес.
  const since = useMemo(() => Date.now(), [pathname])
  const where = useQuery({ queryKey: ['city', 'location', 'gate', pathname], queryFn: cityApi.location, staleTime: 0, gcTime: 0, retry: false, enabled: !open })
  if (!open && where.data?.outskirts && where.dataUpdatedAt >= since) return <Navigate to="/outskirts" replace />
  return <Outlet />
}

export function OutskirtsReturn({ children }: { children: ReactNode }) {
  const where = useQuery({ queryKey: ['city', 'location', 'hub'], queryFn: cityApi.location, staleTime: 0, refetchOnMount: 'always', retry: false })
  if (where.data?.outskirts && where.isFetchedAfterMount) return <Navigate to="/outskirts" replace />
  return <>{children}</>
}
