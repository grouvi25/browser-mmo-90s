// =============================================================
// Журнал боя: строки из ходов, сохранённых в battle_turns.
//
// Правка заказчика (20.10.2026): «Лог журнала должен сохраняться.
// Пусть будет 10 строк, и их можно листать 1-2-3-4-5 страница».
// Раньше журнал жил только в открытой странице: после перезагрузки или
// конца боя он пропадал, хотя каждый ход уже лежал в базе. Готовая
// строка хода (logLine) есть не у всех ходов и без имён («Удар в левая
// рука: 10»), поэтому текст собирается здесь из полей хода.
// =============================================================
import type { AttackHand, BattleAction, BodyZone } from '@prisma/client'
import { prisma } from '../../shared/db/prisma'
import { INTERCEPT_MARK } from './companions'
import { IDLE_FROZEN, IDLE_SKIP, IDLE_SURPRISED, IDLE_TOO_LATE } from './battle-timeout'
import { AppError } from '../../shared/errors/app-error'
import { ErrorCode } from '../../shared/errors/error-codes'

export const JOURNAL_PAGE_SIZE = 10

/** Куда пришёлся удар — винительный падеж: «в левую руку». */
const ZONE_TO: Record<BodyZone, string> = {
  HEAD: 'в голову', CHEST: 'в корпус', LEFT_ARM: 'в левую руку', RIGHT_ARM: 'в правую руку',
  LEFT_LEG: 'в левую ногу', RIGHT_LEG: 'в правую ногу', LEGS: 'по ногам',
}
const HAND: Record<AttackHand, string> = { LEFT_HAND: 'левой', RIGHT_HAND: 'правой' }

export type JournalKind = 'hit' | 'crit' | 'lucky' | 'critlucky' | 'idle' | 'dodge' | 'block' | 'move' | 'item' | 'weapon' | 'surrender'

export interface JournalTurn {
  action: BattleAction
  zone: BodyZone | null
  sourceHand: AttackHand | null
  hit: boolean; dodge: boolean; block: boolean; crit: boolean; blockPierced: boolean
  finalDamage: number
  logLine?: string | null
  /** Ход дальнобойным оружием: в журнале «выстрел», а не «удар»
   *  (просьба игрока 22.10: бандит с пистолетом «бьёт» с 4 клеток). */
  ranged?: boolean
  /** Боец в этом раунде бил с обеих рук (два пистолета): у выстрела тоже пишется рука,
   *  чтобы был виден урон с каждой (Дима 11.11). */
  bothHands?: boolean
}

/** Снятая третьим попаданием вещь (wounds.ts) дописывается к строке удара. */
const STRIP_NOTE = /(оружие выбито из (?:левой|правой) руки|(?:левая|правая) рука выведена из строя|броня на [а-яё ]+ сбита)/

