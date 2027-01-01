// =============================================================
// Пригород (Дима 02.12, 08.12): локация за городом. Персонаж ходит по карте,
// подбирает то, что лежит на земле, бьёт бродячих ботов и нападает на других
// игроков. Находки и боты появляются в случайных местах и возвращаются через
// случайное время после того, как их забрали.
//
// Всё живое лежит в Redis: кто где идёт (маршрут и момент выхода), что лежит,
// кто бродит, когда что вернётся. Путь ищет клиент по той же сетке, сервер
// только проверяет его и раздаёт остальным. Где игрок сейчас, сервер считает
// сам по маршруту и времени: подойти «издалека» к находке или к чужому
// персонажу не выйдет.
// =============================================================
import { createHash, randomInt, randomUUID } from 'node:crypto'
import { BalanceConfig } from '../../config/balance.config'
import { prisma } from '../../shared/db/prisma'
import { getRedis, ChatRedis } from '../../shared/db/redis'
import { withTransaction } from '../../shared/db/transaction'
import { AppError } from '../../shared/errors/app-error'
import { ErrorCode } from '../../shared/errors/error-codes'
import { audit } from '../../shared/logger/audit-logger'
import { publish } from '../../shared/realtime/io'
import { privateRoom } from '../chat/chat.formulas'
import { ResourcesService } from '../resources/resources.service'
import { BattleService } from '../battles/battles.service'
import { ambushRefusal } from '../battles/ambush-rules'
import { botScaleFor, rollRatingShare, scaleBot } from '../battles/bot-scale'
import { characterRating } from '../battles/exp-rating'
import { calcBotRating } from '../stats/stats.formulas'
import { blocksCombat, combatReady } from '../battles/injuries.formulas'
import { moscowDay } from '../tickets/daily-ticket.service'
import { MAP, positionAlong, randomSpot, segmentWalkable, standingSpot, pathLength, strollAt, strollRoute, walkable, type Path, type Point, type Stroll } from './outskirts-map'
import { BAG_KEY, addToBag, bagOf, bagSize, forgetSpot, markDuel, rememberSpot, takeBag, type Bag } from './outskirts-bag'

export const OUTSKIRTS_ROOM = 'outskirts'
export const OUTSKIRTS_LOCATION = '/outskirts'

const KEY = {
  players: 'outskirts:players',
  nodes: 'outskirts:nodes',
  mobs: 'outskirts:mobs',
  respawn: 'outskirts:respawn',
  lock: 'outskirts:refill',
  /** На какой карте записаны места: сменилась карта — старые места убираем. */
  map: 'outskirts:map',
  /** Сколько поднял за московские сутки. */
  picked: (id: string, day: string) => `outskirts:picked:${id}:${day}`,
  /** Что игрок сейчас добывает: { nodeId, until }. */
  mining: (id: string) => `outskirts:mining:${id}`,
  /** Кто добывает находку: двое одну и ту же не добывают. */
  claim: (nodeId: string) => `outskirts:claim:${nodeId}`,
}
/** Запас на сеть: клиент может спросить «готово?» чуть раньше сервера. */
const MINE_SLACK_MS = 1500

type Mining = { nodeId: string; until: number }
/** Пульс страницы: раз в столько её ждём, сервер за открытый сокет пульсует втрое чаще. */
export const STALE_MS = 90_000
/**
 * Дима 13.12: «свернуть вкладку — перс пропал, открыть — появляется; надо пофиксить».
 * Сокет оборвался (свернул приложение, погас экран, закрыл вкладку) — персонаж стоит,
 * где стоял, с пометкой «отошёл», и на него можно напасть. С карты уходит, только если
 * не вернулся за outskirts.awayMin минут или вышел сам.
 */
export const awayMs = () => C().awayMin * 60_000
const MAX_POINTS = 80
const MAX_LENGTH = 5000
/** Насколько начало нового пути может разойтись с тем, где игрок по расчёту сервера. */
const START_SLACK = 64
/**
 * Добыча живёт и без открытой страницы (№230, №232): свернул игру, погас экран,
 * открыл «Ещё» — вернулся, и она идёт дальше. Столько секунд сверх срока добычи
 * её держим, потом находка свободна для других.
 */
const MINE_HOLD_SEC = 600
/** Запас на задержку сети, когда проверяем «подошёл ли». */
const REACH_SLACK = 40

/** look — какой персонаж нарисован: m1–m3 или w1–w3 (комплект анимаций Димы 09.12). */
/** battle — идёт бой с ботом пригорода (Дима 13.12: «в бою перс не пропадает»). tool — вид находки, чей инструмент у него с собой. */
export type Walker = { id: string; nick: string; level: number; look?: string; path: Path; at: number; seen: number; sid?: string; away?: boolean; battle?: string; tool?: string }
export type Find = { id: string; kind: string; x: number; y: number; sprite: number }
/** x, y — место бота; route/pause/at — его прогулка вокруг места (strollAt). */
export type Mob = { id: string; kind: string; x: number; y: number } & Partial<Stroll>

const C = () => BalanceConfig.outskirts
const roll = () => randomInt(0, 1_000_000) / 1_000_000
const refuse = (message: string): never => { throw new AppError(ErrorCode.CONFLICT, message, 409) }

