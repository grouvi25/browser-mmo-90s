// =============================================================
// ЗАМОК ДОСКИ (09.12): чтобы двое разработчиков не правили одно и то же.
//
// Перед выкладкой на прод каждый новый коммит в main проверяется здесь:
//   1. автор известен (почта из git → имя на доске);
//   2. в сообщении есть номер задачи: «№229» (обращение) или «задача 146»;
//   3. задача свободна (тогда она берётся за автора) или уже его;
//   4. файлы коммита не правит чужая задача, которая сейчас в работе.
// Не прошло — выкладка стоит, бот пишет в «Задачи», кто и что, с кнопками
// «Уступаю» (для хозяина задачи) и «Пропустить» (для Миши). Прошло — файлы
// записываются за задачей. После выкладки бот пишет, что выкачено, и
// закрывает задачи, которые коммит назвал словом «готово»/«закрывает».
//
// Проверка стоит на сервере (шаг CD), поэтому её не обойти ни человеку, ни
// нейронке; тот же вопрос до пуша задаёт хук .githooks/pre-push (dry).
// =============================================================
import type { DevBoardItem } from '@prisma/client'
import { env } from '../../config/env'
import { prisma } from '../../shared/db/prisma'
import { logger } from '../../shared/logger/logger'
import { esc } from './dev-board.cards'

export type GateCommit = { sha: string; email: string; name: string; message: string; files: string[] }
export type GateProblem =
  | { kind: 'author'; sha: string; text: string }
  | { kind: 'noref'; sha: string; text: string }
  | { kind: 'missing'; sha: string; text: string }
  | { kind: 'taken'; sha: string; text: string; itemId: number; owner: string; person: string }
  | { kind: 'locked'; sha: string; text: string; itemId: number; owner: string; person: string; files: string[] }

/** Ссылка на задачу в тексте коммита. */
export type Ref = { ticket: number } | { task: number }

const REF_RE = /№\s?(\d{1,6})|задач[аеиу]\s+(\d{1,6})/gi
const CLOSE_RE = /(?:закрывает|закрыто|закрыл[аи]?|готово)\s*[:—-]?\s*((?:(?:№\s?\d{1,6}|задач[аеиу]\s+\d{1,6})(?:\s*(?:,|и)\s*)?)+)/gi

export function parseRefs(text: string): Ref[] {
  const out: Ref[] = []
  for (const m of text.matchAll(REF_RE)) {
    const ref: Ref = m[1] ? { ticket: Number(m[1]) } : { task: Number(m[2]) }
    if (!out.some(r => JSON.stringify(r) === JSON.stringify(ref))) out.push(ref)
  }
  return out
}

/** Что коммит объявил готовым: «Готово: №229, №230», «закрывает задача 146». */
export function parseCloses(text: string): Ref[] {
  const out: Ref[] = []
  for (const m of text.matchAll(CLOSE_RE)) for (const ref of parseRefs(m[1])) {
    if (!out.some(r => JSON.stringify(r) === JSON.stringify(ref))) out.push(ref)
  }
  return out
}

