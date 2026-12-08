// =============================================================
// Пригород (Дима 02.12, 08.12): карта художника, по которой ходит персонаж.
// Клик по земле — идёт туда; по находке — подходит и поднимает; по боту —
// подходит и дерётся; по другому игроку — подходит и нападает. Остальных
// игроков видно вживую: маршруты приходят через сокет, каждый кадр
// персонаж рисуется там, где он по маршруту сейчас.
//
// Карта рисуется на canvas: 121 предмет декора, находки, боты и игроки
// сортируются по глубине (ниже на экране — ближе), лежащее на земле
// рисуется под всеми.
// =============================================================
import { useCallback, useEffect, useRef, useState } from 'react'
import { Link, useNavigate } from 'react-router-dom'
import { useQueryClient } from '@tanstack/react-query'
import type { Socket } from 'socket.io-client'
import { holdSocket, onChatConnect } from '../../shared/lib/chat-socket'
import { outskirtsApi, type OutskirtsMob, type OutskirtsNode, type OutskirtsState, type OutskirtsWalker } from '../../shared/api/outskirts.api'
import { askConfirm } from '../../widgets/ask-text/ask-text'
import { MAP, exitAt, findPath, positionAlong, trimEnd, type Point } from './outskirts-geo'
import ground from './assets/ground.webp'
import walkSheet from './assets/walk-m1.webp'
import './outskirts.css'

const DECOR_FILES = import.meta.glob('./assets/d*.webp', { eager: true, import: 'default' }) as Record<string, string>
const BOT_FILES = import.meta.glob('./assets/bot-*.webp', { eager: true, import: 'default' }) as Record<string, string>
const DECOR = MAP.decor
const DECOR_BY_ID = new Map(DECOR.map(d => [d.id, d]))

const FRAME = 96
const ANCHOR = { x: 48, y: 82 }
const FRAME_MS = 120
const MOB_HEIGHT = 84
/** Сколько карты по высоте видно на экране: ближе — крупнее персонажи. */
const VIEW_HEIGHT = 620
const PING_MS = 30_000

type Target =
  | { type: 'node'; id: string }
  | { type: 'mob'; id: string }
  | { type: 'player'; id: string }
  | { type: 'exit' }
type Pending = { target: Target; tries: number }

const images = new Map<string, HTMLImageElement>()
function image(src: string) {
  let img = images.get(src)
  if (!img) {
    img = new Image()
    img.decoding = 'async'
    img.src = src
    images.set(src, img)
  }
  return img
}
const ready = (img: HTMLImageElement) => img.complete && img.naturalWidth > 0
const decorSrc = (file: string) => DECOR_FILES[`./assets/${file}`]
const botSrc = (kind: string) => BOT_FILES[`./assets/bot-${kind}.webp`]

function direction(dir: Point) {
  if (Math.abs(dir.x) > Math.abs(dir.y)) return dir.x < 0 ? 1 : 2
  return dir.y < 0 ? 3 : 0
}

const errorText = (error: unknown) => error instanceof Error ? error.message : 'Не получилось'