/** Выбор ключа по весам. point — от 0 до 1 (для тестов). */
export function pickWeighted<T extends { weight: number }>(rows: Record<string, T>, point = roll()): [string, T] {
  const pool = Object.entries(rows).filter(([, row]) => row.weight > 0)
  const total = pool.reduce((sum, [, row]) => sum + row.weight, 0)
  if (!pool.length) refuse('В пригороде пусто')
  let left = point * total
  for (const entry of pool) {
    if (left < entry[1].weight) return entry
    left -= entry[1].weight
  }
  return pool[pool.length - 1]
}

/**
 * Какой бот из базы выйдет на игрока. Работяга (Б) — самый сильный бот не
 * выше уровня игрока; бандит (В) — следующая ступень над ним.
 */
export function chooseBot<T extends { battleLevel: number }>(bots: T[], level: number, stronger: boolean): T | null {
  const sorted = [...bots].sort((a, b) => a.battleLevel - b.battleLevel)
  if (!sorted.length) return null
  let base = 0
  sorted.forEach((bot, i) => { if (bot.battleLevel <= level) base = i })
  return sorted[stronger ? Math.min(sorted.length - 1, base + 1) : base]
}

/** Почему маршрут не годится, или null. from — где игрок по расчёту сервера. */
/**
 * Бот на игрока (задача 203, Дима 13.12): ступень из базы по уровню, как раньше,
 * и множитель силы до рейтинга игрока ±10% (задача 218, Дима 15.12): работяга
 * чуть слабее, бандит чуть сильнее. HP бота входит в его рейтинг.
 */
async function pickBot(character: { id: string; battleLevel: number }, stronger: boolean) {
  const bots = await prisma.bot.findMany({ where: { isActive: true }, select: { code: true, name: true, battleLevel: true, hpMax: true, stats: true, equipment: true } })
  const bot = chooseBot(bots, character.battleLevel, stronger)
  if (!bot) refuse('Ботов нет')
  const asJson = (value: unknown) => value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : {}
  const share = rollRatingShare(stronger ? C().botRatingShare.stronger : C().botRatingShare.regular)
  const ratingAt = (k: number) => {
    const scaled = scaleBot(bot!, k)
    return calcBotRating(asJson(scaled.stats), asJson(scaled.equipment), scaled)
  }
  const scale = botScaleFor(await characterRating(character.id) * share, ratingAt, C().botMaxScale)
  return { code: bot!.code, name: bot!.name, battleLevel: bot!.battleLevel, scale }
}

/**
 * Нападение на добытчика (задача 202): бот по весам бродячих ботов (работяга
 * или бандит), бой с ним, игрок уходит с карты, как после «Подраться». Бой не
 * начался (травма, опьянение, уже в бою) — нападения просто нет, добыча цела.
 */
async function ambushMiner(userId: string, character: { id: string; battleLevel: number }, w: Walker) {
  const [, kind] = pickWeighted(C().mobs)
  let bot: Awaited<ReturnType<typeof pickBot>>
  let started: Awaited<ReturnType<typeof BattleService.startPve>>
  try {
    bot = await pickBot(character, kind.stronger)
    started = await BattleService.startPve(userId, bot.code, { botScale: bot.scale, outskirts: true })
  } catch {
    return null
  }
  await intoBattle(character.id, w, started.battleId)
  audit('outskirts.ambush', { characterId: character.id, bot: bot.code, scale: bot.scale, battleId: started.battleId })
  return { battleId: started.battleId, bot: { name: kind.name, level: bot.battleLevel } }
}

export function pathRefusal(path: unknown, from: Point): string | null {
  if (!Array.isArray(path) || path.length < 2 || path.length > MAX_POINTS) return 'Маршрут не годится'
  for (const p of path) {
    if (!p || typeof p !== 'object' || !Number.isFinite((p as Point).x) || !Number.isFinite((p as Point).y)) return 'Маршрут не годится'
  }
  const points = path as Path
  if (Math.hypot(points[0].x - from.x, points[0].y - from.y) > START_SLACK) return 'Маршрут начинается не там, где вы стоите'
  if (pathLength(points) > MAX_LENGTH) return 'Слишком далеко за один раз'
  for (let i = 1; i < points.length; i++) {
    if (!segmentWalkable(points[i - 1], points[i])) return 'Туда не пройти'
  }
  return null
}

/** Где ходок сейчас. */
export function walkerAt(w: Walker, now = Date.now()): Point {
  return positionAlong(w.path, now - w.at, C().speed)
}

/** Где ходок встанет, если остановится сейчас: оттуда всегда можно уйти (№300). */
export function stopAt(w: Walker, now = Date.now()): Point {
  const at = walkerAt(w, now)
  return standingSpot(at) ?? at
}

const near = (a: Point, b: Point, reach = C().reach) => Math.hypot(a.x - b.x, a.y - b.y) <= reach + REACH_SLACK

/** Ворота: въезд у западного проёма. Расстояние — до точки въезда или до самого проёма. */
export function gateDistance(p: Point) {
  const toSpawn = Math.hypot(p.x - MAP.spawn.x, p.y - MAP.spawn.y)
  const toExit = Math.min(...MAP.exits.map(e => Math.hypot(
    p.x - Math.max(e.x, Math.min(p.x, e.x + e.w)),
    p.y - Math.max(e.y, Math.min(p.y, e.y + e.h)),
  )))
  return Math.min(toSpawn, toExit)
}
const gatePoint = () => ({ x: MAP.spawn.x, y: MAP.spawn.y })
/** Стоит у ворот — можно в город и сдать мешок. */
export const nearGate = (p: Point) => gateDistance(p) <= C().gateRadius + REACH_SLACK
/** Тихий пятачок у ворот: тут не нападают (Дима 08.12). */
export const inSafeZone = (p: Point) => gateDistance(p) <= C().safeRadius

