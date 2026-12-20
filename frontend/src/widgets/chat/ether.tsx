// =============================================================
// Строка эфира и поле ввода — общие для города, телефона и боя.
//
// Правка заказчика: клик по нику — обращение к игроку; можно писать
// лично и в бригаду; общие сообщения серые, личные и бригадные — своими
// цветами; смайлики. Одна разметка на все три окна, иначе они
// разъедутся при первой же доработке.
// =============================================================
import { useEffect, useLayoutEffect, useRef, useState, type CSSProperties, type FormEvent, type ReactNode, type RefObject } from 'react'
import { createPortal } from 'react-dom'
import { ProfileLink } from '../../shared/lib/profile-link'
import { useIsFetching, useMutation, useQuery, useQueryClient } from '@tanstack/react-query'

import { chatApi, type ChatBlockEntry, type ChatLine } from '../../shared/api/chat.api'
import { ApiError } from '../../shared/api/client'
import { chatTime } from '../../shared/lib/chat-format'
import { canEditLine, mentionsMe, type Ether, type EtherMode } from '../../shared/lib/use-ether'
import { SMILES, SMILE_GROUPS, SmileImage, smileToken, smileUrl, withSmiles, type SmileGroup } from '../../shared/ui/smiles'
import { askConfirm, askText } from '../ask-text/ask-text'
import './ether-composer.css'

export const EMOJIS = [
  '😀', '😁', '😂', '🤣', '😊', '😉', '😎', '😏', '😍', '😘', '🥰', '🤗',
  '🤔', '🙄', '😐', '😴', '😅', '😬', '😢', '😭', '😱', '😡', '🤬', '🤯',
  '🥴', '🤢', '😈', '💀', '🤡', '👻', '👍', '👎', '👊', '✊', '🤝', '👋',
  '🙏', '👏', '💪', '🤙', '✌️', '🖕', '❤️', '💔', '🔥', '⭐', '💯', '✅',
  '❌', '❓', '💰', '💵', '💸', '🏆', '🎉', '🎁', '🍺', '🍻', '🥃', '🍾',
  '🚬', '🍗', '🔫', '🔪', '💣', '🚓', '🚗', '🏠', '📞', '📼', '⚽', '🎮',
]

/** Недавние смайлы — в браузере игрока, только для удобства. */
const RECENT_KEY = 'mmo_recent_smiles'
const RECENT_MAX = 24
function readRecent(): string[] {
  try { const raw = JSON.parse(localStorage.getItem(RECENT_KEY) ?? '[]'); return Array.isArray(raw) ? raw.filter(x => typeof x === 'string').slice(0, RECENT_MAX) : [] } catch { return [] }
}
function pushRecent(token: string): string[] {
  const next = [token, ...readRecent().filter(x => x !== token)].slice(0, RECENT_MAX)
  try { localStorage.setItem(RECENT_KEY, JSON.stringify(next)) } catch { /* приватный режим: просто без недавних */ }
  return next
}

type PickerTab = 'recent' | SmileGroup | 'emoji'
const SMILE_CODE = /^:([a-z]+):$/

/** Одна кнопка выбора: свой смайл картинкой или обычный эмодзи. */
function PickItem({ token, onPick }: { token: string; onPick: (token: string) => void }) {
  const code = SMILE_CODE.exec(token)?.[1]
  const smile = code ? SMILES.find(s => s.code === code) : undefined
  if (code && !smile) return null
  return (
    <button type="button" role="option" aria-selected={false} className={smile ? 'ether-pick ether-pick--smile' : 'ether-pick'}
      aria-label={smile?.name ?? token} title={smile?.name} onClick={() => onPick(token)}>
      {smile ? <SmileImage code={smile.code} className="smile smile--pick" /> : token}
    </button>
  )
}

/** Окно смайлов (29.11): вкладки по группам, недавние, свои смайлы крупно.
 *  После выбора окно остаётся открытым — можно набрать несколько подряд. */
/** Окно живёт поверх страницы (портал): полоса чата в городе обрезает всё,
 *  что выходит за её край. Встаёт над кнопкой смайлов; на телефоне — на
 *  ширину поля ввода. */
