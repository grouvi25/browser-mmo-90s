// =============================================================
// Отметка «новое» на кнопках «Новости» и «Обновления» (просьба 27.10:
// вкладка обновлений должна работать как оповещение).
//
// 01.12: метка горела всегда. До чего игрок дочитал, помнил только один
// браузер: прочитал на телефоне — на компьютере горит, приложение почистило
// память — горит снова. Теперь «прочитано» хранится за игроком на сервере.
// Старая отметка браузера переносится туда один раз, чтобы у тех, кто уже
// всё прочитал, метка не вспыхнула заново.
// =============================================================
import { useEffect, useRef } from 'react'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { announcementsApi, type Announcement, type AnnouncementKind, type UnreadMarks } from '../api/announcements.api'

type MarkedKind = 'NEWS' | 'PATCH'
const UNREAD_KEY = ['announcements', 'unread'] as const
const LOCAL_KEY = (kind: AnnouncementKind) => `mmo_seen_announcement_${kind}`

function readLocalSeen(kind: AnnouncementKind): string {
  try { return localStorage.getItem(LOCAL_KEY(kind)) ?? '' } catch { return '' }
}

const marked = (kind: AnnouncementKind | undefined): kind is MarkedKind => kind === 'NEWS' || kind === 'PATCH'

/** Есть ли у игрока непрочитанное этого вида. */
export function useUnreadAnnouncements(kind: MarkedKind): boolean {
  const qc = useQueryClient()
  const { data } = useQuery({
    queryKey: UNREAD_KEY,
    queryFn: announcementsApi.unread,
    refetchInterval: 120_000,
    retry: false,
  })
  const mark = data?.[kind]
  // Этот браузер уже видел самое свежее (старая отметка) — переносим на сервер.
  const migrated = !!mark?.unread && !!mark.latest && readLocalSeen(kind) >= mark.latest
  const sent = useRef(false)
  useEffect(() => {
    if (!migrated || sent.current) return
    sent.current = true
    void announcementsApi.markSeen(kind).then(next => qc.setQueryData<UnreadMarks>(UNREAD_KEY, next)).catch(() => undefined)
  }, [migrated, kind, qc])
  return !!mark?.unread && !migrated
}

/** Открытая лента гасит отметку: всё, что в ней есть, прочитано. */
export function useMarkAnnouncementsSeen(kind: AnnouncementKind | undefined, items: Announcement[] | undefined) {
  const qc = useQueryClient()
  const latest = (items ?? []).reduce((max, item) => (item.createdAt > max ? item.createdAt : max), '')
  useEffect(() => {
    if (!marked(kind) || !latest) return
    try { localStorage.setItem(LOCAL_KEY(kind), latest) } catch { /* сервер всё равно запомнит */ }
    const now = qc.getQueryData<UnreadMarks>(UNREAD_KEY)
    if (now && !now[kind].unread) return
    void announcementsApi.markSeen(kind).then(next => qc.setQueryData<UnreadMarks>(UNREAD_KEY, next)).catch(() => undefined)
  }, [kind, latest, qc])
}
