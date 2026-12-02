import type { Prisma } from '@prisma/client'
import { prisma } from '../../shared/db/prisma'
import { AppError } from '../../shared/errors/app-error'
import { DollarsService } from '../dollars/dollars.service'
import { EconomyService } from '../economy/economy.service'
import { normalizeAllocation } from '../items/item-stats.formulas'
import { WorkService } from '../work/work.service'
import { CityConfig } from '../city/city.config'
import { PROFESSION_NAMES } from '../professions/professions'
import { BalanceConfig } from '../../config/balance.config'

const LEGACY_COMPLETED = 7
const LETTER_PENDING = 8
const COMPLETED = 9
const REWARD = { rubles: 5000, dollars: 100 }

const character = {
  id: true, nickname: true, tutorialStep: true, money: true, battleLevel: true, battleExp: true,
  stats: { select: { str: true, pointsAvailable: true } },
} satisfies Prisma.CharacterSelect

type Character = Prisma.CharacterGetPayload<{ select: typeof character }>
type GuideDb = Pick<Prisma.TransactionClient, 'itemInstance' | 'governmentShopItem' | 'battleParticipant' | 'characterProfession' | 'workShift'>
/** Профессия, которую обучение советует первой: смена без сырья, общий «Рабочий набор». */
const FIRST_PROFESSION = 'scrap_collector'
/** Училище и Промзона открываются новичку со 2-го боевого уровня
 *  (frontend/src/shared/lib/location-levels.ts) — до него обучение ведёт в бои. */
const CRAFT_LEVEL = 2
type Action = 'complete' | 'dismiss-letter'

const weaponSelect = { id: true, name: true, weaponType: true } as const

function status(step: number | null) {
  return {
    active: step !== null && step < LEGACY_COMPLETED,
    completed: step !== null && step >= LEGACY_COMPLETED,
    letterPending: step === LETTER_PENDING,
    reward: REWARD,
  }
}

/** Оружие готово. Дальше свободные очки характеристик, если они есть, потом
 *  первый бой (Дима 26.11: «продолжить на бой, как с ботами, после первого
 *  боя заканчивалось»). Любой завершённый бой засчитывается, победа не нужна.
 *  02.12 (предложение Caesar №215, Дима «на 100% согласен»): после боя —
 *  профессия в Училище и первая смена по ней, награда после смены. */
async function afterWeapon(db: GuideDb, player: Character) {
  if ((player.stats?.pointsAvailable ?? 0) > 0) return { lesson: 'stats' as const }
  const fought = await db.battleParticipant.findFirst({
    where: { characterId: player.id, battle: { status: { in: ['FINISHED', 'TECHNICAL_WIN'] } } },
    select: { id: true },
  })
  if (!fought) return { lesson: 'fight' as const }
  // Дима 02.12: «2–3 боя в обучении: первый с оружием, второй — взять броню,
  // раскидать в неё статы, чтобы игрок запомнил, куда нажимать».
  const armor = await armorLesson(db, player)
  if (armor) return armor
  const fights = await db.battleParticipant.count({
    where: { characterId: player.id, battle: { status: { in: ['FINISHED', 'TECHNICAL_WIN'] } } },
  })
  if (fights < 2) return { lesson: 'fight2' as const }
  return afterFight(db, player)
}

const armorSelect = { id: true, name: true, armorSlot: true } as const

/** Сколько очков вещи уже вложено: «сама вещь» и статы, обереги, мастерства. */
function spentPoints(allocation: unknown, bonuses: unknown): number {
  const total = (value: unknown): number => {
    if (typeof value === 'number') return Math.abs(value)
    if (value && typeof value === 'object') return Object.values(value).reduce<number>((sum, inner) => sum + total(inner), 0)
    return 0
  }
  return total(allocation) + total(bonuses)
}

