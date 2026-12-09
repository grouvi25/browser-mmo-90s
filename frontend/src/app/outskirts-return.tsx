import type { ReactNode } from 'react'
import { Navigate } from 'react-router-dom'
import { useQuery } from '@tanstack/react-query'
import { cityApi } from '../shared/api/city.api'

/**
 * Admin №231: «если в пригороде находишься, после боя любого переносит только
 * в город; открыл из пригорода Обновления, есть кнопка В центр — и выкидывает,
 * а должно возвращать туда же». Пока игрок не вышел через ворота или «Выйти»,
 * сервер отдаёт его место как /outskirts — центр отправляет обратно, к мешку.
 */
export function OutskirtsReturn({ children }: { children: ReactNode }) {
  const where = useQuery({ queryKey: ['city', 'location', 'hub'], queryFn: cityApi.location, staleTime: 0, refetchOnMount: 'always', retry: false })
  if (where.data?.path === '/outskirts' && where.isFetchedAfterMount) return <Navigate to="/outskirts" replace />
  return <>{children}</>
}