/** Бот для игры: с именем и пометкой «сильнее». */
const publicMob = (m: Mob) => ({ ...m, name: C().mobs[m.kind]?.name ?? m.kind, stronger: !!C().mobs[m.kind]?.stronger })

/** Прогулка бота: круг у места, стоянка 3–7 с, у каждого бота свой ход времени. */
export function strollFor(home: Point, now = Date.now()): Stroll {
  return { route: strollRoute(home, roll), pause: between(3000, 7000), at: now - randomInt(0, 60_000) }
}

/** Бот рядом: где он сейчас или где был в последние 20 с (пока игрок подтверждал драку, бот мог отойти). */
export function mobNear(p: Point, mob: Mob, now: number, reach = C().reach): boolean {
  for (let back = 0; back <= 20_000; back += 250) if (near(p, strollAt(mob, now - back).at, reach)) return true
  return false
}

const parse = <T>(raw: Record<string, string>): T[] => Object.values(raw).flatMap(v => {
  try { return [JSON.parse(v) as T] } catch { return [] }
})

async function walkers(now = Date.now()): Promise<Walker[]> {
  const redis = getRedis()
  const all = parse<Walker>(await redis.hgetall(KEY.players))
  const stale = all.filter(w => now - w.seen > awayMs())
  for (const w of stale) {
    // Погас экран — пропал с карты, но место помним: вернётся туда же (№232).
    if (await redis.hdel(KEY.players, w.id)) {
      await rememberSpot(w.id, stopAt(w, w.seen))
      publish(OUTSKIRTS_ROOM, 'outskirts:gone', { id: w.id })
    }
  }
  const live = all.filter(w => now - w.seen <= awayMs())
  // Бой с ботом кончился, а игрок в пригород не вернулся: снимаем «в бою», он «отошёл».
  const fighting = live.filter(w => w.battle)
  if (fighting.length) {
    const active = new Set((await prisma.battle.findMany({
      where: { id: { in: fighting.map(w => w.battle!) }, status: 'ACTIVE' }, select: { id: true },
    })).map(b => b.id))
    for (const w of fighting) {
      if (active.has(w.battle!)) continue
      const next: Walker = { ...w, battle: undefined, away: true }
      await redis.hset(KEY.players, w.id, JSON.stringify(next))
      Object.assign(w, next)
      publish(OUTSKIRTS_ROOM, 'outskirts:moved', publicWalker(next))
    }
  }
  return live
}

async function walker(characterId: string, now = Date.now()): Promise<Walker | null> {
  const raw = await getRedis().hget(KEY.players, characterId)
  if (!raw) return null
  const w = JSON.parse(raw) as Walker
  return now - w.seen > awayMs() ? null : w
}

const publicWalker = (w: Walker) => ({ id: w.id, nick: w.nick, level: w.level, look: w.look ?? 'm1', path: w.path, at: w.at, away: !!w.away, battle: w.battle ?? null, tool: w.tool ?? null })

/** Персонаж на карте: по полу из анкеты, а из трёх вариантов — всегда один и тот же у игрока. */
export function lookOf(characterId: string, gender: string | null | undefined): string {
  const variant = createHash('sha1').update(characterId).digest()[0] % 3 + 1
  return `${gender === 'FEMALE' ? 'w' : 'm'}${variant}`
}

function between(min: number, max: number) {
  return Math.max(0, min) + randomInt(0, Math.max(0, max - min) + 1)
}

async function scheduleRespawn(kind: 'node' | 'mob') {
  const c = C()
  const sec = kind === 'node' ? between(c.nodeRespawnMinSec, c.nodeRespawnMaxSec) : between(c.botRespawnMinSec, c.botRespawnMaxSec)
  await getRedis().zadd(KEY.respawn, Date.now() + sec * 1000, `${kind}:${randomUUID()}`)
}

async function spawn(kind: 'node' | 'mob', taken: Point[]) {
  const spot = randomSpot(roll, taken, 72)
  if (!spot) return null
  const redis = getRedis()
  taken.push(spot)
  if (kind === 'node') {
    const [key, find] = pickWeighted(C().finds)
    const sprites = find.sprites.length ? find.sprites : [42]
    const node: Find = { id: randomUUID(), kind: key, x: spot.x, y: spot.y, sprite: sprites[randomInt(0, sprites.length)] }
    await redis.hset(KEY.nodes, node.id, JSON.stringify(node))
    publish(OUTSKIRTS_ROOM, 'outskirts:node', node)
    return node
  }
  const [key] = pickWeighted(C().mobs)
  const mob: Mob = { id: randomUUID(), kind: key, x: spot.x, y: spot.y, ...strollFor(spot) }
  await redis.hset(KEY.mobs, mob.id, JSON.stringify(mob))
  publish(OUTSKIRTS_ROOM, 'outskirts:mob', publicMob(mob))
  return mob
}

/**
 * Художник прислал другую карту: прежние координаты на ней значат другое место.
 * Убираем с карты всех, находки, ботов и запомненные места — игроки войдут у
 * ворот. Мешки не трогаем: они не привязаны к месту.
 */