export function OutskirtsPage() {
  const navigate = useNavigate()
  const qc = useQueryClient()
  const canvas = useRef<HTMLCanvasElement>(null)
  const box = useRef<HTMLDivElement>(null)
  const socket = useRef<Socket | null>(null)
  const world = useRef({
    me: '',
    speed: 140,
    reach: 72,
    offset: 0,
    walkers: new Map<string, OutskirtsWalker>(),
    facing: new Map<string, number>(),
    nodes: new Map<string, OutskirtsNode>(),
    mobs: new Map<string, OutskirtsMob>(),
    hover: null as Target | null,
    pending: null as Pending | null,
    busy: false,
    marker: null as { at: Point; t: number } | null,
  })
  const [status, setStatus] = useState<'loading' | 'ready' | 'error'>('loading')
  const [error, setError] = useState('')
  const [quota, setQuota] = useState<OutskirtsState['quota'] | null>(null)
  const [note, setNote] = useState<{ text: string; tone: 'ok' | 'bad' } | null>(null)
  const [online, setOnline] = useState(0)
  const [hoverLabel, setHoverLabel] = useState('')

  const say = useCallback((text: string, tone: 'ok' | 'bad' = 'ok') => setNote({ text, tone }), [])
  useEffect(() => {
    if (!note) return
    const timer = window.setTimeout(() => setNote(null), 4500)
    return () => window.clearTimeout(timer)
  }, [note])

  const serverNow = () => Date.now() + world.current.offset
  const whereIs = useCallback((w: OutskirtsWalker) => positionAlong(w.path, serverNow() - w.at, world.current.speed), [])

  const accept = useCallback((state: OutskirtsState) => {
    const w = world.current
    w.me = state.me
    w.speed = state.speed
    w.reach = state.reach
    w.offset = state.now - Date.now()
    w.walkers = new Map(state.players.map(p => [p.id, p]))
    w.nodes = new Map(state.nodes.map(n => [n.id, n]))
    w.mobs = new Map(state.mobs.map(m => [m.id, m]))
    w.pending = null
    setQuota(state.quota)
    setOnline(state.players.length)
    setStatus('ready')
  }, [])

  // ── Сокет: вход, события, пульс, выход ──────────────────
  useEffect(() => {
    const [sock, release] = holdSocket()
    socket.current = sock
    if (!sock) {
      setStatus('error')
      setError('Нет связи с сервером. Обновите страницу.')
      return release
    }
    const w = world.current
    const join = () => sock.emit('outskirts:join', (ack: { ok: boolean; error?: string; state?: OutskirtsState }) => {
      if (ack.ok && ack.state) accept(ack.state)
      else { setStatus('error'); setError(ack.error ?? 'Не пустили в пригород') }
    })
    const onMoved = (walker: OutskirtsWalker) => { w.walkers.set(walker.id, walker); setOnline(w.walkers.size) }
    const onGone = ({ id }: { id: string }) => {
      w.walkers.delete(id)
      setOnline(w.walkers.size)
      if (id === w.me && !w.busy) join()
    }
    const onNode = (node: OutskirtsNode & { name?: string }) => { w.nodes.set(node.id, { ...node, name: node.name ?? '' }) }
    const onTaken = ({ id }: { id: string }) => { w.nodes.delete(id) }
    const onMob = (mob: OutskirtsMob) => { w.mobs.set(mob.id, mob) }
    const onMobGone = ({ id }: { id: string }) => { w.mobs.delete(id) }
    const onAttacked = ({ battleId, by }: { battleId: string; by: string }) => {
      w.busy = true
      void qc.invalidateQueries({ queryKey: ['character', 'me'] })
      say(`На вас напал ${by}!`, 'bad')
      navigate(`/battle/${battleId}`)
    }
    sock.on('outskirts:moved', onMoved)
    sock.on('outskirts:gone', onGone)
    sock.on('outskirts:node', onNode)
    sock.on('outskirts:taken', onTaken)
    sock.on('outskirts:mob', onMob)
    sock.on('outskirts:mob-gone', onMobGone)
    sock.on('outskirts:attacked', onAttacked)
    const offConnect = onChatConnect(join)
    if (sock.connected) join()
    const ping = window.setInterval(() => {
      sock.emit('outskirts:ping', (ack: { ok: boolean }) => { if (!ack.ok && !w.busy) join() })
    }, PING_MS)
    return () => {
      window.clearInterval(ping)
      offConnect()
      sock.off('outskirts:moved', onMoved)
      sock.off('outskirts:gone', onGone)
      sock.off('outskirts:node', onNode)
      sock.off('outskirts:taken', onTaken)
      sock.off('outskirts:mob', onMob)
      sock.off('outskirts:mob-gone', onMobGone)
      sock.off('outskirts:attacked', onAttacked)
      sock.emit('outskirts:leave')
      release()
      socket.current = null
    }
  }, [accept, navigate, qc, say])

  // ── Ходьба ──────────────────────────────────────────────
  const walkTo = useCallback((to: Point, stop = 0): boolean => {
    const w = world.current
    const me = w.walkers.get(w.me)
    const sock = socket.current
    if (!me || !sock) return false
    const here = whereIs(me).at
    let path = findPath(here, to)
    if (!path) { say('Туда не пройти', 'bad'); return false }
    if (stop > 0) path = trimEnd(path, stop)
    if (path.length < 2) path = [here, here]
    const next = { ...me, path, at: serverNow() }
    w.walkers.set(w.me, next)
    sock.emit('outskirts:walk', path, (ack: { ok: boolean; error?: string; walker?: OutskirtsWalker }) => {
      if (ack.ok && ack.walker) w.walkers.set(w.me, ack.walker)
      else {
        say(ack.error ?? 'Не получилось пройти', 'bad')
        w.pending = null
        // Сервер не принял путь — встаём там, где он нас считает.
        sock.emit('outskirts:join', (again: { ok: boolean; state?: OutskirtsState }) => { if (again.ok && again.state) accept(again.state) })
      }
    })
    return true
  }, [accept, say, whereIs])

  const targetPoint = useCallback((target: Target): Point | null => {
    const w = world.current
    if (target.type === 'node') return w.nodes.get(target.id) ?? null
    if (target.type === 'mob') return w.mobs.get(target.id) ?? null
    if (target.type === 'player') {
      const p = w.walkers.get(target.id)
      return p ? whereIs(p).at : null
    }
    return null
  }, [whereIs])

  /** Подошли — делаем то, за чем шли. */
  const act = useCallback(async (target: Target) => {
    const w = world.current
    if (w.busy) return
    w.busy = true
    try {
      if (target.type === 'node') {
        const found = await outskirtsApi.collect(target.id)
        w.nodes.delete(target.id)
        setQuota(q => q ? { ...q, left: found.left } : q)
        say(`Подобрал: ${found.name}${found.amount > 1 ? ` ×${found.amount}` : ''}`)
        void qc.invalidateQueries({ queryKey: ['resources'] })
        w.busy = false
        return
      }
      if (target.type === 'mob') {
        const mob = w.mobs.get(target.id)
        if (!mob) { w.busy = false; return }
        const yes = await askConfirm(`${mob.name}: ${mob.stronger ? 'бандит, сильнее вас' : 'по силам'}. Подраться?`)
        if (!yes) { w.busy = false; return }
        const result = await outskirtsApi.fight(target.id)
        void qc.invalidateQueries({ queryKey: ['character', 'me'] })
        navigate(`/battle/${result.battleId}`)
        return
      }
      if (target.type === 'player') {
        const p = w.walkers.get(target.id)
        if (!p) { w.busy = false; return }
        const yes = await askConfirm(`Напасть на ${p.nick} (${p.level} ур.)? Начнётся дуэль.`)
        if (!yes) { w.busy = false; return }
        const result = await outskirtsApi.attack(target.id)
        void qc.invalidateQueries({ queryKey: ['character', 'me'] })
        navigate(`/battle/${result.battleId}`)
      }
    } catch (err) {
      say(errorText(err), 'bad')
      if (target.type === 'node') w.nodes.delete(target.id)
      w.busy = false
    }
  }, [navigate, qc, say])

  const handleClick = useCallback((event: React.MouseEvent<HTMLCanvasElement>) => {
    const w = world.current
    if (status !== 'ready' || w.busy) return
    const view = viewRef.current
    const rect = event.currentTarget.getBoundingClientRect()
    const p = { x: view.x + (event.clientX - rect.left) / view.zoom, y: view.y + (event.clientY - rect.top) / view.zoom }
    const hit = hitTest(p)
    w.marker = { at: p, t: performance.now() }
    if (hit) {
      const at = targetPoint(hit)
      if (!at) return
      w.pending = { target: hit, tries: 0 }
      walkTo(at, w.reach * 0.6)
      return
    }
    const exit = exitAt(p)
    w.pending = exit ? { target: { type: 'exit' }, tries: 0 } : null
    walkTo(exit ? { x: exit.x + exit.w / 2, y: exit.y + exit.h / 2 } : p)
  }, [status, targetPoint, walkTo]) // eslint-disable-line react-hooks/exhaustive-deps

  // ── Попадание по объектам ───────────────────────────────
  const hitTest = (p: Point): Target | null => {
    const w = world.current
    for (const walker of w.walkers.values()) {
      if (walker.id === w.me) continue
      const at = whereIs(walker).at
      if (p.x > at.x - 26 && p.x < at.x + 26 && p.y > at.y - 80 && p.y < at.y + 8) return { type: 'player', id: walker.id }
    }
    for (const mob of w.mobs.values()) {
      if (p.x > mob.x - 26 && p.x < mob.x + 26 && p.y > mob.y - MOB_HEIGHT && p.y < mob.y + 8) return { type: 'mob', id: mob.id }
    }
    for (const node of w.nodes.values()) {
      const d = DECOR_BY_ID.get(node.sprite)
      const hw = Math.max(18, (d?.w ?? 40) / 2 + 8), hh = Math.max(24, (d?.h ?? 30) + 10)
      if (p.x > node.x - hw && p.x < node.x + hw && p.y > node.y - hh && p.y < node.y + 10) return { type: 'node', id: node.id }
    }
    return null
  }

  const handleMove = (event: React.MouseEvent<HTMLCanvasElement>) => {
    const view = viewRef.current
    const rect = event.currentTarget.getBoundingClientRect()
    const p = { x: view.x + (event.clientX - rect.left) / view.zoom, y: view.y + (event.clientY - rect.top) / view.zoom }
    const hit = hitTest(p)
    const w = world.current
    w.hover = hit
    event.currentTarget.style.cursor = hit ? 'pointer' : exitAt(p) ? 'alias' : 'default'
    let label = ''
    if (hit?.type === 'node') label = `${w.nodes.get(hit.id)?.name ?? ''}: подобрать`
    else if (hit?.type === 'mob') { const m = w.mobs.get(hit.id); label = m ? `${m.name}${m.stronger ? ' (сильнее вас)' : ''}: подраться` : '' }
    else if (hit?.type === 'player') { const pl = w.walkers.get(hit.id); label = pl ? `${pl.nick}, ${pl.level} ур.: напасть` : '' }
    else if (exitAt(p)) label = 'В город'
    setHoverLabel(label)
  }

  // ── Кадр ────────────────────────────────────────────────
  const viewRef = useRef({ x: 0, y: 0, zoom: 1 })
  useEffect(() => {
    if (status !== 'ready') return
    const el = canvas.current
    const wrap = box.current
    if (!el || !wrap) return
    const ctx = el.getContext('2d')
    if (!ctx) return
    let frame = 0
    const groundImg = image(ground)
    const sheet = image(walkSheet)
    for (const d of DECOR) image(decorSrc(d.file))
    const flat = DECOR.filter(d => d.flat)
    const standing = DECOR.filter(d => !d.flat)

    const draw = (t: number) => {
      frame = requestAnimationFrame(draw)
      const w = world.current
      const dpr = Math.min(2, window.devicePixelRatio || 1)
      const cw = wrap.clientWidth, ch = wrap.clientHeight
      if (el.width !== Math.round(cw * dpr) || el.height !== Math.round(ch * dpr)) {
        el.width = Math.round(cw * dpr)
        el.height = Math.round(ch * dpr)
      }
      const zoom = Math.max(0.5, Math.min(1.4, ch / VIEW_HEIGHT, cw / 760))
      const me = w.walkers.get(w.me)
      const myPos = me ? whereIs(me) : null
      const center = myPos?.at ?? MAP.spawn
      const viewW = cw / zoom, viewH = ch / zoom
      const vx = Math.max(0, Math.min(MAP.w - viewW, center.x - viewW / 2))
      const vy = Math.max(0, Math.min(MAP.h - viewH, center.y - viewH / 2))
      viewRef.current = { x: vx, y: vy, zoom }

      ctx.setTransform(1, 0, 0, 1, 0, 0)
      ctx.fillStyle = '#3f4a2c'
      ctx.fillRect(0, 0, el.width, el.height)
      ctx.setTransform(dpr * zoom, 0, 0, dpr * zoom, -vx * dpr * zoom, -vy * dpr * zoom)
      ctx.imageSmoothingEnabled = true
      if (ready(groundImg)) ctx.drawImage(groundImg, 0, 0, MAP.w, MAP.h)
      for (const d of flat) {
        const img = image(decorSrc(d.file))
        if (ready(img)) ctx.drawImage(img, d.x, d.y, d.w, d.h)
      }

      // Метка, куда кликнули.
      if (w.marker && t - w.marker.t < 600) {
        const k = (t - w.marker.t) / 600
        ctx.strokeStyle = `rgba(255, 240, 190, ${1 - k})`
        ctx.lineWidth = 2
        ctx.beginPath()
        ctx.ellipse(w.marker.at.x, w.marker.at.y, 8 + k * 10, 4 + k * 5, 0, 0, Math.PI * 2)
        ctx.stroke()
      }

      type Item = { y: number; draw: () => void }
      const items: Item[] = []
      for (const d of standing) {
        const img = image(decorSrc(d.file))
        items.push({ y: d.y + d.h, draw: () => { if (ready(img)) ctx.drawImage(img, d.x, d.y, d.w, d.h) } })
      }
      const pulse = 0.42 + 0.14 * Math.sin(t / 350)
      for (const node of w.nodes.values()) {
        const d = DECOR_BY_ID.get(node.sprite)
        if (!d) continue
        const img = image(decorSrc(d.file))
        const lit = w.hover?.type === 'node' && w.hover.id === node.id
        items.push({ y: node.y, draw: () => {
          ctx.fillStyle = `rgba(255, 226, 120, ${lit ? 0.6 : pulse})`
          ctx.beginPath()
          ctx.ellipse(node.x, node.y - d.h * 0.35, d.w / 2 + 10, d.h * 0.45 + 8, 0, 0, Math.PI * 2)
          ctx.fill()
          if (ready(img)) {
            if (lit) ctx.filter = 'brightness(1.3)'
            ctx.drawImage(img, node.x - d.w / 2, node.y - d.h, d.w, d.h)
            ctx.filter = 'none'
          }
        } })
      }
      for (const mob of w.mobs.values()) {
        const img = image(botSrc(mob.kind))
        const lit = w.hover?.type === 'mob' && w.hover.id === mob.id
        items.push({ y: mob.y, draw: () => {
          ctx.fillStyle = 'rgba(0, 0, 0, .28)'
          ctx.beginPath()
          ctx.ellipse(mob.x, mob.y, 20, 7, 0, 0, Math.PI * 2)
          ctx.fill()
          if (!ready(img)) return
          const h = MOB_HEIGHT, wd = img.naturalWidth * h / img.naturalHeight
          if (lit) ctx.filter = 'brightness(1.25)'
          ctx.drawImage(img, mob.x - wd / 2, mob.y - h, wd, h)
          ctx.filter = 'none'
        } })
      }
      const labels: Array<{ x: number; y: number; text: string; mine: boolean }> = []
      for (const walker of w.walkers.values()) {
        const pos = walker.id === w.me && myPos ? myPos : whereIs(walker)
        let row = w.facing.get(walker.id) ?? 0
        if (pos.dir.x || pos.dir.y) { row = direction(pos.dir); w.facing.set(walker.id, row) }
        const col = pos.moving ? Math.floor(t / FRAME_MS) % 4 : 0
        const lit = w.hover?.type === 'player' && w.hover.id === walker.id
        const mine = walker.id === w.me
        labels.push({ x: pos.at.x, y: pos.at.y - 86, text: `${walker.nick} [${walker.level}]`, mine })
        items.push({ y: pos.at.y, draw: () => {
          ctx.fillStyle = mine ? 'rgba(255, 236, 160, .45)' : 'rgba(0, 0, 0, .28)'
          ctx.beginPath()
          ctx.ellipse(pos.at.x, pos.at.y, 18, 6, 0, 0, Math.PI * 2)
          ctx.fill()
          if (!ready(sheet)) return
          if (lit) ctx.filter = 'brightness(1.25)'
          ctx.drawImage(sheet, col * FRAME, row * FRAME, FRAME, FRAME, pos.at.x - ANCHOR.x, pos.at.y - ANCHOR.y, FRAME, FRAME)
          ctx.filter = 'none'
        } })
      }
      items.sort((a, b) => a.y - b.y)
      for (const item of items) item.draw()

      // Ники — поверх всего и одним размером при любом приближении.
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0)
      ctx.font = '600 12px "PT Sans", Arial, sans-serif'
      ctx.textAlign = 'center'
      ctx.lineWidth = 3
      ctx.lineJoin = 'round'
      for (const label of labels) {
        const sx = (label.x - vx) * zoom, sy = (label.y - vy) * zoom
        ctx.strokeStyle = 'rgba(20, 16, 10, .85)'
        ctx.strokeText(label.text, sx, sy)
        ctx.fillStyle = label.mine ? '#ffe9a6' : '#f4ede4'
        ctx.fillText(label.text, sx, sy)
      }

      // Дошли до цели — действуем; цель ушла — догоняем (до трёх раз).
      const pending = w.pending
      if (pending && myPos && !myPos.moving && !w.busy) {
        if (pending.target.type === 'exit') {
          w.pending = null
          if (exitAt(myPos.at)) navigate('/')
        } else {
          const at = targetPoint(pending.target)
          if (!at) { w.pending = null; return }
          if (Math.hypot(at.x - myPos.at.x, at.y - myPos.at.y) <= w.reach + 10) {
            w.pending = null
            void act(pending.target)
          } else if (pending.tries < 3) {
            pending.tries += 1
            walkTo(at, w.reach * 0.6)
          } else {
            w.pending = null
          }
        }
      }
    }
    frame = requestAnimationFrame(draw)
    return () => cancelAnimationFrame(frame)
  }, [status, act, navigate, targetPoint, walkTo, whereIs])

  if (status === 'error') {
    return (
      <div className="viewport__content" role="region" aria-label="Пригород">
        <div className="viewport__head"><h1 className="viewport__title">Пригород</h1></div>
        <p className="outskirts-error">{error}</p>
        <p><Link to="/">Вернуться в город</Link></p>
      </div>
    )
  }

  return (
    <div className="viewport__content outskirts-view" role="region" aria-label="Пригород">
      {/* №226: полоса над картой, а не поверх неё — надпись закрывала угол карты (лес). */}
      <div className="outskirts-hud">
        <h1 className="outskirts-hud__title">Пригород</h1>
        {quota && <span>Находок сегодня: {quota.left} из {quota.perDay}</span>}
        <span>Здесь сейчас: {online}</span>
        <Link to="/" className="outskirts-home">В город</Link>
      </div>
      <div className="outskirts-map" ref={box}>
        <canvas
          ref={canvas}
          className="outskirts-canvas"
          aria-label="Карта пригорода: нажмите на землю, чтобы идти, на находку, бота или игрока — чтобы подойти"
          onClick={handleClick}
          onMouseMove={handleMove}
          onMouseLeave={() => { world.current.hover = null; setHoverLabel('') }}
        />
        {hoverLabel && <div className="outskirts-hint">{hoverLabel}</div>}
        {note && <div className={`outskirts-note is-${note.tone}`} role="status">{note.text}</div>}
        {status === 'loading' && <div className="outskirts-loading">Идём за город…</div>}
      </div>
    </div>
  )
}