/** Текст хода без имён: «удар левой в корпус, −5 HP» / «выстрел в голову — уворот». */
export function describeTurn(turn: JournalTurn): { kind: JournalKind; text: string } {
  const zone = turn.zone ? ` ${ZONE_TO[turn.zone]}` : ''
  // У выстрела с одного ствола руки нет: «выстрел левой» звучит странно. С двух
  // стволов рука нужна — «выстрел с левой в корпус, −12 HP», «выстрел с правой …».
  const hand = !turn.sourceHand ? '' : !turn.ranged ? ` ${HAND[turn.sourceHand]}` : turn.bothHands ? ` с ${HAND[turn.sourceHand]}` : ''
  const attack = turn.ranged ? 'выстрел' : 'удар'
  // Дима 15.11: попадание, которое броня или защита свели в ноль, тоже видно («−0 HP»).
  const damage = turn.finalDamage > 0 || (turn.hit && !turn.block && !turn.dodge) ? `, −${turn.finalDamage} HP` : ''
  switch (turn.action) {
    // «Походил, ударил» (правка заказчика 22.10): шаг — отдельной строкой.
    case 'MOVE': return { kind: 'move', text: 'делает шаг' }
    // Пропуск по таймеру (Дима 15.11): первый раз стоит, второй — замёрз до конца боя.
    case 'BLOCK':
      if (turn.logLine === IDLE_SKIP) return { kind: 'idle', text: 'пропустил ход и стоит' }
      if (turn.logLine === IDLE_FROZEN) return { kind: 'idle', text: 'замёрз до конца боя' }
      if (turn.logLine === IDLE_SURPRISED) return { kind: 'idle', text: 'застигнут врасплох и не успел ответить' }
      if (turn.logLine === IDLE_TOO_LATE) return { kind: 'idle', text: 'не успел ударить: противник быстрее и выбил первым' }
      return { kind: 'block', text: 'уходит в защиту' }
    // Строка хода называет вещь и что она сделала: иначе свиток выглядит пустым ходом.
    case 'USE_ITEM': {
      const used = turn.logLine?.match(/^Использовал (.+)$/)?.[1]
      return { kind: 'item', text: used ? `использует ${used}` : 'использует предмет из кармана' }
    }
    case 'CHANGE_WEAPON': return { kind: 'weapon', text: 'меняет оружие' }
    case 'SURRENDER': return { kind: 'surrender', text: 'сдаётся' }
    default: break
  }
  // Удар в выставленный блок: движок помечает его hit=true и block=true
  // (удар был, его погасили), поэтому проверяем блок первым — иначе в логе
  // выходил «удар в корпус» без урона, а не «блок» (заказчик 26.10).
  if (turn.block) {
    const counter = turn.logLine?.match(/ответка (\d+)/)?.[1]
    return { kind: 'block', text: `${attack}${hand}${zone} — блок${counter ? `, ответка −${counter} HP` : ''}` }
  }
  if (!turn.hit) return { kind: 'dodge', text: `${attack}${hand}${zone} — уворот` }
  const strip = turn.logLine?.match(STRIP_NOTE)?.[1]
  // Свиток отражения у защитника вернул бьющему часть урона.
  const reflected = turn.logLine?.match(/отражение (\d+)/)?.[1]
  // №199: сколько брони вычлось из удара; с 24.12 броня срабатывает не каждый раз.
  const armor = turn.logLine?.match(/\(броня (\d+|не сработала)\)/)?.[1]
  // Ответка на пробитый блок (counter.onPiercedBlock): удар прошёл, но защитник ответил.
  const countered = turn.logLine?.match(/ответка (\d+)/)?.[1]
  const tail = (armor ? ` (броня ${armor})` : '') + (strip ? ` — ${strip}` : '') + (reflected ? `, отражено −${reflected} HP` : '')
    + (countered ? `, ответка −${countered} HP` : '')
  // Дима 15.11: обычный удар серый, крит красный, удачный синий, крито-удачный
  // наполовину красный, наполовину синий. Крит, пробивший блок, раньше писался
  // только «пробил блок», и крит пропадал из журнала. Удачный без блока виден
  // по строке движка: «Удачный сквозь уворот», «Крито-удачный сквозь уворот».
  const lucky = turn.blockPierced || /удачн/i.test(turn.logLine ?? '')
  const pierced = turn.blockPierced ? ', пробил блок' : ''
  // Дима 18.12: «урон с двух рук, а одна строчка; с одной руки может быть промах,
  // а с другой попал» — рука подписана и у крита, и у удачного, как у серого удара.
  if (turn.crit && lucky) return { kind: 'critlucky', text: `крито-удачный${hand}${pierced}${zone}${damage}${tail}` }
  if (lucky) return { kind: 'lucky', text: `удачный${hand}${pierced}${zone}${damage}${tail}` }
  if (turn.crit) return { kind: 'crit', text: `крит${hand}${zone}${damage}${tail}` }
  return { kind: 'hit', text: `${attack}${hand}${zone}${damage}${tail}` }
}

