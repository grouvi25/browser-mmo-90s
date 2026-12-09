// =============================================================
// Свалка (Caesar №215, 03.12): «специальная локация, где можно порыться,
// найти что-то годное, открыть профессию „мусорщик“; при рытье в мусоре
// выпадают случайные ресурсы или с малой вероятностью поломанные вещи,
// которые нужно будет потом отремонтировать».
//
// Четыре кучи с картинки Валерия, у каждой своё сырьё (BalanceConfig.dump).
// Раскопка мгновенная, между раскопками пауза, в сутки — норма. Мусорщик
// получает больше раскопок, опыт профессии и шанс на вещь за уровень.
// =============================================================
import { randomInt } from 'node:crypto'
import type { Prisma } from '@prisma/client'
import { BalanceConfig } from '../../config/balance.config'
import { prisma } from '../../shared/db/prisma'
import { withIdempotency } from '../../shared/db/idempotency'
import { AppError } from '../../shared/errors/app-error'
import { ErrorCode } from '../../shared/errors/error-codes'
import { ResourcesService } from '../resources/resources.service'
import { EconomyService } from '../economy/economy.service'
import { professionLevelFromExp } from '../professions/professions'
import { moscowDay } from '../tickets/daily-ticket.service'

export const SCAVENGER = 'scavenger'
type Loot = { code: string; min: number; max: number; weight: number }

/** Случайное число от 0 до 1 с шагом 1e-6 — криптографический генератор, как у билетика. */
const roll = () => randomInt(0, 1_000_000) / 1_000_000

/** Выбор по весам. point — от 0 до суммы весов (для тестов). */
export function pickLoot(loot: Loot[], point?: number): Loot {
  const pool = loot.filter(row => row.weight > 0)
  const total = pool.reduce((sum, row) => sum + row.weight, 0)
  if (!pool.length || total <= 0) throw new AppError(ErrorCode.CONFLICT, 'В куче пусто', 409)
  let left = point ?? roll() * total
  for (const row of pool) {
    if (left < row.weight) return row
    left -= row.weight
  }
  return pool[pool.length - 1]
}

function heapOf(key: string) {
  const heap = BalanceConfig.dump.heaps[key]
  if (!heap) throw new AppError(ErrorCode.VALIDATION_ERROR, 'Нет такой кучи', 422)
  return heap
}

function rules(scavengerLevel: number | null) {
  const c = BalanceConfig.dump
  const scavenger = scavengerLevel !== null
  return {
    perDay: c.digsPerDay + (scavenger ? c.digsBonusScavenger : 0),
    brokenChance: Math.min(1, c.brokenChance + (scavenger ? scavengerLevel * c.brokenChancePerLevel : 0)),
  }
}

/** Сломанная вещь из Госмагазина: оружие или броня не дороже порога, прочность на исходе. */
async function brokenItem(tx: Prisma.TransactionClient, characterId: string) {
  const entries = await tx.governmentShopItem.findMany({
    where: { isAvailable: true, template: { isActive: true, type: { in: ['WEAPON', 'ARMOR'] } } },
    include: { template: true },
  })
  const fits = entries.filter(entry => (entry.overridePrice ?? entry.template.priceBase) <= BalanceConfig.dump.brokenMaxPrice)
  if (!fits.length) return null
  const t = fits[randomInt(0, fits.length)].template
  const [from, to] = BalanceConfig.dump.brokenDurability
  const share = from + roll() * Math.max(0, to - from)
  const item = await tx.itemInstance.create({
    data: {
      templateId: t.id, ownerId: characterId, quality: t.qualityBase,
      durabilityCurrent: Math.max(1, Math.floor(t.durabilityMax * share)), durabilityMax: t.durabilityMax,
      weight: t.weight, sourceType: 'DROP',
      freePoints: t.allocationMode === 'PLAYER' ? t.statBudget : 0,
    },
  })
  await tx.itemLog.create({ data: { itemId: item.id, characterId, actionCode: 'FOUND_IN_DUMP', details: { templateName: t.name, durability: item.durabilityCurrent } } })
  return { item, name: t.name, code: t.code }
}

const DAY_MS = 86_400_000

/**
 * Серия дней со всей нормой (Дима 05.12): «награды за 7 дней выработки всех
 * смен 3000 ₽, за 14 дней 5000 ₽, 30 дней 7000 ₽, при ежедневном входе».
 * streak — дней подряд, считая сегодняшний. По кругу: после последней
 * ступени счёт начинается заново, 31-й день идёт как 1-й.
 */
