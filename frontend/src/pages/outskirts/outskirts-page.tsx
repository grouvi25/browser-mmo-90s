// =============================================================
// Пригород (Дима 02.12, 08.12): карта художника, по которой ходит персонаж.
// Клик по земле — идёт туда; по находке — подходит и поднимает; по боту —
// подходит и дерётся; по другому игроку — подходит и нападает. Остальных
// игроков видно вживую: маршруты приходят через сокет, каждый кадр
// персонаж рисуется там, где он по маршруту сейчас.
//
// Найденное ложится в мешок и попадает на склад, только когда игрок подошёл к
// воротам и нажал «В город» (Дима 08.12): до этого мешок можно отобрать
// нападением. У ворот тихий пятачок, там не нападают.
//
// Находку добывают (Дима 09.12): подойти, 3 минуты стоять рядом, нужен свой
// инструмент — топор, кирка или рукавицы. Пошёл — добыча брошена. «Выйти» —
// откуда угодно, но мешок пропадает.
//
// Карта рисуется на canvas: предметы декора, находки, боты и игроки сортируются
// по глубине (ниже на экране — ближе). Мир большой (Дима 27.12: 4 района,
// 45 участков), поэтому земля и предметы грузятся и рисуются только вокруг экрана.
// =============================================================
import { useCallback, useEffect, useRef, useState } from 'react'
import { Link, useNavigate } from 'react-router-dom'
import { useQueryClient } from '@tanstack/react-query'
import type { Socket } from 'socket.io-client'
import { holdSocket, onChatConnect } from '../../shared/lib/chat-socket'
import { outskirtsApi, type OutskirtsBagItem, type OutskirtsMining, type OutskirtsMob, type OutskirtsNode, type OutskirtsState, type OutskirtsTool, type OutskirtsWalker } from '../../shared/api/outskirts.api'
import { OutskirtsSatchel } from './outskirts-satchel'
import { OutskirtsMinimap, type MinimapView } from './outskirts-minimap'
import { askConfirm } from '../../widgets/ask-text/ask-text'
import { DECOR, MAP, ROOM_MIN, cameraAt, cameraStep, decorIn, exitAt, findPath, positionAlong, strollAt, trimEnd, type Decor, type Point } from './outskirts-geo'
import './outskirts.css'

const DECOR_FILES = import.meta.glob('./assets/d*.webp', { eager: true, import: 'default' }) as Record<string, string>
const GROUND_FILES = import.meta.glob('./assets/ground-*.webp', { eager: true, import: 'default' }) as Record<string, string>
/** Мир целиком мелко (пока грузится земля) и огонь в бочке. */
const WORLD_FILES = import.meta.glob(['./assets/world.webp', './assets/flame.webp'], { eager: true, import: 'default' }) as Record<string, string>
// Анимации Димы 09.12 (tools/art/outskirts-anim.py): ходьба игроков m1–m3, w1–w3, ботов b1–b3 и врагов v1–v3,
// добыча игроков act-*.
const WALK_FILES = import.meta.glob('./assets/walk-*.webp', { eager: true, import: 'default' }) as Record<string, string>
const ACT_FILES = import.meta.glob('./assets/act-*.webp', { eager: true, import: 'default' }) as Record<string, string>
/** Топор и кирка за плечом при ходьбе (№233): в листах ходьбы инструмента нет, рисуем поверх. */
const TOOL_FILES = import.meta.glob('./assets/tool-*.webp', { eager: true, import: 'default' }) as Record<string, string>
/** Картинка находки по её номеру (sprites в balance.config на сервере). */
const SPRITE_BY_ID = new Map([...MAP.sprites].reverse().map(s => [s.id, s]))
/** Насколько персонаж шире точки, где стоит: столько сбоку от опоры он ещё задевает предмет. */
const BODY = 30
/**
 * Глубина того, кто стоит в (x, y). Обычно — y ног. Но если он сбоку от опоры
 * предмета на её уровне, рисуем его перед предметом: иначе край гаража или
 * лавки, нарисованный поверх, режет его пополам.
 * around — предметы рядом с экраном.
 */
function depth(x: number, y: number, around: Decor[]): number {
  let key = y
  for (const { foot, y: top, h } of around) {
    if (!foot) continue
    const bottom = top + h
    if (y >= foot[1] && y < bottom && x >= foot[0] - BODY && x <= foot[2] + BODY) key = Math.max(key, bottom + 0.5)
  }
  return key
}

const FRAME = 96
const ANCHOR = { x: 48, y: 82 }
const FRAME_MS = 120
/** Центр инструмента в кадре по строкам листа (вниз, влево, вправо, вверх): со спины он поверх фигуры, иначе за плечом. */
const CARRY = [{ x: 58, y: 32, flip: false, over: false }, { x: 56, y: 34, flip: false, over: false }, { x: 40, y: 34, flip: true, over: false }, { x: 50, y: 39, flip: false, over: true }]
/** Файл вдвое крупнее, чем на карте: не мылится при приближении. */
const TOOL_SCALE = 0.5
/** Боты ходят вдвое медленнее игрока — и шагают реже. */
const MOB_FRAME_MS = 180
/** Кадр стойки: ноги вместе (нулевой — широкий шаг). */
const STAND_COL = 1
const MOB_HEIGHT = 84
/** Сколько карты по высоте видно на экране: ближе — крупнее персонажи. */
const VIEW_HEIGHT = 620
/** Камера догоняет игрока на переходе между кусками не быстрее стольких px карты в секунду. */
const CAMERA_SPEED = 900
const PING_MS = 30_000
/** После входа — несколько быстрых пульсов, чтобы точнее поймать время сервера. */
const SYNC_BURST = [400, 1200, 2500]
/** Запас к радиусу ворот на задержку сети (на сервере — так же). */
const GATE_SLACK = 40