/** Урок брони: купить в Госмагазине, надеть, вложить очки. null — пройден. */
async function armorLesson(db: GuideDb, player: Character) {
  const eligible = {
    type: 'ARMOR', allocationMode: 'PLAYER', statBudget: { gt: 0 }, isEquippable: true,
    levelReq: { lte: player.battleLevel }, strReq: { lte: player.stats?.str ?? 0 },
  } satisfies Prisma.ItemTemplateWhereInput
  const owned = await db.itemInstance.findMany({
    where: { ownerId: player.id, status: { in: ['NORMAL', 'EQUIPPED'] }, template: eligible },
    select: { id: true, isEquipped: true, statAllocation: true, bonuses: true, template: { select: armorSelect } },
    orderBy: [{ isEquipped: 'desc' }, { createdAt: 'desc' }, { id: 'desc' }],
  })
  if (owned.some(item => item.isEquipped && spentPoints(item.statAllocation, item.bonuses) > 0)) return null
  const item = owned[0]
  if (item) return {
    lesson: item.isEquipped ? 'armor-allocate' as const : 'armor-equip' as const,
    armor: { ...item.template, itemId: item.id },
  }
  const stock = await db.governmentShopItem.findMany({
    where: { isAvailable: true, template: { ...eligible, isActive: true } },
    select: { overridePrice: true, template: { select: { ...armorSelect, priceBase: true } } },
    orderBy: [{ sortOrder: 'asc' }, { id: 'asc' }],
  })
  // Сначала куртка (корпус), потом что найдётся по карману.
  const price = (entry: (typeof stock)[number]) => entry.overridePrice ?? entry.template.priceBase
  const choice = stock.find(entry => entry.template.armorSlot === 'CHEST' && price(entry) <= player.money)
    ?? stock.find(entry => price(entry) <= player.money) ?? stock[0]
  if (!choice) return null
  return { lesson: 'armor-buy' as const, armor: { ...choice.template, price: price(choice), canAfford: player.money >= price(choice) } }
}

async function afterFight(db: GuideDb, player: Character) {
  if (player.battleLevel < CRAFT_LEVEL) {
    return { lesson: 'level' as const, level: {
      target: CRAFT_LEVEL, exp: player.battleExp, needExp: BalanceConfig.battleExp.levelThresholds[CRAFT_LEVEL - 1] ?? 0,
    } }
  }
  const owned = await db.characterProfession.findFirst({ where: { characterId: player.id }, select: { id: true } })
  if (!owned) {
    return { lesson: 'profession' as const, profession: {
      code: FIRST_PROFESSION, name: PROFESSION_NAMES[FIRST_PROFESSION], price: CityConfig.professionPrice,
      canAfford: player.money >= CityConfig.professionPrice,
    } }
  }
  // Своя смена (не помощника): забрал награду — урок пройден.
  const shifts = await db.workShift.findMany({
    where: { characterId: player.id, helperId: null, status: { in: ['ACTIVE', 'READY_TO_CLAIM', 'CLAIMED'] } },
    select: { id: true, status: true, endsAt: true }, orderBy: { startedAt: 'desc' }, take: 5,
  })
  if (shifts.some(shift => shift.status === 'CLAIMED')) return { lesson: 'finish' as const }
  const running = shifts.find(shift => shift.status !== 'CLAIMED')
  if (running) return { lesson: 'claim' as const, shift: { id: running.id, endsAt: running.endsAt } }

  // Куда выйти: госработа по изученной профессии, без замка и сырья. Сначала
  // та, где уже есть инструмент, потом первая подходящая.
  const { items } = await WorkService.listObjects(player.id)
  const fits = items.filter(object => object.profession.learned && !object.locked && !object.craft && object.ownerType !== 'PRIVATE')
  const job = fits.find(object => object.toolAvailable) ?? fits[0]
  if (!job) return { lesson: 'work' as const }
  const view = {
    id: job.id, name: job.name, profession: { code: job.profession.code, name: job.profession.name },
    toolName: job.requiredToolName ?? null, minutes: job.shiftDurationMinutes,
  }
  return { lesson: job.toolAvailable ? 'work' as const : 'tool' as const, job: view }
}