export async function moveToNewMap() {
  const redis = getRedis()
  if (await redis.get(KEY.map) === MAP.id) return
  const places: string[] = []
  for (const pattern of [BAG_KEY.last('*'), KEY.mining('*'), KEY.claim('*')]) {
    let cursor = '0'
    do {
      const [next, keys] = await redis.scan(cursor, 'MATCH', pattern, 'COUNT', 500)
      cursor = next
      places.push(...keys)
    } while (cursor !== '0')
  }
  await redis.del(KEY.players, KEY.nodes, KEY.mobs, KEY.respawn, ...places)
  await redis.set(KEY.map, MAP.id)
}

/**
 * Вернуть на карту то, чему пора, и доложить недостающее (первый вход, или
 * в админке подняли количество). Под замком: два игрока разом не насыплют
 * двойную порцию.
 */
export async function refill(now = Date.now()) {
  const redis = getRedis()
  const token = randomUUID()
  if (await redis.set(KEY.lock, token, 'PX', 3000, 'NX') !== 'OK') return
  try {
    await moveToNewMap()
    const due = await redis.zrangebyscore(KEY.respawn, 0, now)
    const pending = await redis.zrangebyscore(KEY.respawn, now + 1, '+inf')
    if (due.length) await redis.zrem(KEY.respawn, ...due)
    // Насыпанное раньше туда, куда не дойти, убираем.
    const all = parse<Find>(await redis.hgetall(KEY.nodes))
    const allMobs = parse<Mob>(await redis.hgetall(KEY.mobs))
    for (const node of all.filter(n => !walkable(n.x, n.y))) {
      if (await redis.hdel(KEY.nodes, node.id)) publish(OUTSKIRTS_ROOM, 'outskirts:taken', { id: node.id, by: null })
    }
    for (const mob of allMobs.filter(m => !walkable(m.x, m.y))) {
      if (await redis.hdel(KEY.mobs, mob.id)) publish(OUTSKIRTS_ROOM, 'outskirts:mob-gone', { id: mob.id, by: null })
    }
    const nodes = all.filter(n => walkable(n.x, n.y))
    const mobs = allMobs.filter(m => walkable(m.x, m.y))
    // Боты, насыпанные до прогулок, стояли столбом — даём им круг.
    for (const mob of mobs.filter(m => !m.route)) {
      Object.assign(mob, strollFor(mob))
      await redis.hset(KEY.mobs, mob.id, JSON.stringify(mob))
      publish(OUTSKIRTS_ROOM, 'outskirts:mob', publicMob(mob))
    }
    const taken: Point[] = [...nodes, ...mobs]
    const waiting = (kind: string) => pending.filter(m => m.startsWith(`${kind}:`)).length
    // Сверх нормы не кладём: если норму в админке снизили, лишнее просто не вернётся.
    for (let i = nodes.length + waiting('node'); i < C().nodes; i++) await spawn('node', taken)
    for (let i = mobs.length + waiting('mob'); i < C().bots; i++) await spawn('mob', taken)
  } finally {
    await redis.eval("if redis.call('get', KEYS[1]) == ARGV[1] then return redis.call('del', KEYS[1]) else return 0 end", 1, KEY.lock, token)
  }
}

async function me(userId: string) {
  const character = await prisma.character.findUnique({
    where: { userId },
    select: { id: true, nickname: true, battleLevel: true, gender: true, status: true, hpCurrent: true, hpMax: true, injuryTier: true, injuryUntil: true, injuryTreatedAt: true, injuryCriticalAt: true },
  })
  if (!character) throw AppError.notFound('Character', userId)
  return character
}

/** Московские сутки строкой — ключ суточной нормы. */
const mskDay = (now = new Date()) => moscowDay(now).toISOString().slice(0, 10)

async function pickedToday(characterId: string) {
  return Number(await getRedis().get(KEY.picked(characterId, mskDay())) ?? 0)
}

async function miningOf(characterId: string): Promise<Mining | null> {
  const raw = await getRedis().get(KEY.mining(characterId))
  if (!raw) return null
  try { return JSON.parse(raw) as Mining } catch { return null }
}

/** Бросил добычу (ушёл, ввязался в бой, вышел): находка свободна для других. */
async function stopMining(characterId: string) {
  const redis = getRedis()
  const mining = await miningOf(characterId)
  if (!mining) return
  await redis.del(KEY.mining(characterId))
  await redis.eval("if redis.call('get', KEYS[1]) == ARGV[1] then return redis.call('del', KEYS[1]) else return 0 end", 1, KEY.claim(mining.nodeId), characterId)
  publish(OUTSKIRTS_ROOM, 'outskirts:mining', { id: mining.nodeId, by: null })
}

/**
 * Инструмент за плечом при ходьбе (№233): чем добывал последним, пока он цел; иначе
 * первый, что есть на складе. Рукавицы не несут, их видно только за работой.
 */
const CARRIED = ['wood', 'stone']
async function carriedTool(characterId: string, last?: string): Promise<string | undefined> {
  const kinds = CARRIED.filter(kind => C().finds[kind])
  const owned = await prisma.itemInstance.findMany({
    where: { ownerId: characterId, status: 'NORMAL', usesLeft: { gt: 0 }, template: { code: { in: kinds.map(kind => C().finds[kind].tool) } } },
    select: { template: { select: { code: true } } },
  })
  const has = (kind?: string) => !!kind && kinds.includes(kind) && owned.some(row => row.template.code === C().finds[kind].tool)
  return has(last) ? last : kinds.find(has)
}