type Target =
  | { type: 'node'; id: string }
  | { type: 'mob'; id: string }
  | { type: 'player'; id: string }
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
/** Земля рядом с экраном: дальние куски отпускаем — весь мир в памяти телефона не поместится. */
const GROUND_AHEAD = 500
const GROUND_KEEP = 3200
/** За сколько px до экрана начинаем грузить картинки предметов. */
const DECOR_AHEAD = 700
const WORLD_IMAGE = WORLD_FILES['./assets/world.webp']
const FLAME_IMAGE = WORLD_FILES['./assets/flame.webp']
const spriteSrc = (file: string) => DECOR_FILES[`./assets/${file}`]
const walkSrc = (look: string) => WALK_FILES[`./assets/walk-${look}.webp`] ?? WALK_FILES['./assets/walk-m1.webp']
const actSrc = (look: string) => ACT_FILES[`./assets/act-${look}.webp`] ?? ACT_FILES['./assets/act-m1.webp']
/** Добыча: кадры 128×128, строки — топор, кирка, подбор с земли; точка у ног 64,107; смотрит вниз-вправо. */
const ACT = { frame: 128, anchor: { x: 64, y: 107 }, ms: [200, 230, 130, 260], pause: 450 }
const ACT_ROW: Record<string, number> = { wood: 0, stone: 1, scrap: 2 }
const ACT_CYCLE = ACT.ms.reduce((a, b) => a + b, 0) + ACT.pause
/** Кадр замаха: проигрываем по кругу с короткой передышкой, пока идёт добыча. */
function actFrame(t: number): number {
  let left = t % ACT_CYCLE
  for (let i = 0; i < ACT.ms.length; i++) {
    if (left < ACT.ms[i]) return i
    left -= ACT.ms[i]
  }
  return ACT.ms.length - 1
}

function direction(dir: Point) {
  if (Math.abs(dir.x) > Math.abs(dir.y)) return dir.x < 0 ? 1 : 2
  return dir.y < 0 ? 3 : 0
}

const errorText = (error: unknown) => error instanceof Error ? error.message : 'Не получилось'

/** Расстояние до ворот: до точки въезда или до проёма в заборе. Та же формула, что на сервере. */
function gateDistance(p: Point) {
  const toSpawn = Math.hypot(p.x - MAP.spawn.x, p.y - MAP.spawn.y)
  const toExit = Math.min(...MAP.exits.map(e => Math.hypot(
    p.x - Math.max(e.x, Math.min(p.x, e.x + e.w)),
    p.y - Math.max(e.y, Math.min(p.y, e.y + e.h)),
  )))
  return Math.min(toSpawn, toExit)
}

/** Мини-карта (№228, №233): показана или спрятана — помним между заходами. */
const MINIMAP_KEY = 'outskirts:minimap'
function minimapStored(): boolean {
  try { return localStorage.getItem(MINIMAP_KEY) !== 'off' } catch { return true }
}