function streakSteps() {
  return BalanceConfig.dump.streakRewards.filter(row => row.days > 0 && row.rub > 0).sort((a, b) => a.days - b.days)
}

/** Премия за streak-й полный день подряд, ₽ (0 — не ступень). */
export function streakReward(streak: number): number {
  const steps = streakSteps()
  if (!steps.length || streak <= 0) return 0
  const cycle = steps[steps.length - 1].days
  const position = BalanceConfig.dump.streakCycle ? ((streak - 1) % cycle) + 1 : streak
  return steps.find(row => row.days === position)?.rub ?? 0
}

/** Ближайшая премия, если следующий полный день будет nextDay-м подряд. */
export function nextStreakReward(nextDay: number): { day: number; rub: number; left: number } | null {
  const steps = streakSteps()
  if (!steps.length) return null
  const horizon = steps[steps.length - 1].days
  for (let k = 0; k <= horizon; k++) {
    const rub = streakReward(nextDay + k)
    if (rub > 0) return { day: nextDay + k, rub, left: k + 1 }
  }
  return null
}

async function scavengerOf(db: Prisma.TransactionClient | typeof prisma, characterId: string) {
  return db.characterProfession.findUnique({ where: { characterId_professionCode: { characterId, professionCode: SCAVENGER } } })
}