export const BattleJournal = {
  /** Страница журнала: новые строки сверху, по 10 на страницу. Журнал
   *  открыт любому игроку, как в «Апехе»: бой — событие города. */
  async page(battleId: string, page = 1, perPage = JOURNAL_PAGE_SIZE) {
    const battle = await prisma.battle.findUnique({
      where: { id: battleId },
      select: {
        id: true, type: true, status: true, roundCount: true, startedAt: true, finishedAt: true, winnerParticipantId: true,
        participants: { select: { id: true, characterId: true, botId: true, side: true, isAlive: true, isSurrendered: true, expGained: true, damageDealt: true, character: { select: { nickname: true } }, bot: { select: { name: true, equipment: true } } } },
      },
    })
    if (!battle) throw new AppError(ErrorCode.BATTLE_NOT_FOUND, 'Бой не найден', 404)

    const total = await prisma.battleTurn.count({ where: { battleId } })
    const pages = Math.max(1, Math.ceil(total / perPage))
    const current = Math.min(Math.max(1, Math.floor(page)), pages)
    const turns = await prisma.battleTurn.findMany({
      where: { battleId },
      orderBy: [{ roundNumber: 'desc' }, { createdAt: 'desc' }, { id: 'desc' }],
      skip: (current - 1) * perPage,
      take: perPage,
    })

    const nameOf = new Map<string, string>()
    const sideOf = new Map<string, number>()
    for (const p of battle.participants) {
      const key = p.characterId ?? p.botId
      if (!key) continue
      nameOf.set(key, p.character?.nickname ?? p.bot?.name ?? 'Боец')
      sideOf.set(key, p.side)
    }
    // Боевой помощник: подписывается своим именем и сражается за сторону хозяина.
    const helperIds = [...new Set(turns.flatMap(t => [t.actorHelperId, t.targetHelperId]).filter((id): id is string => !!id))]
    if (helperIds.length) {
      const helpers = await prisma.helper.findMany({ where: { id: { in: helperIds } }, select: { id: true, name: true, characterId: true } })
      for (const h of helpers) { nameOf.set(h.id, `${h.name} (помощник)`); sideOf.set(h.id, sideOf.get(h.characterId) ?? 1) }
    }
    // Собака хозяина — тоже своим именем и за его сторону; по ней тоже бьют (28.10).
    const petIds = [...new Set(turns.flatMap(t => [t.actorPetId, t.targetPetId]).filter((id): id is string => !!id))]
    if (petIds.length) {
      const pets = await prisma.characterPet.findMany({ where: { id: { in: petIds } }, select: { id: true, name: true, characterId: true } })
      for (const pet of pets) { nameOf.set(pet.id, `${pet.name} (собака)`); sideOf.set(pet.id, sideOf.get(pet.characterId) ?? 1) }
    }
    const name = (id: string | null) => (id ? nameOf.get(id) ?? 'Боец' : null)
    const winner = battle.participants.find(p => p.id === battle.winnerParticipantId)

    // Дальнобойность оружия каждого хода: выстрелы подписываются выстрелами.
    // Игроки — по weaponId хода; боты weaponId не пишут, их оружие берём
    // из equipment бота по коду шаблона.
    const weaponIds = [...new Set(turns.map(t => t.weaponId).filter((id): id is string => !!id))]
    const rangedOf = new Map<string, boolean>()
    if (weaponIds.length) {
      const weapons = await prisma.itemInstance.findMany({
        where: { id: { in: weaponIds } },
        select: { id: true, template: { select: { maxRange: true } } },
      })
      for (const w of weapons) rangedOf.set(w.id, (w.template.maxRange ?? 1) > 1)
    }
    const botRangedOf = new Map<string, boolean>()
    const botCodes = new Set<string>()
    for (const p of battle.participants) {
      if (!p.bot?.equipment || typeof p.bot.equipment !== 'object') continue
      const code = (p.bot.equipment as Record<string, unknown>).mainWeapon
      if (typeof code === 'string' && code) botCodes.add(code)
    }
    if (botCodes.size) {
      const templates = await prisma.itemTemplate.findMany({
        where: { code: { in: [...botCodes] } },
        select: { code: true, maxRange: true },
      })
      for (const t of templates) botRangedOf.set(t.code, (t.maxRange ?? 1) > 1)
    }
    const isRanged = (turn: { weaponId: string | null; actorBotId: string | null }) => {
      if (turn.weaponId) return rangedOf.get(turn.weaponId) ?? false
      if (turn.actorBotId) {
        const bot = battle.participants.find(p => p.botId === turn.actorBotId)
        const code = bot?.bot?.equipment && typeof bot.bot.equipment === 'object'
          ? (bot.bot.equipment as Record<string, unknown>).mainWeapon : null
        return typeof code === 'string' ? botRangedOf.get(code) ?? false : false
      }
      return false
    }
    // Раунды, где боец стрелял или бил с обеих рук.
    const handsOf = new Map<string, Set<string>>()
    for (const t of turns) {
      const actor = t.actorCharId ?? t.actorBotId
      if (!actor || !t.sourceHand || !t.weaponId) continue
      const key = `${t.roundNumber}:${actor}`
      handsOf.set(key, (handsOf.get(key) ?? new Set()).add(t.sourceHand))
    }
    const bothHands = (t: { roundNumber: number; actorCharId: string | null; actorBotId: string | null }) =>
      (handsOf.get(`${t.roundNumber}:${t.actorCharId ?? t.actorBotId}`)?.size ?? 0) > 1

    return {
      battle: {
        id: battle.id, type: battle.type, status: battle.status, rounds: battle.roundCount,
        startedAt: battle.startedAt, finishedAt: battle.finishedAt,
        winner: winner ? winner.character?.nickname ?? winner.bot?.name ?? null : null,
        // Итог боя (обращение №63): кто погиб, кто сдался и сколько опыта получил.
        fighters: battle.status === 'FINISHED' ? battle.participants.map(p => ({
          name: p.character?.nickname ?? p.bot?.name ?? 'Боец', side: p.side,
          alive: p.isAlive, surrendered: p.isSurrendered, exp: p.expGained, damage: p.damageDealt,
        })) : [],
      },
      items: turns.map(turn => {
        const actorId = turn.actorCharId ?? turn.actorBotId ?? turn.actorHelperId ?? turn.actorPetId
        const described = describeTurn({ ...turn, ranged: isRanged(turn), bothHands: bothHands(turn) })
        // Удар по хозяину, принятый помощником на себя. Прямой удар по
        // помощнику на поле (с 28.10) так не подписывается.
        const intercepted = !!turn.targetHelperId && turn.hit && (turn.logLine ?? '').startsWith(INTERCEPT_MARK)
        const { kind, text } = intercepted ? { kind: described.kind, text: described.text + ' — принял на себя' } : described
        return {
          id: turn.id,
          round: turn.roundNumber,
          at: turn.createdAt,
          actor: name(actorId) ?? 'Боец',
          target: name(turn.targetCharId ?? turn.targetBotId ?? turn.targetHelperId ?? turn.targetPetId),
          side: actorId ? sideOf.get(actorId) ?? 1 : 1,
          kind,
          text,
        }
      }),
      page: current, pages, total,
    }
  },
}