const samePath = (a: Point[], b: Point[]) => a.length === b.length && a.every((p, i) => Math.abs(p.x - b[i].x) <= 2 && Math.abs(p.y - b[i].y) <= 2)
const clock = (sec: number) => `${Math.floor(sec / 60)}:${String(sec % 60).padStart(2, '0')}`
const bagCount = (bag: OutskirtsBagItem[]) => bag.reduce((sum, item) => sum + item.amount, 0)
const bagText = (bag: OutskirtsBagItem[]) => bag.map(item => `${item.name}${item.amount > 1 ? ` ×${item.amount}` : ''}`).join(', ')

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
    offsetTarget: 0,
    /** Самая быстрая из замеренных пересылок: по ней время сервера точнее всего. */
    bestRtt: Infinity,
    gate: { x: MAP.spawn.x, y: MAP.spawn.y, radius: 120, safeRadius: 220 },
    atGate: false,
    mining: null as OutskirtsMining | null,
    mineSec: 180,
    tools: [] as OutskirtsTool[],
    /** Последнее показанное «осталось секунд» добычи: обновляем экран раз в секунду. */
    mineShown: -1,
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
  const [bag, setBag] = useState<OutskirtsBagItem[]>([])
  const [atGate, setAtGate] = useState(false)
  const [leaving, setLeaving] = useState(false)
  const [tools, setTools] = useState<OutskirtsTool[]>([])
  const [mineLeft, setMineLeft] = useState<{ name: string; sec: number; total: number } | null>(null)
  const [satchel, setSatchel] = useState(false)
  const [minimap, setMinimap] = useState(minimapStored)
  /** Страница открыта до смены карты: поможет только обновление. */
  const [outdated, setOutdated] = useState(false)
  const [hoverLabel, setHoverLabel] = useState('')

  useEffect(() => {
    try { localStorage.setItem(MINIMAP_KEY, minimap ? 'on' : 'off') } catch { /* приватный режим: просто не запомним */ }
  }, [minimap])

  const say = useCallback((text: string, tone: 'ok' | 'bad' = 'ok') => setNote({ text, tone }), [])
  useEffect(() => {
    if (!note) return
    const timer = window.setTimeout(() => setNote(null), 4500)
    return () => window.clearTimeout(timer)
  }, [note])

  const serverNow = () => Date.now() + world.current.offset
  const whereIs = useCallback((w: OutskirtsWalker) => positionAlong(w.path, serverNow() - w.at, world.current.speed), [])

  /** Время сервера: now пришло примерно посередине между отправкой и ответом. */
  const syncClock = useCallback((now: number, sentAt: number) => {
    const w = world.current
    const back = Date.now()
    const rtt = back - sentAt
    // Медленный ответ врёт сильнее быстрого: берём лучший замер (с допуском).
    if (rtt > w.bestRtt * 1.5 + 20) return
    const first = !Number.isFinite(w.bestRtt)
    w.bestRtt = Math.min(w.bestRtt, rtt)
    w.offsetTarget = now - (sentAt + back) / 2
    // Первая сверка или большой разрыв — ставим сразу, мелкие поправки догоняет кадр.
    if (first || Math.abs(w.offsetTarget - w.offset) > 1000) w.offset = w.offsetTarget
  }, [])

  const accept = useCallback((state: OutskirtsState, sentAt?: number) => {
    const w = world.current
    w.me = state.me
    w.speed = state.speed
    w.reach = state.reach
    w.gate = state.gate
    if (sentAt !== undefined) syncClock(state.now, sentAt)
    else if (!Number.isFinite(w.bestRtt)) w.offset = w.offsetTarget = state.now - Date.now()
    w.walkers = new Map(state.players.map(p => [p.id, p]))
    w.nodes = new Map(state.nodes.map(n => [n.id, n]))
    w.mobs = new Map(state.mobs.map(m => [m.id, m]))
    w.pending = null
    w.mining = state.mining
    w.mineSec = state.mineSec
    w.tools = state.tools
    w.mineShown = -1
    if (!state.mining) setMineLeft(null)
    setTools(state.tools)
    setQuota(state.quota)
    setBag(state.bag)
    setOnline(state.players.length)
    setStatus('ready')
  }, [syncClock])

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
    const ping = () => {
      const sentAt = Date.now()
      sock.emit('outskirts:ping', (ack: { ok: boolean; now?: number }) => {
        if (ack.now) syncClock(ack.now, sentAt)
        if (!ack.ok && !w.busy) join()
      })
    }
    const burst: number[] = []
    const join = () => {
      const sentAt = Date.now()
      sock.emit('outskirts:join', MAP.id, (ack: { ok: boolean; reload?: boolean; error?: string; state?: OutskirtsState }) => {
        if (ack.ok && ack.state) {
          accept(ack.state, sentAt)
          for (const ms of SYNC_BURST) burst.push(window.setTimeout(ping, ms))
        } else { setStatus('error'); setOutdated(!!ack.reload); setError(ack.error ?? 'Не пустили в пригород') }
      })
    }
    const onMoved = (walker: OutskirtsWalker) => {
      // Своё эхо с тем же маршрутом не берём: у себя мы уже идём, иначе персонаж дёрнется назад.
      const mine = walker.id === w.me ? w.walkers.get(w.me) : undefined
      if (mine && samePath(mine.path, walker.path)) return
      w.walkers.set(walker.id, walker)
      setOnline(w.walkers.size)
    }
    const onGone = ({ id }: { id: string }) => {
      w.walkers.delete(id)
      setOnline(w.walkers.size)
      if (id === w.me && !w.busy) join()
    }
    const onNode = (node: OutskirtsNode & { name?: string }) => { w.nodes.set(node.id, { ...node, name: node.name ?? '' }) }
    const onTaken = ({ id }: { id: string }) => { w.nodes.delete(id) }
    const onMob = (mob: OutskirtsMob) => { w.mobs.set(mob.id, mob) }
    const onMobGone = ({ id }: { id: string }) => { w.mobs.delete(id) }
    const onMining = ({ id, by }: { id: string; by: string | null }) => {
      const node = w.nodes.get(id)
      if (node) w.nodes.set(id, { ...node, busyBy: by })
      // Взялся за дерево или камень — этот инструмент и понесёт дальше.
      const walker = by ? w.walkers.get(by) : undefined
      if (walker && node && TOOL_FILES[`./assets/tool-${node.kind}.webp`]) w.walkers.set(walker.id, { ...walker, tool: node.kind })
    }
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
    sock.on('outskirts:mining', onMining)
    sock.on('outskirts:attacked', onAttacked)
    const offConnect = onChatConnect(join)
    if (sock.connected) join()
    const pulse = window.setInterval(ping, PING_MS)
    // Вернулись на вкладку — сразу сверяемся: если сервер успел убрать с карты, войдём заново.
    const onVisible = () => { if (document.visibilityState === 'visible') ping() }
    document.addEventListener('visibilitychange', onVisible)
    return () => {
      window.clearInterval(pulse)
      document.removeEventListener('visibilitychange', onVisible)
      for (const timer of burst) window.clearTimeout(timer)
      offConnect()
      sock.off('outskirts:moved', onMoved)
      sock.off('outskirts:gone', onGone)
      sock.off('outskirts:node', onNode)
      sock.off('outskirts:taken', onTaken)
      sock.off('outskirts:mob', onMob)
      sock.off('outskirts:mob-gone', onMobGone)
      sock.off('outskirts:mining', onMining)
      sock.off('outskirts:attacked', onAttacked)
      sock.emit('outskirts:leave')
      release()
      socket.current = null
    }
  }, [accept, navigate, qc, say, syncClock])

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
    // Ушёл от находки — добыча брошена (сервер её тоже снимет).
    const mined = w.mining && w.nodes.get(w.mining.nodeId)
    const end = path[path.length - 1]
    if (w.mining && (!mined || Math.hypot(end.x - mined.x, end.y - mined.y) > w.reach + 40)) { w.mining = null; w.mineShown = -1; setMineLeft(null) }
    sock.emit('outskirts:walk', path, (ack: { ok: boolean; error?: string; walker?: OutskirtsWalker }) => {
      if (ack.ok && ack.walker) {
        // Сервер принял тот же путь — оставляем свой отсчёт, без рывка.
        const mine = w.walkers.get(w.me)
        if (!mine || !samePath(mine.path, ack.walker.path)) w.walkers.set(w.me, ack.walker)
      } else {
        say(ack.error ?? 'Не получилось пройти', 'bad')
        w.pending = null
        // Сервер не принял путь — встаём там, где он нас считает.
        sock.emit('outskirts:join', MAP.id, (again: { ok: boolean; state?: OutskirtsState }) => { if (again.ok && again.state) accept(again.state) })
      }
    })
    return true
  }, [accept, say, whereIs])

  const targetPoint = useCallback((target: Target): Point | null => {
    const w = world.current
    if (target.type === 'node') return w.nodes.get(target.id) ?? null
    if (target.type === 'mob') {
      const mob = w.mobs.get(target.id)
      return mob ? strollAt(mob, serverNow()).at : null
    }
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
        const result = await outskirtsApi.collect(target.id)
        if ('mining' in result) {
          w.mining = result.mining
          w.mineShown = -1
        } else {
          finished(result)
        }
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
        if (p.battle) {
          // Дерётся с ботом: можно посмотреть бой, напасть нельзя.
          w.busy = false
          navigate(`/battle/${p.battle}/watch`)
          return
        }
        const yes = await askConfirm(`Напасть на ${p.nick} (${p.level} ур.)? Начнётся дуэль. Проигравший отдаёт мешок.`)
        if (!yes) { w.busy = false; return }
        const result = await outskirtsApi.attack(target.id)
        void qc.invalidateQueries({ queryKey: ['character', 'me'] })
        navigate(`/battle/${result.battleId}`)
      }
    } catch (err) {
      const text = errorText(err)
      say(text, 'bad')
      // Находку убираем с экрана, только если её правда больше нет.
      if (target.type === 'node' && /подобрали|не поднять/.test(text)) w.nodes.delete(target.id)
      w.busy = false
    }
  }, [navigate, qc, say]) // eslint-disable-line react-hooks/exhaustive-deps

  /** Добыча готова: в мешок. */
  const finished = (found: Extract<Awaited<ReturnType<typeof outskirtsApi.collect>>, { code: string }>) => {
    const w = world.current
    w.nodes.delete(found.nodeId)
    w.mining = null
    w.mineShown = -1
    setMineLeft(null)
    setQuota(q => q && found.left !== null ? { ...q, left: found.left } : q)
    setBag(found.bag)
    setTools(list => list.map(t => t.name === found.tool.name ? { ...t, usesLeft: Math.max(0, t.usesLeft - 1) } : t))
    say(`В мешок: ${found.name}${found.amount > 1 ? ` ×${found.amount}` : ''}${found.tool.usesLeft <= 0 ? `. ${found.tool.name}: сломался` : ''}`)
    // Задача 202: пока добывали, напал бот. Находка уже в мешке, бой идёт.
    if (found.ambush) {
      say(`На вас напал ${found.ambush.bot.name}! Находка в мешке, отбивайтесь.`, 'bad')
      void qc.invalidateQueries({ queryKey: ['character', 'me'] })
      navigate(`/battle/${found.ambush.battleId}`)
    }
  }

  /** «Прекратить» (№230): добычу прерывает только эта кнопка — тап по карте её больше не сбивает. */
  const stopMining = useCallback(async () => {
    const w = world.current
    if (!w.mining) return
    w.mining = null
    w.mineShown = -1
    setMineLeft(null)
    try { await outskirtsApi.stopMining() } catch (err) { say(errorText(err), 'bad') }
  }, [say])

  /** Время вышло — забрать добытое. */
  const finishMining = useCallback(async () => {
    const w = world.current
    const mining = w.mining
    if (!mining || w.busy) return
    w.busy = true
    try {
      const result = await outskirtsApi.collect(mining.nodeId)
      if ('mining' in result) w.mining = result.mining
      else finished(result)
    } catch (err) {
      say(errorText(err), 'bad')
      w.mining = null
      w.mineShown = -1
      setMineLeft(null)
    } finally {
      w.busy = false
    }
  }, [say]) // eslint-disable-line react-hooks/exhaustive-deps

  /** Выйти откуда угодно: мешок пропадает. */
  const abandon = useCallback(async () => {
    const w = world.current
    if (w.busy) return
    if (bag.length && !await askConfirm(`Выйти не через ворота? Всё из мешка пропадёт: ${bagText(bag)}.`)) return
    w.busy = true
    w.pending = null
    setLeaving(true)
    try {
      await outskirtsApi.abandon()
      navigate('/')
    } catch (err) {
      say(errorText(err), 'bad')
      w.busy = false
      setLeaving(false)
    }
  }, [bag, navigate, say])

  /** У ворот: мешок на склад и в город. */
  const goHome = useCallback(async () => {
    const w = world.current
    if (w.busy) return
    w.busy = true
    w.pending = null
    setLeaving(true)
    try {
      const result = await outskirtsApi.home()
      if (result.total) {
        say(`На склад: ${bagText(result.stored)}`)
        void qc.invalidateQueries({ queryKey: ['resources'] })
      }
      navigate('/')
    } catch (err) {
      say(errorText(err), 'bad')
      w.busy = false
      setLeaving(false)
    }
  }, [navigate, qc, say])

  const handleClick = useCallback((event: React.MouseEvent<HTMLCanvasElement>) => {
    const w = world.current
    if (status !== 'ready' || w.busy) return
    const p = mapPoint(event)
    const hit = hitTest(p)
    // Идёт добыча — случайный тап не уводит от находки (№230): уйти можно, нажав «Прекратить».
    if (w.mining) {
      if (!(hit?.type === 'node' && hit.id === w.mining.nodeId)) say('Идёт добыча. Чтобы уйти, нажмите «Прекратить»')
      return
    }
    w.marker = { at: p, t: performance.now() }
    if (hit) {
      const at = targetPoint(hit)
      if (!at) return
      w.pending = { target: hit, tries: 0 }
      walkTo(at, w.reach * 0.6)
      return
    }
    // За воротами теперь тоже карта (дачи и озеро): идём ровно туда, куда нажали.
    w.pending = null
    walkTo(p)
  }, [status, targetPoint, walkTo]) // eslint-disable-line react-hooks/exhaustive-deps

  /**
   * Точка карты под мышью. Сцена игры целиком масштабируется под окно
   * (transform: scale), поэтому экранные пиксели переводим в пиксели холста.
   */
  const mapPoint = (event: React.MouseEvent<HTMLCanvasElement>): Point => {
    const view = viewRef.current
    const el = event.currentTarget
    const rect = el.getBoundingClientRect()
    const sx = rect.width ? el.clientWidth / rect.width : 1
    const sy = rect.height ? el.clientHeight / rect.height : 1
    return { x: view.x + (event.clientX - rect.left) * sx / view.zoom, y: view.y + (event.clientY - rect.top) * sy / view.zoom }
  }

  // ── Попадание по объектам ───────────────────────────────
  const hitTest = (p: Point): Target | null => {
    const w = world.current
    for (const walker of w.walkers.values()) {
      if (walker.id === w.me) continue
      const at = whereIs(walker).at
      if (p.x > at.x - 26 && p.x < at.x + 26 && p.y > at.y - 80 && p.y < at.y + 8) return { type: 'player', id: walker.id }
    }
    for (const mob of w.mobs.values()) {
      const at = strollAt(mob, serverNow()).at
      if (p.x > at.x - 26 && p.x < at.x + 26 && p.y > at.y - MOB_HEIGHT && p.y < at.y + 8) return { type: 'mob', id: mob.id }
    }
    for (const node of w.nodes.values()) {
      const d = SPRITE_BY_ID.get(node.sprite)
      const hw = Math.max(18, (d?.w ?? 40) / 2 + 8), hh = Math.max(24, (d?.h ?? 30) + 10)
      if (p.x > node.x - hw && p.x < node.x + hw && p.y > node.y - hh && p.y < node.y + 10) return { type: 'node', id: node.id }
    }
    return null
  }

  const handleMove = (event: React.MouseEvent<HTMLCanvasElement>) => {
    const p = mapPoint(event)
    const hit = hitTest(p)
    const w = world.current
    w.hover = hit
    event.currentTarget.style.cursor = hit ? 'pointer' : exitAt(p) ? 'alias' : 'default'
    let label = ''
    if (hit?.type === 'node') {
      const node = w.nodes.get(hit.id)
      const tool = node && w.tools.find(t => t.kind === node.kind)
      label = !node ? ''
        : node.busyBy && node.busyBy !== w.me ? `${node.name}: уже добывают`
        : tool && tool.usesLeft <= 0 ? `${node.name}: нужен ${tool.name.toLowerCase()} (Гос магазин)`
        : `${node.name}: добывать ${Math.round(w.mineSec / 60)} мин`
    }
    else if (hit?.type === 'mob') { const m = w.mobs.get(hit.id); label = m ? `${m.name}${m.stronger ? ' (сильнее вас)' : ''}: подраться` : '' }
    else if (hit?.type === 'player') {
      const pl = w.walkers.get(hit.id)
      const quiet = pl && gateDistance(whereIs(pl).at) <= w.gate.safeRadius
      label = pl ? (pl.battle ? `${pl.nick} дерётся с ботом: смотреть бой` : `${pl.nick}, ${pl.level} ур.${pl.away ? ', отошёл' : ''}${quiet ? ' (у ворот не нападают)' : ': напасть'}`) : ''
    } else if (exitAt(p)) label = 'Ворота'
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
    let cam: { x: number; y: number } | null = null
    let lastT = 0
    let warmed: Point | null = null
    // Фон кусками (карта v2, Дима 09.12): рисуем только то, что на экране.
    const tiles = MAP.tiles.map(tile => ({ ...tile, ...MAP.tile, src: GROUND_FILES[`./assets/${tile.file}`] }))
    const overview = image(WORLD_IMAGE)
    const flame = image(FLAME_IMAGE)
    for (const src of [...Object.values(WALK_FILES), ...Object.values(ACT_FILES)]) image(src)
    const fire = MAP.fire && { ...MAP.fire, on: DECOR[MAP.fire.at] }

    const draw = (t: number) => {
      frame = requestAnimationFrame(draw)
      const w = world.current
      const dpr = Math.min(2, window.devicePixelRatio || 1)
      const cw = wrap.clientWidth, ch = wrap.clientHeight
      if (el.width !== Math.round(cw * dpr) || el.height !== Math.round(ch * dpr)) {
        el.width = Math.round(cw * dpr)
        el.height = Math.round(ch * dpr)
      }
      // Экран не больше сплошной части поля: иначе в кадр влезет пустота за краем.
      const zoom = Math.max(0.5, Math.min(1.4, ch / VIEW_HEIGHT, cw / 760), ch / ROOM_MIN.h, cw / ROOM_MIN.w)
      const me = w.walkers.get(w.me)
      const myPos = me ? whereIs(me) : null
      const center = myPos?.at ?? MAP.spawn
      const viewW = cw / zoom, viewH = ch / zoom
      // Камера за игроком, но весь экран всегда над картой: у внутренних углов
      // поля она сдвигается, а на переходе между кусками доезжает плавно и
      // по дороге тоже не заглядывает за край.
      const target = cameraAt({ x: center.x - viewW / 2, y: center.y - viewH / 2 }, viewW, viewH, center)
      const dt = Math.min(100, Math.max(0, t - lastT))
      // Далеко (вход, телепорт, разворот экрана) — сразу на место; рядом — едем без рывков.
      cam = !cam || Math.hypot(target.x - cam.x, target.y - cam.y) > 1500
        ? target
        : cameraStep(cam, target, viewW, viewH, Math.min(1, dt / 1000 * 6), CAMERA_SPEED * dt / 1000)
      lastT = t
      // Часы сервера подводим плавно: скачок поправки сдвигал всех на карте разом.
      w.offset += Math.max(-dt * 0.05, Math.min(dt * 0.05, w.offsetTarget - w.offset))
      const vx = cam.x, vy = cam.y
      viewRef.current = { x: vx, y: vy, zoom }

      ctx.setTransform(1, 0, 0, 1, 0, 0)
      ctx.fillStyle = '#3f4a2c'
      ctx.fillRect(0, 0, el.width, el.height)
      ctx.setTransform(dpr * zoom, 0, 0, dpr * zoom, -vx * dpr * zoom, -vy * dpr * zoom)
      ctx.imageSmoothingEnabled = true
      for (const tile of tiles) {
        // Сколько до куска от края экрана: 0 — он на экране.
        const far = Math.max(tile.x - vx - viewW, vx - tile.x - tile.w, tile.y - vy - viewH, vy - tile.y - tile.h, 0)
        if (far > GROUND_KEEP) { images.delete(tile.src); continue }
        if (far > GROUND_AHEAD) continue
        const img = image(tile.src)
        if (far > 0) continue
        // +1 px внахлёст: иначе на стыке кусков при дробном масштабе видна щель.
        if (ready(img)) ctx.drawImage(img, tile.x, tile.y, tile.w + 1, tile.h + 1)
        // Кусок ещё грузится — пока его место на мелкой картинке мира, размыто.
        else if (ready(overview)) {
          const k = overview.naturalWidth / MAP.w
          ctx.drawImage(overview, tile.x * k, tile.y * k, tile.w * k, tile.h * k, tile.x, tile.y, tile.w + 1, tile.h + 1)
        }
      }
      if (!warmed || Math.hypot(vx - warmed.x, vy - warmed.y) > DECOR_AHEAD / 3) {
        warmed = { x: vx, y: vy }
        for (const d of decorIn({ x: vx - DECOR_AHEAD, y: vy - DECOR_AHEAD, w: viewW + DECOR_AHEAD * 2, h: viewH + DECOR_AHEAD * 2 })) image(spriteSrc(MAP.sprites[d.sprite].file))
      }
      const around = decorIn({ x: vx - 60, y: vy - 60, w: viewW + 120, h: viewH + 120 })
      /** Точка с запасом на рост персонажа видна на экране. */
      const inView = (p: Point) => p.x > vx - 100 && p.x < vx + viewW + 100 && p.y > vy - 20 && p.y < vy + viewH + 140

      // Тихий пятачок у ворот: еле заметный круг на земле.
      ctx.fillStyle = 'rgba(255, 240, 190, .08)'
      ctx.strokeStyle = 'rgba(255, 244, 210, .5)'
      ctx.lineWidth = 2
      ctx.setLineDash([6, 8])
      ctx.beginPath()
      ctx.ellipse(w.gate.x, w.gate.y, w.gate.safeRadius, w.gate.safeRadius * 0.62, 0, 0, Math.PI * 2)
      ctx.fill()
      ctx.stroke()
      ctx.setLineDash([])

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
      for (const d of around) {
        const img = image(spriteSrc(MAP.sprites[d.sprite].file))
        items.push({ y: d.y + d.h, draw: () => {
          if (!ready(img)) return
          if (d.flip) {
            ctx.save()
            ctx.translate(d.x + d.w, d.y)
            ctx.scale(-1, 1)
            ctx.drawImage(img, 0, 0, d.w, d.h)
            ctx.restore()
          } else ctx.drawImage(img, d.x, d.y, d.w, d.h)
          // Огонь в бочке с углями: кадры лентой.
          if (fire && d === fire.on && ready(flame)) ctx.drawImage(flame, Math.floor(t / fire.ms) % fire.frames * fire.w, 0, fire.w, fire.h, d.x + fire.dx, d.y + fire.dy, fire.w, fire.h)
        } })
      }
      const pulse = 0.42 + 0.14 * Math.sin(t / 350)
      for (const node of w.nodes.values()) {
        const d = SPRITE_BY_ID.get(node.sprite)
        if (!d || !inView(node)) continue
        const img = image(spriteSrc(d.file))
        const lit = w.hover?.type === 'node' && w.hover.id === node.id
        const taken = !!node.busyBy && node.busyBy !== w.me
        items.push({ y: depth(node.x, node.y, around), draw: () => {
          ctx.fillStyle = taken ? 'rgba(200, 200, 200, .22)' : `rgba(255, 226, 120, ${lit ? 0.6 : pulse})`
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
        const img = image(walkSrc(mob.kind))
        const lit = w.hover?.type === 'mob' && w.hover.id === mob.id
        // Бот бродит у своего места: где он сейчас и куда смотрит — от времени (strollAt).
        const pos = strollAt(mob, serverNow())
        if (!inView(pos.at)) continue
        const row = direction(pos.dir), col = pos.moving ? Math.floor(t / MOB_FRAME_MS) % 4 : STAND_COL
        items.push({ y: depth(pos.at.x, pos.at.y, around), draw: () => {
          ctx.fillStyle = 'rgba(0, 0, 0, .28)'
          ctx.beginPath()
          ctx.ellipse(pos.at.x, pos.at.y, 20, 7, 0, 0, Math.PI * 2)
          ctx.fill()
          if (!ready(img)) return
          if (lit) ctx.filter = 'brightness(1.25)'
          ctx.drawImage(img, col * FRAME, row * FRAME, FRAME, FRAME, pos.at.x - ANCHOR.x, pos.at.y - ANCHOR.y, FRAME, FRAME)
          ctx.filter = 'none'
        } })
      }
      const labels: Array<{ x: number; y: number; text: string; mine: boolean }> = []
      // Кто что добывает: свою добычу знаем сами, чужую — по занятой находке.
      const miningBy = new Map<string, OutskirtsNode>()
      for (const node of w.nodes.values()) if (node.busyBy) miningBy.set(node.busyBy, node)
      if (w.mining) { const node = w.nodes.get(w.mining.nodeId); if (node) miningBy.set(w.me, node) }
      for (const walker of w.walkers.values()) {
        const pos = walker.id === w.me && myPos ? myPos : whereIs(walker)
        if (!inView(pos.at)) continue
        let row = w.facing.get(walker.id) ?? 0
        if (pos.dir.x || pos.dir.y) { row = direction(pos.dir); w.facing.set(walker.id, row) }
        const col = pos.moving ? Math.floor(t / FRAME_MS) % 4 : STAND_COL
        const lit = w.hover?.type === 'player' && w.hover.id === walker.id
        const mine = walker.id === w.me
        const look = walker.look ?? 'm1'
        const sheet = image(walkSrc(look))
        const act = image(actSrc(look))
        const mined = pos.moving ? undefined : miningBy.get(walker.id)
        labels.push({ x: pos.at.x, y: pos.at.y - 86, text: `${walker.nick} [${walker.level}]${walker.battle ? ' · в бою' : walker.away ? ' · отошёл' : ''}`, mine })
        items.push({ y: depth(pos.at.x, pos.at.y, around), draw: () => {
          ctx.fillStyle = mine ? 'rgba(255, 236, 160, .45)' : 'rgba(0, 0, 0, .28)'
          ctx.beginPath()
          ctx.ellipse(pos.at.x, pos.at.y, 18, 6, 0, 0, Math.PI * 2)
          ctx.fill()
          if (lit) ctx.filter = 'brightness(1.25)'
          if (mined && ready(act)) {
            // Добыча: топор, кирка или подбор по виду находки; лист смотрит вправо — к находке слева отражаем.
            const left = mined.x < pos.at.x
            const f = actFrame(t), r = ACT_ROW[mined.kind] ?? 2
            ctx.save()
            ctx.translate(pos.at.x, pos.at.y)
            if (left) ctx.scale(-1, 1)
            ctx.drawImage(act, f * ACT.frame, r * ACT.frame, ACT.frame, ACT.frame, -ACT.anchor.x, -ACT.anchor.y, ACT.frame, ACT.frame)
            ctx.restore()
          } else if (ready(sheet)) {
            const body = () => ctx.drawImage(sheet, col * FRAME, row * FRAME, FRAME, FRAME, pos.at.x - ANCHOR.x, pos.at.y - ANCHOR.y, FRAME, FRAME)
            const file = walker.tool ? TOOL_FILES[`./assets/tool-${walker.tool}.webp`] : undefined
            const tool = file ? image(file) : null
            const hold = CARRY[row] ?? CARRY[0]
            if (hold.over) body()
            if (tool && ready(tool)) {
              const tw = tool.naturalWidth * TOOL_SCALE, th = tool.naturalHeight * TOOL_SCALE
              ctx.save()
              ctx.translate(pos.at.x - ANCHOR.x + hold.x, pos.at.y - ANCHOR.y + hold.y + (col % 2))
              if (hold.flip) ctx.scale(-1, 1)
              ctx.drawImage(tool, -tw / 2, -th / 2, tw, th)
              ctx.restore()
            }
            if (!hold.over) body()
          }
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
        // У края карты персонаж стоит у края экрана: ник сдвигаем внутрь, чтобы не обрезался.
        const half = ctx.measureText(label.text).width / 2 + 4
        const sx = Math.max(half, Math.min(cw - half, (label.x - vx) * zoom)), sy = (label.y - vy) * zoom
        ctx.strokeStyle = 'rgba(20, 16, 10, .85)'
        ctx.strokeText(label.text, sx, sy)
        ctx.fillStyle = label.mine ? '#ffe9a6' : '#f4ede4'
        ctx.fillText(label.text, sx, sy)
      }

      // Добыча: полоска над собой, раз в секунду — счётчик на экране.
      if (w.mining && myPos) {
        const total = w.mineSec * 1000
        const left = Math.max(0, w.mining.until - serverNow())
        const sx = (myPos.at.x - vx) * zoom, sy = (myPos.at.y - vy) * zoom - 100 * zoom
        const bw = 56
        ctx.fillStyle = 'rgba(20, 16, 10, .8)'
        ctx.fillRect(sx - bw / 2 - 1, sy - 1, bw + 2, 7)
        ctx.fillStyle = '#e8c35a'
        ctx.fillRect(sx - bw / 2, sy, bw * (1 - left / total), 5)
        const sec = Math.ceil(left / 1000)
        if (sec !== w.mineShown) {
          w.mineShown = sec
          const node = w.nodes.get(w.mining.nodeId)
          setMineLeft({ name: node?.name ?? '', sec, total: w.mineSec })
        }
        if (left <= 0 && !w.busy) void finishMining()
      }

      // У ворот — показать «В город».
      const nowAtGate = !!myPos && !myPos.moving && gateDistance(myPos.at) <= w.gate.radius + GATE_SLACK / 2
      if (nowAtGate !== w.atGate) { w.atGate = nowAtGate; setAtGate(nowAtGate) }

      // Дошли до цели — действуем; цель ушла — догоняем (до трёх раз, бродячего бота — до десяти:
      // он вдвое медленнее, догоним; сервер засчитывает бота рядом с запасом).
      const pending = w.pending
      if (pending && myPos && !myPos.moving && !w.busy) {
        const at = targetPoint(pending.target)
        if (!at) { w.pending = null; return }
        const mob = pending.target.type === 'mob'
        if (Math.hypot(at.x - myPos.at.x, at.y - myPos.at.y) <= w.reach + (mob ? 30 : 10)) {
          w.pending = null
          void act(pending.target)
        } else if (pending.tries < (mob ? 10 : 3)) {
          pending.tries += 1
          walkTo(at, w.reach * 0.6)
        } else {
          w.pending = null
        }
      }
    }
    frame = requestAnimationFrame(draw)
    return () => cancelAnimationFrame(frame)
  }, [status, act, finishMining, targetPoint, walkTo, whereIs])

  /** Для мини-карты: где я и какой кусок карты сейчас на экране. */
  const readMinimap = useCallback((): MinimapView => {
    const w = world.current
    const me = w.walkers.get(w.me)
    const view = viewRef.current
    const wrap = box.current
    return {
      me: me ? whereIs(me).at : null,
      view: wrap && view.zoom > 0 ? { x: view.x, y: view.y, w: wrap.clientWidth / view.zoom, h: wrap.clientHeight / view.zoom } : null,
    }
  }, [whereIs])

  if (status === 'error') {
    return (
      <div className="viewport__content" role="region" aria-label="Пригород">
        <div className="viewport__head"><h1 className="viewport__title">Пригород</h1></div>
        <p className="outskirts-error">{error}</p>
        {outdated && <p><button type="button" className="outskirts-btn" onClick={() => window.location.reload()}>Обновить страницу</button></p>}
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
        <button type="button" className="outskirts-btn" aria-expanded={satchel} onClick={() => setSatchel(open => !open)}>
          Сумка · {bagCount(bag)}
        </button>
        <button type="button" className="outskirts-btn" aria-expanded={minimap} onClick={() => setMinimap(open => !open)}>
          Карта
        </button>
        {/* Дима 08.12: выход только у ворот — там и появляется кнопка. */}
        <button
          type="button"
          className={`outskirts-home${atGate ? '' : ' is-away'}`}
          onClick={() => void goHome()}
          disabled={!atGate || leaving}
          aria-hidden={!atGate}
          tabIndex={atGate ? 0 : -1}
        >
          {leaving ? 'Идём в город…' : 'В город'}
        </button>
        {/* Admin №231: подписать, что выход не через ворота — с потерей всего собранного. */}
        <button type="button" className="outskirts-btn" onClick={() => void abandon()} disabled={leaving} title="Выйти отсюда, не доходя до ворот: всё из мешка пропадёт">Выйти (мешок пропадёт)</button>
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
        {minimap && status === 'ready' && <OutskirtsMinimap read={readMinimap} />}
        {satchel && <OutskirtsSatchel bag={bag} tools={tools} say={say} onClose={() => setSatchel(false)} />}
        {mineLeft && (
          <div className="outskirts-mining" role="status">
            <span>Добываете{mineLeft.name ? `: ${mineLeft.name}` : ''} · {clock(mineLeft.sec)}</span>
            <button type="button" className="outskirts-mining__stop" onClick={() => void stopMining()}>Прекратить</button>
          </div>
        )}
        {hoverLabel && <div className="outskirts-hint">{hoverLabel}</div>}
        {note && <div className={`outskirts-note is-${note.tone}`} role="status">{note.text}</div>}
        {status === 'loading' && <div className="outskirts-loading">Идём за город…</div>}
      </div>
    </div>
  )
}