function EmojiPicker({ onPick, anchor, form, wide, pickerRef }: {
  onPick: (token: string) => void
  anchor: RefObject<HTMLElement | null>; form: RefObject<HTMLElement | null>; wide: boolean
  pickerRef: RefObject<HTMLSpanElement>
}) {
  const [place, setPlace] = useState<CSSProperties>({ visibility: 'hidden' })
  useLayoutEffect(() => {
    const put = () => {
      const a = anchor.current?.getBoundingClientRect(), f = form.current?.getBoundingClientRect()
      if (!a || !f) return
      const bottom = window.innerHeight - Math.min(a.top, f.top) + 8
      if (wide) setPlace({ left: f.left, width: f.width, bottom })
      else setPlace({ right: Math.max(8, window.innerWidth - a.right - 4), bottom })
    }
    put()
    // Поле растёт (адресат, предпросмотр смайлов) — окно поднимается вместе с ним.
    const watch = typeof ResizeObserver === 'function' ? new ResizeObserver(put) : null
    if (form.current) watch?.observe(form.current)
    window.addEventListener('resize', put)
    window.addEventListener('scroll', put, true)
    return () => { watch?.disconnect(); window.removeEventListener('resize', put); window.removeEventListener('scroll', put, true) }
  }, [anchor, form, wide])
  const [recent, setRecent] = useState(readRecent)
  const [tab, setTab] = useState<PickerTab>(() => (readRecent().length ? 'recent' : 'face'))
  const pick = (token: string) => { setRecent(pushRecent(token)); onPick(token) }
  const items = tab === 'recent' ? recent
    : tab === 'emoji' ? EMOJIS
      : SMILES.filter(s => s.group === tab).map(s => smileToken(s.code))
  const tabs: { id: PickerTab; name: string; icon: ReactNode }[] = [
    ...(recent.length ? [{ id: 'recent' as const, name: 'Недавние', icon: <svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" aria-hidden="true"><circle cx="12" cy="12" r="8.5" /><path d="M12 7.5V12l3 2" /></svg> }] : []),
    ...SMILE_GROUPS.map(g => ({ id: g.id, name: g.name, icon: <SmileImage code={g.icon} className="smile smile--tab" /> })),
    { id: 'emoji', name: 'Эмодзи', icon: <span className="ether-picker__glyph" aria-hidden="true">😀</span> },
  ]
  const current = tabs.find(t => t.id === tab) ?? tabs[0]
  return (
    createPortal(<span ref={pickerRef} className={`ether-picker${wide ? ' ether-picker--wide' : ''}`} style={place} role="dialog" aria-label="Смайлики">
      <span className="ether-picker__tabs" role="tablist">
        {tabs.map(t => (
          <button key={t.id} type="button" role="tab" aria-selected={t.id === current.id} title={t.name} aria-label={t.name}
            className={`ether-picker__tab${t.id === current.id ? ' is-active' : ''}`} onClick={() => setTab(t.id)}>
            {t.icon}
          </button>
        ))}
      </span>
      <span className="ether-picker__title">{current.name}</span>
      <span className={`ether-picker__grid${current.id === 'emoji' ? ' is-emoji' : ''}`} role="listbox" aria-label={current.name}>
        {items.map(token => <PickItem key={token} token={token} onPick={pick} />)}
      </span>
    </span>, document.body)
  )
}

const MODE_LABEL: Record<EtherMode, string> = { GLOBAL: 'Всем', CLAN: 'Бригаде', PRIVATE: 'Лично' }

/**
 * Написать лично из любого места, не только из строки чата (заказчик 28.10:
 * «справа, где ники, стрелочки, как в апехе» — раньше личку можно было
 * открыть только тому, кто сам что-то написал). Список онлайн и поле ввода —
 * разные компоненты, поэтому адресат передаётся событием окна.
 */
const PRIVATE_EVENT = 'ether:private'
export function writePrivately(nick: string) {
  window.dispatchEvent(new CustomEvent<string>(PRIVATE_EVENT, { detail: nick }))
}
export function onWritePrivately(handler: (nick: string) => void) {
  const listener = (event: Event) => handler((event as CustomEvent<string>).detail)
  window.addEventListener(PRIVATE_EVENT, listener)
  return () => window.removeEventListener(PRIVATE_EVENT, listener)
}

/** Стрелочка у ника в списке онлайн: сразу личка этому игроку. */
export function PrivateArrow({ nick }: { nick: string }) {
  return (
    <button type="button" className="ether-arrow" aria-label={`Написать лично ${nick}`} title={`Написать лично ${nick}`}
      onClick={event => { event.stopPropagation(); writePrivately(nick) }}>
      &#10148;
    </button>
  )
}

/** Клик по нику в списке онлайна: обращение в чате, как клик по нику в строке ленты. */
const MENTION_EVENT = 'ether:mention'
export function mentionPlayer(nick: string) {
  window.dispatchEvent(new CustomEvent<string>(MENTION_EVENT, { detail: nick }))
}
export function onMentionPlayer(handler: (nick: string) => void) {
  const listener = (event: Event) => handler((event as CustomEvent<string>).detail)
  window.addEventListener(MENTION_EVENT, listener)
  return () => window.removeEventListener(MENTION_EVENT, listener)
}

// ── Чёрный список (Дима 30.11: «надо в ЧС добавлять, чтобы в ЛС не могли писать») ──
const BLOCKS_KEY = ['chat', 'blocks'] as const

function useBlocks() {
  const qc = useQueryClient()
  const list = useQuery({ queryKey: BLOCKS_KEY, queryFn: chatApi.blocks, staleTime: 60_000 })
  const save = (data: { items: ChatBlockEntry[] }) => qc.setQueryData(BLOCKS_KEY, data)
  const add = useMutation({ mutationFn: (nickname: string) => chatApi.block(nickname), onSuccess: save })
  const remove = useMutation({ mutationFn: (characterId: string) => chatApi.unblock(characterId), onSuccess: save })
  const items = list.data?.items ?? []
  return { items, list, add, remove, has: (nickname: string) => items.some(item => item.nickname.toLowerCase() === nickname.toLowerCase()) }
}

/** Значок у чужой реплики: добавить автора в ЧС или убрать оттуда. */
function BlockToggle({ nickname }: { nickname: string }) {
  const blocks = useBlocks()
  const blocked = blocks.has(nickname)
  const entry = blocks.items.find(item => item.nickname.toLowerCase() === nickname.toLowerCase())
  return (
    <button type="button" className={`ether-block${blocked ? ' is-blocked' : ''}`} disabled={blocks.add.isPending || blocks.remove.isPending}
      aria-label={blocked ? `Убрать ${nickname} из чёрного списка` : `В чёрный список: ${nickname}`}
      title={blocked ? 'В чёрном списке. Нажмите, чтобы убрать' : 'В чёрный список: не видеть его в чате и не принимать личку'}
      onClick={async () => {
        if (blocked && entry) { blocks.remove.mutate(entry.characterId); return }
        if (await askConfirm(`Добавить ${nickname} в чёрный список? Вы перестанете видеть его в чате, а он не сможет писать вам в личку.`)) blocks.add.mutate(nickname)
      }}>
      <svg viewBox="0 0 16 16" width="0.95em" height="0.95em" aria-hidden="true" fill="none" stroke="currentColor" strokeWidth="1.7"><circle cx="8" cy="8" r="6" /><path d="M3.8 12.2 12.2 3.8" /></svg>
    </button>
  )
}

/** Кнопка «ЧС» у списка онлайна: кто в чёрном списке, добавить по нику, убрать. */
export function BlockListButton() {
  const [open, setOpen] = useState(false)
  const [nick, setNick] = useState('')
  const blocks = useBlocks()
  const error = blocks.add.error instanceof ApiError ? blocks.add.error.message : blocks.add.isError ? 'Не получилось добавить' : null
  useEffect(() => {
    if (!open) return
    const onKey = (event: KeyboardEvent) => { if (event.key === 'Escape') setOpen(false) }
    document.addEventListener('keydown', onKey)
    return () => document.removeEventListener('keydown', onKey)
  }, [open])
  return (
    <>
      <button type="button" className="online-refresh ether-blocklist-btn" aria-label="Чёрный список" title="Чёрный список: кого вы не видите в чате и кто не может писать вам в личку"
        onClick={() => setOpen(true)}>
        ЧС{blocks.items.length ? ` ${blocks.items.length}` : ''}
      </button>
      {open && createPortal(
        <div className="ether-blocklist" role="dialog" aria-modal="true" aria-label="Чёрный список" onClick={event => { if (event.target === event.currentTarget) setOpen(false) }}>
          <div className="ether-blocklist__card">
            <div className="ether-blocklist__head">
              <b>Чёрный список</b>
              <button type="button" className="ether-blocklist__close" aria-label="Закрыть" onClick={() => setOpen(false)}>×</button>
            </div>
            <p className="ether-blocklist__hint">Эти игроки не могут писать вам в личку.</p>
            <form className="ether-blocklist__add" onSubmit={event => {
              event.preventDefault()
              if (nick.trim()) blocks.add.mutate(nick.trim(), { onSuccess: () => setNick('') })
            }}>
              <input value={nick} onChange={event => { setNick(event.target.value); blocks.add.reset() }} placeholder="Ник игрока" maxLength={64} aria-label="Ник игрока" />
              <button type="submit" disabled={!nick.trim() || blocks.add.isPending}>Добавить</button>
            </form>
            {error && <p className="ether-blocklist__error" role="alert">{error}</p>}
            {blocks.items.length === 0
              ? <p className="ether-blocklist__empty">Список пуст. Добавить можно здесь или значком ⊘ у сообщения игрока в чате.</p>
              : <ul className="ether-blocklist__list">
                  {blocks.items.map(item => (
                    <li key={item.characterId}>
                      <ProfileLink nickname={item.nickname} onClick={() => setOpen(false)} />
                      <button type="button" disabled={blocks.remove.isPending} onClick={() => blocks.remove.mutate(item.characterId)}>Убрать</button>
                    </li>
                  ))}
                </ul>}
          </div>
        </div>,
        document.body,
      )}
    </>
  )
}

/** Обновить список онлайна, не дожидаясь очередного опроса. */
export function OnlineRefresh() {
  const qc = useQueryClient()
  const busy = useIsFetching({ queryKey: ['chat', 'online'] }) > 0
  return (
    <button type="button" className="online-refresh" aria-label="Обновить список игроков" title="Обновить список игроков"
      aria-busy={busy} disabled={busy} onClick={() => { void qc.invalidateQueries({ queryKey: ['chat', 'online'] }) }}>
      &#8635;
    </button>
  )
}

/** Состояние поля ввода: куда пишем, кому и что. */
export function useComposer(ether: Ether) {
  const [mode, setMode] = useState<EtherMode>('GLOBAL')
  const [target, setTarget] = useState('')
  const [draft, setDraft] = useState('')
  // Правка своей реплики (№57): поле ввода переходит в режим правки.
  const [editing, setEditing] = useState<ChatLine | null>(null)
  const inputRef = useRef<HTMLDivElement>(null)
  // Кого уже позвали в этом сообщении: в нике бывает пробел, по одному тексту
  // начало строки на обращения не разобрать.
  const called = useRef<string[]>([])

  /** Клик по нику: обращение в общем канале (ники копятся в начале строки), адресат — в личном. */
  const onNick = (nick: string) => {
    // В личке ник добавляется к адресатам: можно написать сразу нескольким (№26).
    setTarget(prev => mode === 'PRIVATE' ? addRecipient(prev, nick) : nick)
    if (mode !== 'PRIVATE') {
      const known = called.current
      setDraft(d => {
        let head = 0
        for (const name of known) if (d.startsWith(`${name}, `, head)) head += name.length + 2
        return d.slice(0, head).includes(`${nick}, `) ? d : `${d.slice(0, head)}${nick}, ${d.slice(head)}`
      })
      if (!known.includes(nick)) called.current = [...known, nick]
    }
    inputRef.current?.focus()
  }

  /** Ответить лично автору строки. */
  const replyPrivately = (nick: string) => {
    setMode('PRIVATE')
    setTarget(nick)
    setDraft(d => d.replace(/^[^,]{2,30}, /, ''))
    inputRef.current?.focus()
  }

  useEffect(() => onWritePrivately(replyPrivately), [])
  useEffect(() => onMentionPlayer(onNick), [mode])

  const startEdit = (line: ChatLine) => {
    setEditing(line)
    setDraft(line.body)
    inputRef.current?.focus()
  }
  const cancelEdit = () => { setEditing(null); setDraft('') }

  const submit = async (event?: FormEvent) => {
    event?.preventDefault()
    if (editing) {
      if (draft.trim() === editing.body || await ether.edit(editing.id, draft)) cancelEdit()
      return
    }
    if (await ether.send(mode, draft, target)) { setDraft(''); called.current = [] }
  }

  // Бригаду могли покинуть — тогда и писать в неё не из чего.
  const effectiveMode: EtherMode = mode === 'CLAN' && !ether.hasClan ? 'GLOBAL' : mode

  return { mode: effectiveMode, setMode, target, setTarget, draft, setDraft, inputRef, onNick, replyPrivately, submit, editing, startEdit, cancelEdit }
}

export type Composer = ReturnType<typeof useComposer>

/** Адресаты лички хранятся строкой через запятую, как их ждёт сервер. */
export const PRIVATE_MAX_RECIPIENTS = 5
export const recipientsOf = (target: string) => target.split(',').map(nick => nick.trim()).filter(Boolean)
export function addRecipient(target: string, nick: string): string {
  const list = recipientsOf(target)
  if (list.some(name => name.toLowerCase() === nick.toLowerCase()) || list.length >= PRIVATE_MAX_RECIPIENTS) return list.join(', ')
  return [...list, nick].join(', ')
}
const removeRecipient = (target: string, nick: string) => recipientsOf(target).filter(name => name !== nick).join(', ')

export function useChatScroll(messages: ChatLine[], visible = true) {
  const lastId = messages[messages.length - 1]?.id
  const boxRef = useRef<HTMLDivElement>(null)
  const follow = useRef(true)

  useLayoutEffect(() => {
    if (!visible) {
      follow.current = true
      return
    }
    const box = boxRef.current
    if (box && follow.current) box.scrollTop = box.scrollHeight
  }, [lastId, visible])

  function onScroll() {
    const box = boxRef.current
    if (box) follow.current = box.scrollHeight - box.clientHeight - box.scrollTop <= 24
  }

  return { boxRef, onScroll }
}

/** Одна строка ленты: время, метка канала, ник (клик — обращение) и текст. */
/** №126: вверху ленты — подгрузить реплики за весь день. Прокрутка
 *  остаётся на той же строке, а не прыгает к самым старым. */
export function EarlierButton({ ether, boxRef, className = '' }: {
  ether: Ether; boxRef: RefObject<HTMLDivElement | null>; className?: string
}) {
  const fromBottom = useRef<number | null>(null)
  const count = ether.messages.length
  useLayoutEffect(() => {
    const el = boxRef.current
    if (!el || fromBottom.current === null) return
    el.scrollTop = el.scrollHeight - fromBottom.current
    if (!ether.loadingEarlier) fromBottom.current = null
  }, [count, ether.loadingEarlier, boxRef])
  if (!ether.canLoadEarlier && !ether.loadingEarlier) return null
  return (
    <button
      type="button"
      className={`ether-earlier ${className}`}
      disabled={ether.loadingEarlier}
      onClick={() => {
        const el = boxRef.current
        if (el) fromBottom.current = el.scrollHeight - el.scrollTop
        ether.loadEarlier()
      }}
    >
      {ether.loadingEarlier ? 'Загружаю...' : 'Показать раньше'}
    </button>
  )
}

export function EtherLine({ line, ether, composer, className = '' }: {
  line: ChatLine; ether: Ether; composer: Composer; className?: string
}) {
  // №289 (Angel-of-Love): игрок из чёрного списка не виден и в общем чате,
  // не только в личке. Скрываем у себя: другие его реплики видят как раньше.
  const blocks = useBlocks()
  if (!line.system && line.authorId !== ether.me?.id && blocks.has(line.nickname)) return null
  if (line.system) {
    return <div className={`ether-line ether-line--system ${className}`}>
      <span className="city-chat__time" title="Время московское">[{chatTime(line.createdAt)}]</span> {line.body}
    </div>
  }
  const mine = line.authorId === ether.me?.id
  const kind = line.channel === 'PRIVATE' ? 'private' : line.channel === 'CLAN' ? 'clan' : 'global'
  const mention = mentionsMe(line, ether.me)
  // В личном «чужой» — тот, с кем переписка: ему и отвечаем.
  const partner = line.channel === 'PRIVATE' && mine ? line.recipientNickname ?? '' : line.nickname
  return (
    <div className={`ether-line ether-line--${kind}${mention ? ' is-mention' : ''} ${className}`}>
      <span className="city-chat__time" title="Время московское">[{chatTime(line.createdAt)}]</span>{' '}
      {kind === 'clan' && <span className="ether-tag">[Бригада]</span>}
      {kind === 'private' && (
        <button type="button" className="ether-tag ether-tag--btn" title="Ответить лично"
          onClick={() => composer.replyPrivately(partner)}>
          {mine ? `[ЛС → ${line.recipientNickname ?? '?'}]` : '[ЛС]'}
        </button>
      )}{' '}
      <button type="button" className="ether-nick"
        title="Обратиться к игроку" onClick={() => composer.onNick(line.nickname)}>
        {line.nickname}:
      </button>{' '}
      <span className="ether-body">{withSmiles(line.body)}</span>
      {line.editedAt && <span className="ether-edited" title="Автор поправил сообщение"> (изм.)</span>}
      {canEditLine(line, ether.me?.id) && (
        <button type="button" className="ether-edit" aria-label="Поправить сообщение" title="Поправить сообщение"
          onClick={() => composer.startEdit(line)}>
          ✎
        </button>
      )}
      {!mine && (
        <button type="button" className="ether-report" aria-label={`Пожаловаться на сообщение ${line.nickname}`} title="Пожаловаться"
          onClick={async () => {
            const reason = await askText(`Жалоба на сообщение ${line.nickname}. За что? (можно оставить пустым)`, '', { maxLength: 300 })
            if (reason !== null) void ether.report(line.id, reason)
          }}>
          ⚑
        </button>
      )}
      {!mine && <BlockToggle nickname={line.channel === 'PRIVATE' ? partner : line.nickname} />}
      {ether.canModerate && (
        <button type="button" className="ether-remove" aria-label="Удалить сообщение" title="Удалить сообщение"
          onClick={async () => { if (await askConfirm(`Удалить сообщение ${line.nickname}?`)) void ether.remove(line.id) }}>
          ×
        </button>
      )}
    </div>
  )
}

// ── Поле ввода со смайлами картинками (29.11) ─────────────────
// Раньше в поле стояли коды «:pivo:». Теперь поле — редактируемый блок:
// смайл в нём картинка, а наружу (в черновик и на сервер) уходит прежний
// код. Вставка из буфера — только текстом, без разметки.
const FIELD_TOKEN = /:([a-z]+):/g

function smileNode(code: string): HTMLImageElement | null {
  const smile = SMILES.find(s => s.code === code)
  const src = smileUrl(code)
  if (!smile || !src) return null
  const img = document.createElement('img')
  img.src = src
  img.alt = smile.name
  img.title = smile.name
  img.className = 'smile smile--field'
  img.draggable = false
  img.dataset.token = smileToken(code)
  return img
}

function renderField(el: HTMLElement, text: string) {
  const nodes: Node[] = []
  let last = 0
  for (const match of text.matchAll(FIELD_TOKEN)) {
    const img = smileNode(match[1])
    if (!img) continue
    const at = match.index ?? 0
    if (at > last) nodes.push(document.createTextNode(text.slice(last, at)))
    nodes.push(img)
    last = at + match[0].length
  }
  if (last < text.length) nodes.push(document.createTextNode(text.slice(last)))
  el.replaceChildren(...nodes)
}

/** Текст поля с кодами смайлов. Код отделяется пробелом от слова слева. */
function serializeField(el: Node): string {
  let out = ''
  const walk = (node: Node) => {
    if (node.nodeType === Node.TEXT_NODE) {
      out += (node.nodeValue ?? '').replace(/\u00a0/g, ' ').replace(/[\r\n]+/g, ' ')
      return
    }
    if (node instanceof HTMLImageElement && node.dataset.token) {
      if (out && !out.endsWith(' ')) out += ' '
      out += node.dataset.token
      return
    }
    node.childNodes.forEach(walk)
  }
  el.childNodes.forEach(walk)
  return out
}

function caretToEnd(el: HTMLElement) {
  const range = document.createRange()
  range.selectNodeContents(el)
  range.collapse(false)
  const sel = window.getSelection()
  sel?.removeAllRanges()
  sel?.addRange(range)
}

function RichInput({ value, onChange, placeholder, maxLength, inputRef, insertRef }: {
  value: string; onChange: (text: string) => void; placeholder: string; maxLength: number
  inputRef: RefObject<HTMLDivElement>; insertRef: { current: ((token: string, focus?: boolean) => void) | null }
}) {
  // Что сейчас показано в поле. Черновик, пришедший из самого поля, заново
  // не рисуем: иначе курсор прыгал бы в конец на каждой букве.
  const shown = useRef<string | null>(null)
  const saved = useRef<Range | null>(null)

  useLayoutEffect(() => {
    const el = inputRef.current
    if (!el || shown.current === value) return
    renderField(el, value)
    shown.current = value
    saved.current = null
    if (document.activeElement === el) caretToEnd(el)
  }, [value, inputRef])

  // Курсор запоминаем: окно смайлов забирает фокус, а смайл должен встать туда, где был курсор.
  useEffect(() => {
    const remember = () => {
      const el = inputRef.current
      const sel = window.getSelection()
      if (el && sel?.rangeCount && el.contains(sel.anchorNode)) saved.current = sel.getRangeAt(0).cloneRange()
    }
    document.addEventListener('selectionchange', remember)
    return () => document.removeEventListener('selectionchange', remember)
  }, [inputRef])

  const commit = () => {
    const el = inputRef.current
    if (!el) return
    const text = serializeField(el)
    if (text.length > maxLength) {
      renderField(el, shown.current ?? '')
      caretToEnd(el)
      return
    }
    if (!text && el.childNodes.length) el.replaceChildren() // хвостовой <br> браузера прятал подсказку
    shown.current = text
    onChange(text)
  }

  useEffect(() => {
    insertRef.current = (token: string, focus = false) => {
      const el = inputRef.current
      if (!el) return
      const code = /^:([a-z]+):$/.exec(token)?.[1]
      const node = code ? smileNode(code) : document.createTextNode(token)
      if (!node) return
      let range = saved.current && el.contains(saved.current.startContainer) ? saved.current : null
      if (!range) {
        range = document.createRange()
        range.selectNodeContents(el)
        range.collapse(false)
      }
      range.deleteContents()
      const space = document.createTextNode(code ? ' ' : '')
      range.insertNode(space)
      range.insertNode(node)
      const after = document.createRange()
      after.setStartAfter(space)
      after.collapse(true)
      saved.current = after
      // Курсор — сразу за смайлом, чтобы печатать дальше.
      if (focus) el.focus({ preventScroll: true })
      if (focus || document.activeElement === el) {
        const sel = window.getSelection()
        sel?.removeAllRanges()
        sel?.addRange(after)
      }
      commit()
    }
    return () => { insertRef.current = null }
  })

  return (
    <div
      ref={inputRef}
      className="ether-input"
      contentEditable
      suppressContentEditableWarning
      role="textbox"
      aria-label={placeholder}
      aria-multiline={false}
      data-placeholder={placeholder}
      spellCheck
      enterKeyHint="send"
      tabIndex={0}
      onInput={commit}
      onKeyDown={event => {
        if (event.key === 'Enter' && !event.nativeEvent.isComposing) {
          event.preventDefault()
          event.currentTarget.closest('form')?.requestSubmit()
        }
      }}
      onPaste={event => {
        event.preventDefault()
        const text = event.clipboardData.getData('text/plain').replace(/[\r\n]+/g, ' ')
        document.execCommand('insertText', false, text)
      }}
      onDrop={event => event.preventDefault()}
    />
  )
}

/** Поле ввода: канал, адресат лички, смайлики.
 *  channels="tabs" — каналы кнопками над полем (телефон): одно касание вместо списка. */
export function EtherComposer({ ether, composer, className = '', style, channels = 'select' }: {
  ether: Ether; composer: Composer; className?: string; style?: CSSProperties; channels?: 'select' | 'tabs'
}) {
  const [emojiOpen, setEmojiOpen] = useState(false)
  const emojiRef = useRef<HTMLSpanElement>(null)
  const emojiButton = useRef<HTMLButtonElement>(null)
  const pickerRef = useRef<HTMLSpanElement>(null)
  const formRef = useRef<HTMLFormElement>(null)
  const insertRef = useRef<((token: string, focus?: boolean) => void) | null>(null)
  const { mode, setMode, target, setTarget, draft, setDraft, inputRef, submit, editing, cancelEdit } = composer
  const modes: EtherMode[] = ether.hasClan ? ['GLOBAL', 'CLAN', 'PRIVATE'] : ['GLOBAL', 'PRIVATE']
  const placeholder = ether.notice
    || (editing ? 'Новый текст сообщения…' : mode === 'PRIVATE' ? (target ? `Лично ${target}…` : 'Нажмите на ник в чате, кому написать, можно на несколько')
      : mode === 'CLAN' ? 'Написать бригаде…' : 'Написать всем…')

  useEffect(() => {
    if (!emojiOpen) return
    const dismissOutside = (event: Event) => {
      if (event.target instanceof Node && !emojiRef.current?.contains(event.target) && !pickerRef.current?.contains(event.target)
        // После выбора смайла фокус сам возвращается в поле — окно остаётся.
        // Клик в поле рукой — закрывает.
        && !(event.type === 'focusin' && event.target === inputRef.current)) setEmojiOpen(false)
    }
    const dismissOnEscape = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return
      setEmojiOpen(false)
      if (emojiRef.current?.contains(document.activeElement) || pickerRef.current?.contains(document.activeElement)) emojiButton.current?.focus({ preventScroll: true })
    }
    document.addEventListener('pointerdown', dismissOutside, true)
    document.addEventListener('focusin', dismissOutside)
    document.addEventListener('keydown', dismissOnEscape)
    return () => {
      document.removeEventListener('pointerdown', dismissOutside, true)
      document.removeEventListener('focusin', dismissOutside)
      document.removeEventListener('keydown', dismissOnEscape)
    }
  }, [emojiOpen])

  const insertEmoji = (emoji: string) => {
    // Код смайла отделяем пробелами, иначе «текст:pivo:» склеится в одно слово.
    // Смайл встаёт туда, где стоял курсор, картинкой (29.11).
    // Окно не закрываем: можно выбрать несколько подряд. На телефоне фокус в
    // поле не возвращаем — клавиатура закрыла бы окно смайлов.
    const focus = !!window.matchMedia?.('(hover: hover)').matches
    if (insertRef.current) insertRef.current(emoji, focus)
    else setDraft(d => emoji.startsWith(':') ? `${d}${d && !d.endsWith(' ') ? ' ' : ''}${emoji} ` : d + emoji)
  }

  return (
    <form ref={formRef} className={`ether-composer ether-composer--${mode.toLowerCase()}${editing ? ' is-editing' : ''} ${className}`} style={style}
      onSubmit={event => { setEmojiOpen(false); void submit(event) }}
      onKeyDown={e => { if (editing && !emojiOpen && e.key === 'Escape') cancelEdit() }}>
      {!editing && channels === 'tabs' && (
        <div className="ether-channels" role="radiogroup" aria-label="Куда писать">
          {modes.map(m => (
            <button key={m} type="button" role="radio" aria-checked={mode === m}
              className={`ether-channel ether-channel--${m.toLowerCase()}${mode === m ? ' is-active' : ''}`}
              onClick={() => { setMode(m); inputRef.current?.focus() }}>
              {MODE_LABEL[m]}
            </button>
          ))}
        </div>
      )}
      {editing
        ? <span className="ether-editing">
            Правка
            <button type="button" aria-label="Отменить правку" title="Отменить правку" onClick={cancelEdit}>×</button>
          </span>
        : channels === 'select' && <select className="ether-mode" value={mode} aria-label="Куда писать"
            onChange={e => setMode(e.target.value as EtherMode)}>
            {modes.map(m => <option key={m} value={m}>{MODE_LABEL[m]}</option>)}
          </select>}
      {!editing && mode === 'PRIVATE' && target && (
        <span className="ether-target">
          {channels === 'tabs' ? 'Кому:' : '→'}{recipientsOf(target).map(nick => (
            <span key={nick} className="ether-target__nick">
              <ProfileLink nickname={nick} title="Профиль" />
              <button type="button" aria-label={`Убрать адресата ${nick}`} onClick={() => setTarget(t => removeRecipient(t, nick))}>×</button>
            </span>
          ))}
        </span>
      )}
      <RichInput inputRef={inputRef} insertRef={insertRef} value={draft} placeholder={placeholder} maxLength={ether.maxBody}
        onChange={text => { setDraft(text); if (ether.notice) ether.clearNotice() }} />
      <span className="ether-emoji" ref={emojiRef}>
        <button ref={emojiButton} type="button" className="ether-emoji__toggle" aria-label="Смайлики" title="Смайлики" aria-expanded={emojiOpen} onClick={() => setEmojiOpen(o => !o)}>
          <svg viewBox="0 0 24 24" width="1.2em" height="1.2em" aria-hidden="true" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round">
            <circle cx="12" cy="12" r="9" /><path d="M8.5 14.5c.9 1.2 2.1 1.8 3.5 1.8s2.6-.6 3.5-1.8" /><path d="M9 9.5h.01M15 9.5h.01" strokeWidth="2.6" />
          </svg>
        </button>
        {emojiOpen && <EmojiPicker onPick={insertEmoji} anchor={emojiButton} form={formRef} wide={channels === 'tabs'} pickerRef={pickerRef} />}
      </span>
      <button type="submit" className="ether-send" disabled={!draft.trim()} aria-label={editing ? 'Сохранить правку' : 'Отправить'} title={editing ? 'Сохранить правку' : 'Отправить (Enter)'}>
        {editing
          ? <svg viewBox="0 0 24 24" width="1.1em" height="1.1em" aria-hidden="true" fill="none" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round" strokeLinejoin="round"><path d="M5 12.5l4.5 4.5L19 7.5" /></svg>
          : <svg viewBox="0 0 24 24" width="1.1em" height="1.1em" aria-hidden="true" fill="currentColor"><path d="M3.4 20.4l17.5-7.5a1 1 0 0 0 0-1.8L3.4 3.6a.9.9 0 0 0-1.3 1L4 11l9 1-9 1-1.9 6.4a.9.9 0 0 0 1.3 1z" /></svg>}
      </button>
      {draft.length > ether.maxBody * 0.8 && <span className="ether-count" aria-live="polite">{ether.maxBody - draft.length}</span>}
    </form>
  )
}