export const DumpService = {
  /** Кучи с шансами, сколько раскопок осталось и когда можно снова. */
  async status(characterId: string) {
    const c = BalanceConfig.dump
    const day = moscowDay()
    const [scavenger, today, last, recent, lastFull] = await Promise.all([
      scavengerOf(prisma, characterId),
      prisma.dumpDig.count({ where: { characterId, day } }),
      prisma.dumpDig.findFirst({ where: { characterId }, orderBy: { createdAt: 'desc' }, select: { createdAt: true } }),
      prisma.dumpDig.findMany({ where: { characterId }, orderBy: { createdAt: 'desc' }, take: 8 }),
      prisma.dumpFullDay.findFirst({ where: { characterId }, orderBy: { day: 'desc' } }),
    ])
    // Серия жива, если последняя полная норма сегодня или вчера.
    const alive = lastFull && day.getTime() - lastFull.day.getTime() <= DAY_MS
    const streakNow = alive ? lastFull.streak : 0
    const todayFull = !!lastFull && lastFull.day.getTime() === day.getTime()

    const { perDay, brokenChance } = rules(scavenger ? scavenger.level : null)
    const codes = [...new Set(Object.values(c.heaps).flatMap(heap => heap.loot.map(row => row.code)))]
    const names = new Map((await prisma.resourceTemplate.findMany({ where: { code: { in: codes } }, select: { code: true, name: true } })).map(row => [row.code, row.name]))
    const readyAt = last ? new Date(last.createdAt.getTime() + c.cooldownSec * 1000) : null
    return {
      perDay,
      left: Math.max(0, perDay - today),
      readyAt: readyAt && readyAt.getTime() > Date.now() ? readyAt : null,
      cooldownSec: c.cooldownSec,
      brokenChance: Math.round(brokenChance * 1000) / 10,
      scavenger: scavenger ? { level: scavenger.level, exp: scavenger.exp } : null,
      bonusScavenger: c.digsBonusScavenger,
      streak: {
        days: streakNow,
        todayFull,
        steps: streakSteps(),
        // Ближайшая премия: следующий полный день (сегодня, если норма не добита,
        // иначе завтра) будет streak+1-м подряд; left — сколько полных дней до неё.
        next: nextStreakReward(streakNow + 1),
      },
      heaps: Object.entries(c.heaps).map(([key, heap]) => {
        const total = heap.loot.reduce((sum, row) => sum + row.weight, 0)
        return { key, name: heap.name, loot: heap.loot.map(row => ({
          code: row.code, name: names.get(row.code) ?? row.code, min: row.min, max: row.max,
          chance: Math.round((row.weight / total) * (1 - brokenChance) * 1000) / 10,
        })) }
      }),
      recent: recent.map(row => ({ heap: row.heap, kind: row.kind, code: row.code, name: row.kind === 'RESOURCE' ? names.get(row.code) ?? row.code : row.code, amount: row.amount, at: row.createdAt })),
    }
  },

  /** Порыться в куче. Повтор с тем же ключом не даёт второй находки. */
  async dig(characterId: string, heapKey: string, key: string) {
    const heap = heapOf(heapKey)
    return withIdempotency({ characterId, scope: 'dump.dig', key, execute: async tx => {
      // Две вкладки разом не должны обойти паузу: раскопки одного игрока идут по очереди.
      await tx.$executeRaw`SELECT id FROM characters WHERE id = ${characterId} FOR UPDATE`
      const c = BalanceConfig.dump
      const character = await tx.character.findUniqueOrThrow({ where: { id: characterId }, select: { status: true } })
      if (!['ACTIVE', 'WORKING'].includes(character.status)) throw new AppError(ErrorCode.CONFLICT, 'Сейчас не до свалки: персонаж занят', 409)
      const scavenger = await scavengerOf(tx, characterId)
      const { perDay, brokenChance } = rules(scavenger ? scavenger.level : null)
      const day = moscowDay()
      if (await tx.dumpDig.count({ where: { characterId, day } }) >= perDay) {
        throw new AppError(ErrorCode.CONFLICT, 'На сегодня нарылся. Сторож пустит завтра', 409)
      }
      const last = await tx.dumpDig.findFirst({ where: { characterId }, orderBy: { createdAt: 'desc' }, select: { createdAt: true } })
      const wait = last ? last.createdAt.getTime() + c.cooldownSec * 1000 - Date.now() : 0
      if (wait > 0) throw new AppError(ErrorCode.CONFLICT, `Передохни: копать снова через ${Math.ceil(wait / 60_000)} мин.`, 409)

      let found: { kind: 'RESOURCE' | 'ITEM'; code: string; name: string; amount: number; itemId?: string; durability?: number; durabilityMax?: number }
      const item = roll() < brokenChance ? await brokenItem(tx, characterId) : null
      if (item) {
        found = { kind: 'ITEM', code: item.code, name: item.name, amount: 1, itemId: item.item.id, durability: item.item.durabilityCurrent, durabilityMax: item.item.durabilityMax }
      } else {
        const row = pickLoot(heap.loot)
        const template = await tx.resourceTemplate.findUnique({ where: { code: row.code } })
        if (!template) throw new AppError(ErrorCode.CONFLICT, 'Куча пока пустая, загляни позже', 409)
        const amount = row.min + randomInt(0, Math.max(0, row.max - row.min) + 1)
        found = { kind: 'RESOURCE', code: row.code, name: template.name, amount }
        await ResourcesService.add(tx, { characterId, resourceTemplateId: template.id, amount, reasonCode: 'DUMP_DIG', refType: 'dump', refId: heapKey })
      }
      const dig = await tx.dumpDig.create({ data: { characterId, day, heap: heapKey, kind: found.kind, code: found.kind === 'ITEM' ? found.name : found.code, amount: found.amount, itemId: found.itemId ?? null } })

      let profession: { level: number; exp: number; levelUp: boolean } | null = null
      if (scavenger) {
        const exp = scavenger.exp + c.professionExpPerDig
        const level = professionLevelFromExp(exp)
        await tx.characterProfession.update({ where: { id: scavenger.id }, data: { exp, level } })
        profession = { level, exp, levelUp: level > scavenger.level }
      }
      const used = await tx.dumpDig.count({ where: { characterId, day } })

      // Норма дня выкопана — день в серию, на ступени премия. День уже мог попасть в серию
      // при меньшей норме (стал Мусорщиком или норму подняли днём, №234) — второй раз не пишем.
      let streak: { days: number; reward: number } | null = null
      const counted = used >= perDay && await tx.dumpFullDay.findUnique({ where: { characterId_day: { characterId, day } }, select: { id: true } })
      if (used >= perDay && !counted) {
        const yesterday = await tx.dumpFullDay.findUnique({
          where: { characterId_day: { characterId, day: new Date(day.getTime() - DAY_MS) } },
        })
        const days = (yesterday?.streak ?? 0) + 1
        const reward = streakReward(days)
        const row = await tx.dumpFullDay.create({ data: { characterId, day, streak: days, reward } })
        if (reward > 0) {
          await EconomyService.credit(tx, { characterId, amount: reward, reasonCode: 'DUMP_STREAK', refType: 'dump_streak', refId: row.id })
        }
        streak = { days, reward }
      }
      return { digId: dig.id, heap: heapKey, found, profession, streak, left: Math.max(0, perDay - used), readyAt: new Date(dig.createdAt.getTime() + c.cooldownSec * 1000) }
    } })
  },
}