/** Сменил инструмент: место и маршрут не трогаем, остальные увидят со следующим шагом. */
async function carry(characterId: string, tool: string | undefined) {
  const w = await walker(characterId)
  if (w && w.tool !== tool) await getRedis().hset(KEY.players, characterId, JSON.stringify({ ...w, tool }))
}

/** Целый инструмент со склада под эту находку, самый потрёпанный — первым. */
async function toolFor(characterId: string, code: string) {
  return prisma.itemInstance.findFirst({
    where: { ownerId: characterId, status: 'NORMAL', usesLeft: { gt: 0 }, template: { code } },
    orderBy: { usesLeft: 'asc' },
    select: { id: true, usesLeft: true, template: { select: { name: true } } },
  })
}

/**
 * Бой с ботом (Дима 13.12, задача 201): игрок стоит на карте с пометкой «в бою»,
 * другие видят его и могут смотреть бой. Вернётся из боя — на это же место.
 */
async function intoBattle(characterId: string, w: Walker, battleId: string) {
  await stopMining(characterId)
  const now = Date.now()
  const here = stopAt(w, now)
  const fighting: Walker = { ...w, path: [here, here], at: now, seen: now, away: false, battle: battleId }
  await getRedis().hset(KEY.players, characterId, JSON.stringify(fighting))
  await rememberSpot(characterId, here)
  publish(OUTSKIRTS_ROOM, 'outskirts:moved', publicWalker(fighting))
}

/** keepMining — ушёл со страницы, а не в бой: добыча ждёт его возвращения (№230, №232). */
async function leaveMap(characterId: string, w?: Walker | null, keepMining = false) {
  const redis = getRedis()
  if (!keepMining) await stopMining(characterId)
  const before = w ?? await walker(characterId)
  if (before) await rememberSpot(characterId, stopAt(before))
  if (await redis.hdel(KEY.players, characterId)) publish(OUTSKIRTS_ROOM, 'outskirts:gone', { id: characterId })
}

async function lastSpot(characterId: string): Promise<Point | null> {
  const raw = await getRedis().get(BAG_KEY.last(characterId))
  if (!raw) return null
  try {
    const p = JSON.parse(raw) as Point
    return standingSpot(p)
  } catch { return null }
}

/** Мешок с названиями — для экрана. */
async function bagView(bag: Bag) {
  const codes = Object.keys(bag)
  if (!codes.length) return []
  const names = new Map((await prisma.resourceTemplate.findMany({ where: { code: { in: codes } }, select: { code: true, name: true } })).map(row => [row.code, row.name]))
  return codes.map(code => ({ code, name: names.get(code) ?? code, amount: bag[code] }))
}