async function getLesson(db: GuideDb, player: Character) {
  const eligible = {
    type: 'WEAPON', allocationMode: 'PLAYER', statBudget: { gt: 0 }, isEquippable: true,
    levelReq: { lte: player.battleLevel }, strReq: { lte: player.stats?.str ?? 0 }, skillReq: 0,
  } satisfies Prisma.ItemTemplateWhereInput
  const weapons = await db.itemInstance.findMany({
    where: {
      ownerId: player.id, sourceType: 'GOVERNMENT', status: { in: ['NORMAL', 'EQUIPPED'] }, durabilityCurrent: { gt: 0 },
      template: eligible,
    },
    select: { id: true, statAllocation: true, isEquipped: true, template: { select: weaponSelect } },
    orderBy: [{ isEquipped: 'desc' }, { createdAt: 'desc' }, { id: 'desc' }],
  })
  const done = weapons.find(item => {
    if (!item.isEquipped) return false
    const points = normalizeAllocation(item.statAllocation)
    return (points.MIN_DAMAGE ?? 0) + (points.MAX_DAMAGE ?? 0) + (points.DAMAGE ?? 0) > 0
  })
  const item = done ?? weapons[0]
  if (item) return {
    ...(done ? await afterWeapon(db, player) : { lesson: item.isEquipped ? 'allocate' as const : 'equip' as const }),
    weapon: { ...item.template, itemId: item.id },
  }

  const stock = await db.governmentShopItem.findMany({
    where: { isAvailable: true, template: { ...eligible, isActive: true } },
    select: { overridePrice: true, template: { select: { ...weaponSelect, priceBase: true } } },
    orderBy: [{ sortOrder: 'asc' }, { id: 'asc' }],
  })
  const choice = stock.find(entry => (entry.overridePrice ?? entry.template.priceBase) <= player.money) ?? stock[0]
  if (!choice) return { lesson: 'unavailable' as const }
  const price = choice.overridePrice ?? choice.template.priceBase
  return { lesson: 'buy' as const, weapon: { ...choice.template, price, canAfford: player.money >= price } }
}
export async function getTutorial(userId: string) {
  const player = await prisma.character.findUnique({ where: { userId }, select: character })
  if (!player) throw AppError.notFound('Character', userId)
  const flags = status(player.tutorialStep)
  return flags.active ? { ...flags, ...await getLesson(prisma, player) } : flags
}

export async function finishTutorialAction(userId: string, action: Action) {
  return prisma.$transaction(async tx => {
    const player = await tx.character.findUnique({ where: { userId }, select: character })
    if (!player) throw AppError.notFound('Character', userId)
    const flags = status(player.tutorialStep)

    if (action === 'dismiss-letter') {
      if (!flags.letterPending) return flags
      await tx.character.updateMany({ where: { id: player.id, tutorialStep: LETTER_PENDING }, data: { tutorialStep: COMPLETED } })
      return status(COMPLETED)
    }
    if (flags.completed) return flags
    if (!flags.active || (await getLesson(tx, player)).lesson !== 'finish') {
      throw AppError.validation('Сначала купите и наденьте оружие, сохраните очки в урон, проведите первый бой, выучите профессию и отработайте смену')
    }

    const changed = await tx.character.updateMany({
      where: { id: player.id, tutorialStep: player.tutorialStep }, data: { tutorialStep: LETTER_PENDING },
    })
    if (!changed.count) {
      const current = await tx.character.findUniqueOrThrow({ where: { id: player.id }, select: { tutorialStep: true } })
      return status(current.tutorialStep)
    }

    await EconomyService.credit(tx, { characterId: player.id, amount: REWARD.rubles, reasonCode: 'TUTORIAL' })
    await DollarsService.credit(tx, { characterId: player.id, amount: REWARD.dollars, reason: 'TUTORIAL' })
    await tx.gameNotice.create({
      data: { characterId: player.id, text: 'Бывалый оставил тебе письмо «Кодекс выживания приезжего». Его можно перечитать в Библиотеке → «С чего начать».' },
    })
    return status(LETTER_PENDING)
  })
}