/** Общие файлы, которые правят все и всегда: замок на них только мешал бы. */
const ALWAYS_SHARED = [/(^|\/)package-lock\.json$/, /\.md$/i, /^docs\//, /^backend\/prisma\/migrations\//, /^backend\/prisma\/schema\.prisma$/]
export const lockable = (file: string) => !ALWAYS_SHARED.some(re => re.test(file))

/** «Миша (нейронка)» → «Миша». */
const person = (name: string | null | undefined) => (name ?? '').replace(/\s*\(.*\)\s*$/, '').trim()

/** Замок живёт, пока по задаче что-то происходит: двое суток тишины — файлы свободны. */
export const LOCK_TTL_MS = 48 * 3_600_000

/**
 * Проверка без записи: что не так с этими коммитами. Чистая функция —
 * задачи и настройки передаются, поэтому её легко проверить тестом.
 */
export function evaluate(commits: GateCommit[], items: DevBoardItem[], cfg: GateSettings, now = Date.now()) {
  const problems: GateProblem[] = []
  const takes: { itemId: number; person: string }[] = []
  const touched = new Map<number, Set<string>>()
  const findItem = (ref: Ref) => items.find(item => ('ticket' in ref ? item.ticketNumber === ref.ticket : item.id === ref.task))
  const refText = (ref: Ref) => ('ticket' in ref ? `№${ref.ticket}` : `задача ${ref.task}`)
  for (const c of commits) {
    if (cfg.allowed?.includes(c.sha)) continue
    const short = c.sha.slice(0, 8)
    const who = authorOf(c, cfg)
    if (!who) { problems.push({ kind: 'author', sha: c.sha, text: `${short}: неизвестный автор ${c.name} — добавьте его почту в доску` }); continue }
    const refs = [...parseRefs(c.message), ...(cfg.links?.[c.sha] ?? []).map(id => ({ task: id }) as Ref)]
    if (!refs.length) { problems.push({ kind: 'noref', sha: c.sha, text: `${short} (${who}): нет номера задачи в сообщении — допишите «№…» или «задача …»` }); continue }
    const mine: DevBoardItem[] = []
    for (const ref of refs) {
      const item = findItem(ref)
      if (!item) { problems.push({ kind: 'missing', sha: c.sha, text: `${short} (${who}): ${refText(ref)} нет на доске` }); continue }
      const owner = person(item.takenBy)
      if (item.status === 'TAKEN' && owner && owner !== who && !item.yieldTo.includes(who)) {
        problems.push({ kind: 'taken', sha: c.sha, itemId: item.id, owner, person: who, text: `${short} (${who}): ${refText(ref)} взял ${owner}` })
        continue
      }
      if (item.status === 'OPEN' && !takes.some(t => t.itemId === item.id)) takes.push({ itemId: item.id, person: who })
      mine.push(item)
    }
    // Чужие задачи в работе, чьи файлы этот коммит трогает.
    const files = c.files.filter(lockable)
    for (const other of items) {
      if (other.status !== 'TAKEN' || mine.some(m => m.id === other.id)) continue
      const owner = person(other.takenBy)
      if (!owner || owner === who || other.yieldTo.includes(who)) continue
      if (other.lastPushAt && now - other.lastPushAt.getTime() > LOCK_TTL_MS) continue
      const clash = files.filter(f => other.files.includes(f))
      if (clash.length) {
        problems.push({ kind: 'locked', sha: c.sha, itemId: other.id, owner, person: who, files: clash, text: `${short} (${who}): ${clash.slice(0, 3).join(', ')}${clash.length > 3 ? ` и ещё ${clash.length - 3}` : ''} — их правит ${owner} по ${label(other)}` })
      }
    }
    for (const item of mine) {
      const set = touched.get(item.id) ?? new Set<string>()
      for (const f of files) set.add(f)
      touched.set(item.id, set)
    }
  }
  return { ok: problems.length === 0, problems, takes, touched }
}

export function authorOf(c: Pick<GateCommit, 'email' | 'name'>, cfg: GateSettings): string | null {
  const byEmail = cfg.gitAuthors?.[c.email.toLowerCase()]
  return byEmail ?? cfg.gitAuthors?.[`name:${c.name}`] ?? null
}

const label = (item: Pick<DevBoardItem, 'ticketNumber' | 'id'>) => (item.ticketNumber ? `№${item.ticketNumber}` : `задача ${item.id}`)

/**
 * Вывод `git log --no-merges --format=%x1e%H%x1f%ae%x1f%an%x1f%B%x1f --name-only`:
 * записи через \x1e, поля через \x1f, после тела — список файлов.
 */
export function parseGitLog(raw: string): GateCommit[] {
  return raw.split('\x1e').map(rec => rec.split('\x1f')).filter(parts => parts.length >= 5 && /^[0-9a-f]{40}$/.test(parts[0].trim())).map(parts => ({
    sha: parts[0].trim(),
    email: parts[1].trim(),
    name: parts[2].trim(),
    message: parts[3].trim(),
    files: parts[4].split('\n').map(f => f.trim()).filter(Boolean),
  }))
}

// ── Настройки замка в site_settings.dev_board ─────────────────
export type GateSettings = {
  /** почта (в нижнем регистре) или «name:Имя в git» → имя на доске */
  gitAuthors?: Record<string, string>
  /** коммиты, которые Миша разрешил выкатить как есть */
  allowed?: string[]
  /** коммит без номера, привязанный к задаче задним числом */
  links?: Record<string, number[]>
  /** остановленные выкладки: кнопки «Уступаю» и «Пропустить» ссылаются сюда */
  blocks?: Record<string, { shas: string[]; asks: { itemId: number; owner: string; person: string }[]; at: number }>
  /** проверено и ждёт выкладки: после неё бот скажет, что выкачено */
  pending?: { sha: string; commits: { sha: string; who: string; subject: string; items: number[]; closes: number[] }[] }
}

const KEY = 'dev_board'
async function load(): Promise<GateSettings & Record<string, unknown>> {
  const row = await prisma.siteSetting.findUnique({ where: { key: KEY } })
  return (row?.value as GateSettings & Record<string, unknown> | undefined) ?? {}
}
async function save(patch: Partial<GateSettings>) {
  const next = { ...(await load()), ...patch }
  await prisma.siteSetting.upsert({ where: { key: KEY }, update: { value: next as object }, create: { key: KEY, value: next as object } })
}

async function tgSend(text: string, buttons?: { text: string; data: string }[][]) {
  if (!env.TELEGRAM_BOT_TOKEN || !env.DEV_BOARD_CHAT_ID) return
  const topic = (await load() as { tasksTopic?: number }).tasksTopic
  try {
    await fetch(`https://api.telegram.org/bot${env.TELEGRAM_BOT_TOKEN}/sendMessage`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, signal: AbortSignal.timeout(8000),
      body: JSON.stringify({
        chat_id: env.DEV_BOARD_CHAT_ID, parse_mode: 'HTML', text, disable_web_page_preview: true,
        ...(topic ? { message_thread_id: topic } : {}),
        ...(buttons?.length ? { reply_markup: { inline_keyboard: buttons.map(r => r.map(b => ({ text: b.text, callback_data: b.data }))) } } : {}),
      }),
    })
  } catch (err) {
    logger.warn({ err }, '[DevBoard] замок: сообщение не ушло')
  }
}