export const OutskirtsService = {
  /** Всё, что нужно нарисовать: ходоки, находки, боты, своя норма и мешок. */
  async state(characterId: string) {
    await refill()
    const redis = getRedis()
    const [players, nodes, mobs, picked, bag, mining] = await Promise.all([
      walkers(),
      redis.hgetall(KEY.nodes),
      redis.hgetall(KEY.mobs),
      pickedToday(characterId),
      bagOf(characterId),
      miningOf(characterId),
    ])
    const c = C()
    const finds = parse<Find>(nodes)
    const claims = finds.length ? await redis.mget(...finds.map(n => KEY.claim(n.id))) : []
    const toolCodes = [...new Set(Object.values(c.finds).map(f => f.tool))]
    const owned = await prisma.itemInstance.groupBy({
      by: ['templateId'],
      where: { ownerId: characterId, status: 'NORMAL', usesLeft: { gt: 0 }, template: { code: { in: toolCodes } } },
      _sum: { usesLeft: true },
    })
    const templates = await prisma.itemTemplate.findMany({ where: { code: { in: toolCodes } }, select: { id: true, code: true, name: true } })
    return {
      map: MAP.id,
      now: Date.now(),
      speed: c.speed,
      reach: c.reach,
      gate: { ...gatePoint(), radius: c.gateRadius, safeRadius: c.safeRadius },
      me: characterId,
      players: players.map(publicWalker),
      nodes: finds.map((n, i) => ({ ...n, name: c.finds[n.kind]?.name ?? n.kind, busyBy: claims[i] ?? null })),
      mobs: parse<Mob>(mobs).map(publicMob),
      quota: c.pickupsPerDay > 0 ? { perDay: c.pickupsPerDay, left: Math.max(0, c.pickupsPerDay - picked) } : null,
      bag: await bagView(bag),
      mineSec: c.mineSec,
      mining,
      /** Инструмент под каждую находку: сколько добыч осталось на складе. */
      tools: Object.entries(c.finds).map(([kind, find]) => {
        const t = templates.find(row => row.code === find.tool)
        return { kind, find: find.name, code: find.tool, name: t?.name ?? find.tool, usesLeft: owned.find(row => row.templateId === t?.id)?._sum.usesLeft ?? 0 }
      }),
    }
  },

  /**
   * Вход на карту: у ворот, или там же, где стоял, если ушёл в бой или
   * потерял связь (с полным мешком место помнится сутки — иначе мешок можно
   * было бы унести через меню, минуя ворота).
   */
  async join(userId: string, sid?: string) {
    const character = await me(userId)
    if (character.battleLevel < C().minLevel) refuse(`В пригород — с ${C().minLevel} боевого уровня`)
    if (character.status === 'IN_BATTLE') refuse('Вы в бою')
    // Дима 08.12: «когда на смене, выйти нельзя в пригород».
    if (character.status === 'WORKING') refuse('Вы на смене: в пригород — после смены')
    await moveToNewMap()
    const now = Date.now()
    // Уснувший (погас экран) тоже стоит, где стоял: берём запись без проверки на свежесть.
    const raw = await getRedis().hget(KEY.players, character.id)
    const before = raw ? JSON.parse(raw) as Walker : null
    // Место, до которого уже не дойти, не годится: ставим к воротам.
    const stood = before ? walkerAt(before, Math.min(now, before.seen + awayMs())) : null
    const here = (stood && standingSpot(stood)) ?? await lastSpot(character.id) ?? { x: MAP.spawn.x, y: MAP.spawn.y }
    const w: Walker = { id: character.id, nick: character.nickname, level: character.battleLevel, look: lookOf(character.id, character.gender), path: [here, here], at: now, seen: now, sid, tool: await carriedTool(character.id, before?.tool) }
    await getRedis().hset(KEY.players, w.id, JSON.stringify(w))
    await prisma.character.update({ where: { id: character.id }, data: { location: OUTSKIRTS_LOCATION } })
    publish(OUTSKIRTS_ROOM, 'outskirts:moved', publicWalker(w))
    return OutskirtsService.state(character.id)
  },

  /** Пошёл по маршруту. Возвращает принятый маршрут, его раздают всем на карте. */
  async walk(characterId: string, path: unknown, sid?: string) {
    const now = Date.now()
    const w = await walker(characterId, now)
    if (!w) refuse('Вы не в пригороде')
    const from = walkerAt(w!, now)
    const why = pathRefusal(path, from)
    if (why) refuse(why)
    const points = (path as Path).map(p => ({ x: Math.round(p.x), y: Math.round(p.y) }))
    // Ушёл от находки — добыча брошена. Шаг на месте или к ней же её не сбивает.
    const mining = await miningOf(characterId)
    if (mining) {
      const raw = await getRedis().hget(KEY.nodes, mining.nodeId)
      const node = raw ? JSON.parse(raw) as Find : null
      if (!node || !near(points[points.length - 1], node)) await stopMining(characterId)
    }
    const next: Walker = { ...w!, path: points, at: now, seen: now, sid: sid ?? w!.sid }
    await getRedis().hset(KEY.players, characterId, JSON.stringify(next))
    publish(OUTSKIRTS_ROOM, 'outskirts:moved', publicWalker(next))
    return publicWalker(next)
  },

  /** Пульс открытой вкладки: без него через awayMin минут игрок пропадёт с карты. */
  async ping(characterId: string, sid?: string) {
    const w = await walker(characterId)
    if (!w) return false
    const next: Walker = { ...w, seen: Date.now(), away: false, sid: sid ?? w.sid }
    await getRedis().hset(KEY.players, characterId, JSON.stringify(next))
    if (w.away) publish(OUTSKIRTS_ROOM, 'outskirts:moved', publicWalker(next))
    return true
  },

  /**
   * Связь оборвалась (свернул игру, погас экран), а не «вышел»: стоит на месте с пометкой
   * «отошёл». sid — оборвался именно этот сокет (в другой вкладке игрок мог остаться).
   */
  async away(characterId: string, sid?: string) {
    const w = await walker(characterId)
    if (!w || w.away) return
    if (sid && w.sid && w.sid !== sid) return
    const now = Date.now()
    const here = stopAt(w, now)
    const next: Walker = { ...w, path: [here, here], at: now, away: true }
    await getRedis().hset(KEY.players, characterId, JSON.stringify(next))
    publish(OUTSKIRTS_ROOM, 'outskirts:moved', publicWalker(next))
  },

  /** Ушёл с карты. sid — закрылся именно этот сокет (другая вкладка могла остаться). */
  async leave(characterId: string, sid?: string) {
    const w = await walker(characterId)
    if (!w) return
    if (sid && w.sid && w.sid !== sid) return
    await leaveMap(characterId, w, true)
  },

  /**
   * Добыча (Дима 09.12): первый вызов начинает — надо стоять рядом, иметь
   * инструмент и не выбрать норму; находку занимаем, чтобы двое её не
   * добывали. Повторный вызов через mineSec забирает добычу в мешок и тратит
   * одно использование инструмента. Ушёл с места — добыча брошена.
   */
  async collect(userId: string, nodeId: string) {
    const character = await me(userId)
    const now = Date.now()
    const w = await walker(character.id, now)
    if (!w) refuse('Вы не в пригороде')
    const redis = getRedis()
    const raw = await redis.hget(KEY.nodes, nodeId)
    if (!raw) refuse('Уже подобрали')
    const node = JSON.parse(raw!) as Find
    if (!near(walkerAt(w!, now), node)) refuse('Подойдите ближе')
    const find = C().finds[node.kind]
    if (!find) refuse('Это уже не поднять')
    const dayKey = KEY.picked(character.id, mskDay())
    if (C().pickupsPerDay > 0 && Number(await redis.get(dayKey) ?? 0) >= C().pickupsPerDay) refuse('На сегодня хватит: руки больше не унесут. Приходите завтра')
    const tool = await toolFor(character.id, find!.tool)
    if (!tool) {
      const template = await prisma.itemTemplate.findUnique({ where: { code: find!.tool }, select: { name: true } })
      refuse(`Нужен инструмент: ${template?.name ?? find!.tool}. Продаётся в Гос магазине`)
    }

    const mining = await miningOf(character.id)
    if (mining?.nodeId !== nodeId) {
      // Начать: бросить прежнюю добычу и занять эту находку.
      if (mining) await stopMining(character.id)
      const until = now + C().mineSec * 1000
      if (await redis.set(KEY.claim(nodeId), character.id, 'EX', C().mineSec + MINE_HOLD_SEC, 'NX') !== 'OK') refuse('Это уже добывает другой')
      await redis.set(KEY.mining(character.id), JSON.stringify({ nodeId, until }), 'EX', C().mineSec + MINE_HOLD_SEC)
      if (CARRIED.includes(node.kind)) await carry(character.id, node.kind)
      publish(OUTSKIRTS_ROOM, 'outskirts:mining', { id: nodeId, by: character.id })
      return { mining: { nodeId, until }, now }
    }
    if (now < mining.until - MINE_SLACK_MS) return { mining, now }

    // Готово: забрать.
    if (await redis.get(KEY.claim(nodeId)) !== character.id) refuse('Это уже добывает другой')
    const [, row] = pickWeighted(Object.fromEntries(find!.loot.map(r => [r.code, r])))
    const template = await prisma.resourceTemplate.findUnique({ where: { code: row.code }, select: { name: true } })
    if (!template) refuse('Это уже не поднять')
    if (!await redis.hdel(KEY.nodes, nodeId)) refuse('Уже подобрали')
    await redis.del(KEY.mining(character.id), KEY.claim(nodeId))
    let toolLeft: number
    try {
      toolLeft = await withTransaction(async tx => {
        const used = await tx.itemInstance.updateMany({ where: { id: tool!.id, status: 'NORMAL', usesLeft: { gt: 0 } }, data: { usesLeft: { decrement: 1 } } })
        if (!used.count) refuse('Инструмент сломался')
        const left = (tool!.usesLeft ?? 1) - 1
        if (left <= 0) await tx.itemInstance.update({ where: { id: tool!.id }, data: { status: 'CONSUMED' } })
        await tx.itemLog.create({ data: { itemId: tool!.id, characterId: character.id, actionCode: 'TOOL_USE', details: { outskirts: node.kind, usesLeft: left } } })
        return left
      })
    } catch (error) {
      await redis.hset(KEY.nodes, nodeId, raw!)
      throw error
    }
    if (toolLeft! <= 0) await carry(character.id, await carriedTool(character.id, node.kind))
    const usedToday = await redis.incr(dayKey)
    await redis.expire(dayKey, 2 * 86_400)
    const amount = between(row.min, row.max) || 1
    await addToBag(character.id, { [row.code]: amount })
    await scheduleRespawn('node')
    publish(OUTSKIRTS_ROOM, 'outskirts:taken', { id: nodeId, by: character.id })
    const found = {
      nodeId, code: row.code, name: template!.name, amount,
      left: C().pickupsPerDay > 0 ? Math.max(0, C().pickupsPerDay - usedToday) : null,
      bag: await bagView(await bagOf(character.id)),
      tool: { name: tool!.template.name, usesLeft: toolLeft! },
    }
    // Задача 202 (Дима 13.12): примерно на 1 из 3–4 добыч нападает бот.
    // Находка уже в мешке, мешок остаётся при игроке, как в обычной драке.
    const ambush = roll() < C().ambushChance ? await ambushMiner(userId, character, w!) : null
    return { ...found, ambush }
  },

  /** «Прекратить» добычу (№230): прервать её можно только этой кнопкой или уйдя от находки. */
  async stopMining(userId: string) {
    const character = await me(userId)
    await stopMining(character.id)
    return { ok: true }
  },

  /** Выйти откуда угодно (Дима 09.12): мешок пропадает, в следующий раз — у ворот. */
  async abandon(userId: string) {
    const character = await me(userId)
    const lost = await takeBag(character.id)
    await stopMining(character.id)
    if (await getRedis().hdel(KEY.players, character.id)) publish(OUTSKIRTS_ROOM, 'outskirts:gone', { id: character.id })
    await forgetSpot(character.id)
    if (bagSize(lost)) audit('outskirts.abandon', { characterId: character.id, lost })
    return { lost: await bagView(lost) }
  },

  /**
   * У ворот — в город (Дима 08.12): мешок ложится на склад, игрок уходит с
   * карты и в следующий раз входит у ворот.
   */
  async goHome(userId: string) {
    const character = await me(userId)
    const w = await walker(character.id)
    if (!w) refuse('Вы не в пригороде')
    if (!nearGate(walkerAt(w!))) refuse('В город — через ворота: подойдите к ним')
    await stopMining(character.id)
    const bag = await takeBag(character.id)
    const codes = Object.keys(bag)
    try {
      if (codes.length) {
        await withTransaction(async tx => {
          const templates = await tx.resourceTemplate.findMany({ where: { code: { in: codes } }, select: { id: true, code: true } })
          for (const t of templates) {
            await ResourcesService.add(tx, { characterId: character.id, resourceTemplateId: t.id, amount: bag[t.code], reasonCode: 'OUTSKIRTS', refType: 'outskirts', refId: 'gate' })
          }
        })
      }
    } catch (error) {
      // Склад не принял — мешок обратно, ничего не пропало.
      await addToBag(character.id, bag)
      throw error
    }
    await getRedis().hdel(KEY.players, character.id)
    publish(OUTSKIRTS_ROOM, 'outskirts:gone', { id: character.id })
    await forgetSpot(character.id)
    return { stored: await bagView(bag), total: bagSize(bag) }
  },

  /** Напасть на бота: бот уходит с карты, игрок — в бой. Мешок остаётся при нём. */
  async fight(userId: string, mobId: string) {
    const character = await me(userId)
    const w = await walker(character.id)
    if (!w) refuse('Вы не в пригороде')
    const redis = getRedis()
    const raw = await redis.hget(KEY.mobs, mobId)
    if (!raw) refuse('Этого уже побили')
    const mob = JSON.parse(raw!) as Mob
    if (!mobNear(walkerAt(w!), mob, Date.now())) refuse('Подойдите ближе')
    const bot = await pickBot(character, !!C().mobs[mob.kind]?.stronger)
    if (!await redis.hdel(KEY.mobs, mobId)) refuse('Этого уже побили')
    let started: Awaited<ReturnType<typeof BattleService.startPve>>
    try {
      started = await BattleService.startPve(userId, bot.code, { botScale: bot.scale, outskirts: true })
    } catch (error) {
      await redis.hset(KEY.mobs, mobId, raw!)
      throw error
    }
    await scheduleRespawn('mob')
    publish(OUTSKIRTS_ROOM, 'outskirts:mob-gone', { id: mobId, by: character.id })
    await intoBattle(character.id, w!, started.battleId)
    audit('outskirts.fight', { characterId: character.id, mob: mob.kind, bot: bot.code, scale: bot.scale, battleId: started.battleId })
    return { battleId: started.battleId, bot: { code: bot.code, name: bot.name, level: bot.battleLevel } }
  },

  /** Напасть на игрока рядом: обычная дуэль; проигравший отдаёт мешок (outskirts-bag.settleDuel). */
  async attack(userId: string, targetId: string) {
    const attacker = await me(userId)
    if (targetId === attacker.id) refuse('На себя не нападают')
    const now = Date.now()
    const [mine, theirs] = await Promise.all([walker(attacker.id, now), walker(targetId, now)])
    if (!mine) refuse('Вы не в пригороде')
    if (!theirs) refuse('Его уже нет в пригороде')
    if (theirs!.battle) refuse('Он дерётся с ботом')
    const myPos = walkerAt(mine!, now), theirPos = walkerAt(theirs!, now)
    if (!near(myPos, theirPos)) refuse('Подойдите ближе')
    if (inSafeZone(myPos) || inSafeZone(theirPos)) refuse('У ворот не нападают')
    if (attacker.status !== 'ACTIVE') refuse('Сейчас вы заняты: закончите бой или смену')
    if (blocksCombat(attacker)) refuse('С такой травмой не нападают')
    const target = await prisma.character.findUnique({
      where: { id: targetId },
      select: { id: true, nickname: true, status: true, location: true, battleLevel: true, hpCurrent: true, hpMax: true, activeEffects: true, injuryTier: true, injuryUntil: true, injuryTreatedAt: true, injuryCriticalAt: true },
    })
    if (!target) refuse('Его уже нет в пригороде')
    if (target!.battleLevel < attacker.battleLevel - C().attackMaxLevelGap) refuse(`Слабее вас больше чем на ${C().attackMaxLevelGap} ур. — не по понятиям`)
    const why = ambushRefusal(target!, await ChatRedis.presenceAt(target!.id))
    if (why) refuse(why.replace(/, предмет не потрачен$/, ''))

    const battleId = await withTransaction(async tx => {
      const claimedAttacker = await tx.character.updateMany({ where: { id: attacker.id, status: 'ACTIVE', ...combatReady() }, data: { status: 'IN_BATTLE' } })
      if (!claimedAttacker.count) refuse('Сейчас вы заняты: закончите бой или смену')
      const claimedTarget = await tx.character.updateMany({ where: { id: target!.id, status: 'ACTIVE', ...combatReady() }, data: { status: 'IN_BATTLE' } })
      if (!claimedTarget.count) refuse('Его уже нет в пригороде')
      const battle = await tx.battle.create({ data: { type: 'PVP_DUEL', status: 'WAITING_PLAYERS', levelMin: 1, levelMax: 99, creatorId: attacker.id } })
      await tx.battleParticipant.createMany({ data: [
        { battleId: battle.id, characterId: attacker.id, side: 1, hpMax: attacker.hpMax, hpCurrent: attacker.hpCurrent },
        { battleId: battle.id, characterId: target!.id, side: 2, hpMax: target!.hpMax, hpCurrent: target!.hpCurrent },
      ] })
      await tx.gameNotice.create({ data: { characterId: target!.id, text: `⚠️ В пригороде на вас напал ${attacker.nickname}! Бой уже идёт. Проиграете — мешок достанется ему.` } })
      return battle.id
    })
    await markDuel(battleId, attacker.id, target!.id)
    try {
      await BattleService.beginDuelState(battleId)
    } catch (error) {
      await getRedis().del(BAG_KEY.duel(battleId))
      await withTransaction(async tx => {
        await tx.battle.update({ where: { id: battleId }, data: { status: 'CANCELLED', finishedAt: new Date() } })
        await tx.character.updateMany({ where: { id: { in: [attacker.id, target!.id] }, status: 'IN_BATTLE' }, data: { status: 'ACTIVE' } })
      })
      throw error
    }
    publish(privateRoom(target!.id), 'outskirts:attacked', { battleId, by: attacker.nickname })
    await leaveMap(attacker.id, mine)
    await leaveMap(target!.id, theirs)
    audit('outskirts.attack', { attackerId: attacker.id, targetId: target!.id, battleId })
    return { battleId, target: target!.nickname }
  },
}