/** Свежие данные для проверки: все незакрытые задачи и названные в коммитах. */
async function itemsFor(commits: GateCommit[], cfg: GateSettings) {
  const tickets = new Set<number>(), tasks = new Set<number>()
  for (const c of commits) {
    for (const ref of parseRefs(c.message)) { if ('ticket' in ref) tickets.add(ref.ticket); else tasks.add(ref.task) }
    for (const id of cfg.links?.[c.sha] ?? []) tasks.add(id)
  }
  // Обращение есть, а карточки на доске ещё нет (пришло до доски): заводим.
  for (const number of tickets) {
    const exists = await prisma.devBoardItem.findUnique({ where: { ticketNumber: number }, select: { id: true } })
    if (exists) continue
    const ticket = await prisma.supportTicket.findUnique({ where: { number }, select: { subject: true, character: { select: { nickname: true } } } })
    if (ticket) await prisma.devBoardItem.create({ data: { ticketNumber: number, title: `${ticket.character.nickname} · ${ticket.subject}` } })
  }
  return prisma.devBoardItem.findMany({
    where: { OR: [{ status: { not: 'DONE' } }, { ticketNumber: { in: [...tickets] } }, { id: { in: [...tasks] } }] },
  })
}

const subjectOf = (message: string) => message.split('\n')[0].slice(0, 120)

/**
 * Ответ на кнопку. note — сработало: бот допишет это в сообщение и уберёт кнопку,
 * иначе нажатие не видно (Егор 10.12: «кнопки не нажимаются», а они сработали).
 * Без note — отказ: сообщение не меняется, текст показываем окном.
 */
export type Pressed = { answer: string; note?: string }

export const BoardGate = {
  /**
   * Проверить коммиты перед выкладкой. dry — только ответ (хук до пуша);
   * иначе прошло — задачи взяты и файлы записаны за ними, не прошло — бот
   * пишет в «Задачи». sha — вершина выкладки, для сообщения «выкачено».
   */
  async check(commits: GateCommit[], opts: { dry: boolean; sha?: string; onTake?: (itemId: number, who: string) => Promise<void> }) {
    const cfg = await load()
    const items = await itemsFor(commits, cfg)
    const result = evaluate(commits, items, cfg)
    if (opts.dry) return { ok: result.ok, problems: result.problems.map(p => p.text) }
    if (!result.ok) {
      const id = Date.now().toString(36)
      const asks = result.problems.filter((p): p is Extract<GateProblem, { itemId: number }> => p.kind === 'taken' || p.kind === 'locked')
        .filter((p, i, all) => all.findIndex(q => q.itemId === p.itemId && q.person === p.person) === i)
        .map(p => ({ itemId: p.itemId, owner: p.owner, person: p.person }))
      const blocks = Object.fromEntries(Object.entries(cfg.blocks ?? {}).sort((a, b) => b[1].at - a[1].at).slice(0, 9))
      blocks[id] = { shas: [...new Set(result.problems.map(p => p.sha))], asks, at: Date.now() }
      await save({ blocks })
      const buttons = [
        ...asks.map((a, i) => [{ text: `${a.owner}: уступаю ${a.person} ${label(items.find(it => it.id === a.itemId)!)}`, data: `gy:${id}:${i}` }]),
        [{ text: 'Пропустить (только Миша)', data: `ga:${id}` }],
      ]
      await tgSend([
        '<b>⛔ Выкладка остановлена</b>',
        ...result.problems.map(p => `• ${esc(p.text)}`),
        '',
        'Нажмите кнопку ниже, потом перевыкатите: новый пуш или Re-run в GitHub.',
      ].join('\n'), buttons)
      return { ok: false, problems: result.problems.map(p => p.text) }
    }
    const now = new Date()
    for (const take of result.takes) {
      const changed = await prisma.devBoardItem.updateMany({ where: { id: take.itemId, status: 'OPEN' }, data: { status: 'TAKEN', takenBy: take.person, lastPushAt: now } })
      if (changed.count && opts.onTake) await opts.onTake(take.itemId, take.person)
    }
    for (const [itemId, files] of result.touched) {
      const item = await prisma.devBoardItem.findUnique({ where: { id: itemId }, select: { files: true } })
      if (!item) continue
      await prisma.devBoardItem.update({ where: { id: itemId }, data: { files: [...new Set([...item.files, ...files])].slice(0, 300), lastPushAt: now, remindedAt: null } })
    }
    if (opts.sha) {
      const byRef = (ref: Ref) => items.find(i => ('ticket' in ref ? i.ticketNumber === ref.ticket : i.id === ref.task))?.id
      await save({
        pending: {
          sha: opts.sha,
          commits: commits.map(c => ({
            sha: c.sha, who: authorOf(c, cfg) ?? c.name, subject: subjectOf(c.message),
            items: [...parseRefs(c.message).map(byRef), ...(cfg.links?.[c.sha] ?? [])].filter((x): x is number => x != null),
            closes: parseCloses(c.message).map(byRef).filter((x): x is number => x != null),
          })),
        },
      })
    }
    if (result.takes.length) {
      const names = result.takes.map(t => `${t.person} взял ${label(items.find(i => i.id === t.itemId)!)}`)
      await tgSend(`🔒 По коммитам: ${esc(names.join(', '))}`)
    }
    return { ok: true, problems: [] as string[] }
  },

  /** Выкладка прошла: что выкачено и какие задачи закрыты. */
  async deployed(sha: string, done: (itemId: number, who: string) => Promise<void>) {
    const cfg = await load()
    const pending = cfg.pending
    if (!pending || pending.sha !== sha) return
    const lines: string[] = []
    for (const c of pending.commits) {
      for (const id of c.closes) {
        const item = await prisma.devBoardItem.findUnique({ where: { id } })
        if (item && item.status !== 'DONE') await done(id, c.who)
      }
      lines.push(`• ${esc(c.who)}: ${esc(c.subject)}${c.closes.length ? ' ✅' : ''}`)
    }
    await save({ pending: undefined })
    if (lines.length) await tgSend([`<b>🚀 Выкачено</b> <code>${sha.slice(0, 8)}</code>`, ...lines.slice(0, 20)].join('\n'))
  },

  /** «Уступаю»: хозяин задачи пускает второго в свои файлы (и в саму задачу). */
  async yieldFor(blockId: string, index: number, presser: string): Promise<Pressed> {
    const cfg = await load()
    const ask = cfg.blocks?.[blockId]?.asks[index]
    if (!ask) return { answer: 'Устарело', note: '⌛ Устарело' }
    if (presser !== ask.owner) return { answer: `Уступить может только ${ask.owner}` }
    const item = await prisma.devBoardItem.findUnique({ where: { id: ask.itemId } })
    if (!item) return { answer: 'Нет такой задачи', note: '⌛ Задачи уже нет' }
    if (!item.yieldTo.includes(ask.person)) await prisma.devBoardItem.update({ where: { id: item.id }, data: { yieldTo: [...item.yieldTo, ask.person] } })
    await tgSend(`🤝 ${esc(ask.owner)} уступил ${esc(ask.person)} ${label(item)}. Перевыкатите: новый пуш или Re-run в GitHub.`)
    return { answer: 'Уступил', note: `🤝 ${ask.owner} уступил ${ask.person} ${label(item)}` }
  },

  /** «Пропустить»: Миша разрешает выкатить эти коммиты как есть. */
  async allow(blockId: string, presser: string, isOwner: boolean): Promise<Pressed> {
    if (!isOwner) return { answer: 'Пропускает только Миша' }
    const cfg = await load()
    const block = cfg.blocks?.[blockId]
    if (!block) return { answer: 'Устарело', note: '⌛ Устарело' }
    await save({ allowed: [...new Set([...(cfg.allowed ?? []), ...block.shas])].slice(-200) })
    await tgSend(`✅ ${esc(presser)} пропустил ${block.shas.map(s => s.slice(0, 8)).join(', ')}. Перевыкатите: новый пуш или Re-run в GitHub.`)
    return { answer: 'Пропущено', note: `✅ Пропустил ${presser}` }
  },

  /** /yield 233 — попросить уступить заранее, до пуша. */
  async ask(ref: Ref, who: string) {
    const item = 'ticket' in ref
      ? await prisma.devBoardItem.findUnique({ where: { ticketNumber: ref.ticket } })
      : await prisma.devBoardItem.findUnique({ where: { id: ref.task } })
    if (!item || item.status !== 'TAKEN') return void await tgSend('Эта задача сейчас ни у кого не в работе — берите и делайте.')
    const owner = person(item.takenBy)
    if (owner === who) return void await tgSend('Это и так ваша задача.')
    await tgSend(`🙏 ${esc(who)} просит ${esc(owner)} уступить ${label(item)}${item.files.length ? ` (файлы: ${esc(item.files.slice(0, 5).join(', '))}${item.files.length > 5 ? '…' : ''})` : ''}`,
      [[{ text: `Уступаю ${who}`, data: `gk:${item.id}:${who}` }, { text: 'Нет', data: `gn:${item.id}:${who}` }]])
  },

  async answerAsk(itemId: number, to: string, yes: boolean, presser: string): Promise<Pressed> {
    const item = await prisma.devBoardItem.findUnique({ where: { id: itemId } })
    if (!item || item.status !== 'TAKEN') return { answer: 'Уже не в работе', note: '⌛ Задача уже не в работе' }
    const owner = person(item.takenBy)
    if (presser !== owner) return { answer: `Отвечает ${owner}` }
    if (yes && !item.yieldTo.includes(to)) await prisma.devBoardItem.update({ where: { id: itemId }, data: { yieldTo: [...item.yieldTo, to] } })
    await tgSend(yes ? `🤝 ${esc(owner)} уступил ${esc(to)} ${label(item)}` : `✋ ${esc(owner)} пока не уступает ${label(item)} — договоритесь в чате`)
    return yes ? { answer: 'Уступил', note: `🤝 ${owner} уступил` } : { answer: 'Отказал', note: `✋ ${owner} пока не уступает` }
  },

  /** Коммит без номера — привязать к задаче задним числом (для нейронок). */
  async link(sha: string, ref: Ref) {
    const item = 'ticket' in ref
      ? await prisma.devBoardItem.findUnique({ where: { ticketNumber: ref.ticket } })
      : await prisma.devBoardItem.findUnique({ where: { id: ref.task } })
    if (!item) return { ok: false, error: 'Нет такой задачи на доске' }
    const cfg = await load()
    const links = { ...(cfg.links ?? {}) }
    links[sha] = [...new Set([...(links[sha] ?? []), item.id])]
    const keep = Object.entries(links).slice(-300)
    await save({ links: Object.fromEntries(keep) })
    return { ok: true, itemId: item.id }
  },

  /** «Ещё делаю»: хозяин подтверждает, что задача живая. */
  async alive(itemId: number, presser: string): Promise<Pressed> {
    const item = await prisma.devBoardItem.findUnique({ where: { id: itemId } })
    if (!item || item.status !== 'TAKEN') return { answer: 'Уже не в работе', note: '⌛ Задача уже не в работе' }
    if (person(item.takenBy) !== presser) return { answer: `Задачу взял ${person(item.takenBy)}, отвечает только он` }
    await prisma.devBoardItem.update({ where: { id: itemId }, data: { lastPushAt: new Date(), remindedAt: null } })
    return { answer: 'Отметил: ещё делаете', note: `✅ ${presser}: ещё делаю` }
  },

  /** «Отпустить» под напоминанием: хозяин или Миша. Закрытую задачу старая кнопка не откроет. */
  async release(itemId: number, presser: string, isOwner: boolean, free: (itemId: number) => Promise<unknown>): Promise<Pressed> {
    const item = await prisma.devBoardItem.findUnique({ where: { id: itemId } })
    if (!item || item.status !== 'TAKEN') return { answer: 'Уже не в работе', note: '⌛ Задача уже не в работе' }
    if (person(item.takenBy) !== presser && !isOwner) return { answer: `Задачу взял ${person(item.takenBy)}, отпускает только он` }
    await free(itemId)
    return { answer: 'Отпущена, можно брать', note: `🔓 ${presser}: отпустил, можно брать` }
  },

  /**
   * Раз в час (воркер): задача сутки без движения — напомнить хозяину;
   * ещё сутки после напоминания — снять, чтобы взял другой.
   */
  async sweep(free: (itemId: number) => Promise<void>, now = Date.now()) {
    const taken = await prisma.devBoardItem.findMany({ where: { status: 'TAKEN' } })
    for (const item of taken) {
      const last = (item.lastPushAt ?? item.updatedAt).getTime()
      if (now - last < 24 * 3_600_000) continue
      if (!item.remindedAt) {
        await prisma.devBoardItem.update({ where: { id: item.id }, data: { remindedAt: new Date(now) } })
        await tgSend(`⏰ ${esc(person(item.takenBy))}, ${label(item)} «${esc(item.title)}» сутки без движения. Ещё делаете?`,
          [[{ text: 'Ещё делаю', data: `gl:${item.id}` }, { text: 'Отпустить', data: `free:${item.id}` }]])
      } else if (now - item.remindedAt.getTime() >= 24 * 3_600_000) {
        await free(item.id)
        await tgSend(`🔓 ${label(item)} снята с ${esc(person(item.takenBy))}: двое суток без движения. Можно брать.`)
      }
    }
  },
}
