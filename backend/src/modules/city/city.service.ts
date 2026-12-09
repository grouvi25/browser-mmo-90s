import { weddingExpBonus } from '../items/wedding'
import { prisma } from '../../shared/db/prisma'
import { homeExpBonus, insideTunnelArea } from '../housing/housing.config'
import { withIdempotency } from '../../shared/db/idempotency'
import { withTransaction } from '../../shared/db/transaction'
import { AppError } from '../../shared/errors/app-error'
import { EconomyService } from '../economy/economy.service'
import { DollarsService } from '../dollars/dollars.service'
import { PROFESSION_CODES, PROFESSION_NAMES, isProfessionCode } from '../professions/professions'
import { DOG_BASE_POINTS, DOG_GEAR_SLOTS, DOG_STATS, breedOf, cleanStats, dogAllocation, dogGear, freeDogPoints, isDogGearSlot, type DogGearSlot, type DogGearSnapshot, type DogStat } from './dogs'
import { dogSummary } from './city.config'
import { CityConfig, artifactBonus, inPrison, validCityPath } from './city.config'
import { inReanimation } from '../battles/injuries.formulas'
import { getRedis } from '../../shared/db/redis'
import { BAG_KEY } from '../outskirts/outskirts-bag'

const DOLLAR_SHOP = { tsum: 'TSUM', berezka: 'BEREZKA' } as const

/** Куда можно из реанимации: сама больница и страницы для чтения. */
export const REANIMATION_PATHS = ['/hospital', '/forum', '/news', '/updates', '/radio']

export const CityService = {
  async character(userId: string) {
    const char = await prisma.character.findUnique({ where: { userId } })
    if (!char) throw AppError.notFound('Персонаж')
    return char
  },
  async location(userId: string) {
    const char = await this.character(userId)
    const reanimation = inReanimation(char)
    const jailed = inPrison(char.jailedUntil)
    // Admin №231: ушёл из пригорода не через ворота и не «Выйти» (бой, Обновления, меню) —
    // место там держится, и в город он возвращается туда же, с мешком, а не в центр.
    const outskirts = !jailed && !reanimation && await getRedis().exists(BAG_KEY.last(char.id)) === 1
    return { path: jailed ? '/prison' : reanimation ? '/hospital' : outskirts ? '/outskirts' : validCityPath(char.lastLocation) ? char.lastLocation : '/',
      jailedUntil: char.jailedUntil, jailReason: char.jailReason,
      // Травмы v8: из реанимации не уйти, пока не выпишут.
      reanimationUntil: reanimation ? char.injuryUntil : null,
      // Стоит в пригороде (место держится). По нему, а не по path, центр шлёт обратно:
      // lastLocation тоже бывает /outskirts, и после «Выйти» игрока кидало назад (Дима 09.12).
      outskirts }
  },
  async move(userId: string, path: string) {
    if (!validCityPath(path)) throw AppError.validation('Неизвестная локация')
    return withTransaction(async tx => {
      const char = await tx.character.findUniqueOrThrow({ where: { userId } })
      if (inPrison(char.jailedUntil) && path !== '/prison') throw AppError.forbidden('До освобождения персонаж находится в тюрьме')
      if (inReanimation(char) && !REANIMATION_PATHS.includes(path)) throw AppError.forbidden('Из реанимации не уйти до выписки')
      await tx.character.update({ where: { id: char.id }, data: { lastLocation: path, location: path } })
      // Вышел из дома туннелем и ушёл с того места другой дорогой — обратного
      // хода в дом больше нет (правка заказчика 22.10).
      const home = await tx.playerHome.findUnique({ where: { characterId: char.id }, select: { id: true, outVia: true } })
      if (home?.outVia && !insideTunnelArea(home.outVia, path)) {
        await tx.playerHome.update({ where: { id: home.id }, data: { outVia: null } })
      }
      return { path }
    })
  },
  async professions(characterId: string) {
    const owned = await prisma.characterProfession.findMany({ where: { characterId } })
    return { level2Usd: CityConfig.professionLevel2Usd, items: PROFESSION_CODES.map(code => ({ code, name: PROFESSION_NAMES[code], price: CityConfig.professionPrice,
      owned: owned.some(p => p.professionCode === code), level: owned.find(p => p.professionCode === code)?.level ?? 0,
      usdSales: owned.find(p => p.professionCode === code)?.usdSales ?? false })) }
  },
  async learn(characterId: string, code: string, key: string) {
    if (!isProfessionCode(code)) throw AppError.validation('Неизвестная профессия')
    return withIdempotency({ characterId, scope: `city.profession.${code}`, key, execute: async tx => {
      if (await tx.characterProfession.findUnique({ where: { characterId_professionCode: { characterId, professionCode: code } } })) {
        throw AppError.conflict('Профессия уже изучена')
      }
      await EconomyService.debit(tx, { characterId, amount: CityConfig.professionPrice, reasonCode: 'SHOP_PURCHASE', refType: 'profession', refId: code })
      const profession = await tx.characterProfession.create({ data: { characterId, professionCode: code } })
      return { profession }
    } })
  },
  /**
   * «2-й уровень» профессии за доллары (Дима 08.11): это ТОЛЬКО продажа ресурсов
   * на рынке за доллары. Уровни профессии растут от опыта сами, покупка их не
   * трогает. Раньше покупка поднимала уровень до 2-го и перескакивала прокачку.
   */
  async buyLevel2(characterId: string, code: string, key: string) {
    if (!isProfessionCode(code)) throw AppError.validation('Неизвестная профессия')
    return withIdempotency({ characterId, scope: `city.profession.level2.${code}`, key, execute: async tx => {
      const owned = await tx.characterProfession.findUnique({ where: { characterId_professionCode: { characterId, professionCode: code } } })
      if (!owned) throw AppError.conflict('Сначала изучите профессию')
      if (owned.usdSales) throw AppError.conflict('Продажа за доллары по этой профессии уже открыта')
      const dollars = await DollarsService.debit(tx, { characterId, amount: CityConfig.professionLevel2Usd, reason: 'PURCHASE', refId: owned.id, note: `2-й уровень: ${PROFESSION_NAMES[code]}` })
      const profession = await tx.characterProfession.update({ where: { id: owned.id }, data: { usdSales: true } })
      return { profession, dollars }
    } })
  },
  /** Витрина ЦУМа или Берёзки — из базы (правка 30.10: вещи выставляют из админки). */
  async catalog(kind: 'tsum' | 'berezka') {
    const rows = await prisma.dollarShopItem.findMany({
      where: { shop: DOLLAR_SHOP[kind], isAvailable: true, template: { isActive: true } },
      orderBy: [{ sortOrder: 'asc' }, { priceDollars: 'asc' }],
      include: { template: true },
    })
    return { currency: 'USD' as const, items: rows.map(row => ({ ...row.template, priceDollars: row.priceDollars })) }
  },
  async buyItem(characterId: string, kind: 'tsum' | 'berezka', templateId: string, key: string) {
    return withIdempotency({ characterId, scope: `city.${kind}.${templateId}`, key, execute: async tx => {
      const listing = await tx.dollarShopItem.findUnique({
        where: { shop_templateId: { shop: DOLLAR_SHOP[kind], templateId } }, include: { template: true },
      })
      const template = listing?.template
      if (!listing?.isAvailable || !template?.isActive) throw AppError.notFound('Предмет')
      const char = await tx.character.findUniqueOrThrow({ where: { id: characterId } })
      if (char.status === 'IN_BATTLE') throw AppError.conflict('Покупка недоступна во время боя')
      const priceDollars = listing.priceDollars
      const dollars = await DollarsService.debit(tx, { characterId, amount: priceDollars, reason: 'PURCHASE', refId: template.id, note: template.name })
      const item = await tx.itemInstance.create({ data: { templateId, ownerId: characterId, sourceType: 'DONATE', quality: template.qualityBase,
        durabilityCurrent: template.durabilityMax, durabilityMax: template.durabilityMax, weight: template.weight,
        freePoints: template.allocationMode === 'PLAYER' ? template.statBudget : 0, usesLeft: template.type === 'TOOL' ? template.usesMax : null } })
      await tx.itemLog.create({ data: { itemId: item.id, characterId, actionCode: 'CREATED_FROM_SHOP', details: { shop: kind, priceDollars } } })
      return { item, dollars, priceDollars, itemName: template.name }
    } })
  },
  async pets(characterId: string) {
    const owned = await prisma.characterPet.findMany({ where: { characterId }, orderBy: { createdAt: 'asc' } })
    return {
      catalog: CityConfig.pets.map(b => ({ ...b, points: b.freeAllocation ? Math.ceil(DOG_BASE_POINTS * 1.5) : DOG_BASE_POINTS })),
      packs: CityConfig.feedPacks, feedingHours: CityConfig.feedingHours,
      // Старые четыре вещи с зашитым бонусом сняты с продажи (Дима 14.11): только новый шмот с очками.
      gear: [
        // Шмот из админки: очки игрок раскладывает сам, именной — за доллары (ЦУМ).
        ...(await prisma.dogGearTemplate.findMany({ where: { isActive: true }, orderBy: [{ named: 'asc' }, { createdAt: 'asc' }] }))
          .filter(row => isDogGearSlot(row.slot))
          .map(row => ({ code: row.code, slot: row.slot as DogGearSlot, name: row.name, price: row.priceDollars > 0 ? row.priceDollars : row.price, currency: row.priceDollars > 0 ? 'USD' as const : 'RUB' as const, bonus: {}, budget: row.statBudget, named: row.named })),
      ],
      gearSlots: DOG_GEAR_SLOTS,
      owned, dog: dogSummary(owned),
    }
  },
  async buyPet(characterId: string, code: string, key: string) {
    const entry = CityConfig.pets.find(p => p.code === code)
    if (!entry) throw AppError.validation('Неизвестный питомец')
    return withIdempotency({ characterId, scope: `city.pet`, key, execute: async tx => {
      // Одна собака на персонажа: в профиле под неё одна ячейка. Строка
      // персонажа блокируется, чтобы две разные породы, купленные разом,
      // не прошли проверку обе.
      await tx.$executeRaw`SELECT id FROM characters WHERE id = ${characterId} FOR UPDATE`
      const dogs = CityConfig.pets.map(p => p.code)
      if (await tx.characterPet.findFirst({ where: { characterId, code: { in: dogs } } })) throw AppError.conflict('Собака у вас уже есть')
      // Донатная собака — за доллары (правка 21.10), остальные — за рубли.
      if (entry.priceDollars) await DollarsService.debit(tx, { characterId, amount: entry.priceDollars, reason: 'PURCHASE', note: entry.name })
      else await EconomyService.debit(tx, { characterId, amount: entry.price, reasonCode: 'SHOP_PURCHASE', refType: 'pet', refId: code })
      return { pet: await tx.characterPet.create({ data: { characterId, code, name: entry.name } }) }
    } })
  },
  /** Снаряжение собаки: купить — значит надеть; прежняя вещь слота заменяется. */
  async buyDogGear(characterId: string, petId: string, gearCode: string, key: string) {
    // Старые вещи с зашитым бонусом сняты с продажи (Дима 14.11): покупается только шмот из админки.
    const template = await prisma.dogGearTemplate.findUnique({ where: { code: gearCode } })
    if (!template || !template.isActive || !isDogGearSlot(template.slot)) throw AppError.validation('Нет такого снаряжения')
    return withIdempotency({ characterId, scope: `city.dog-gear.${petId}`, key, execute: async tx => {
      const pet = await tx.characterPet.findFirst({ where: { id: petId, characterId } })
      if (!pet || !breedOf(pet.code)) throw AppError.notFound('Собака')
      const gear = { ...((pet.gear as Record<string, unknown> | null) ?? {}) }
      const slot = template.slot as DogGearSlot
      const worn = dogGear(pet)[slot]
      if (worn?.code === gearCode) throw AppError.conflict('Это уже надето')
      {
        const t = template!
        if (t.priceDollars > 0) await DollarsService.debit(tx, { characterId, amount: t.priceDollars, reason: 'PURCHASE', refId: pet.id, note: t.name })
        else await EconomyService.debit(tx, { characterId, amount: t.price, reasonCode: 'SHOP_PURCHASE', refType: 'dog-gear', refId: t.code })
        const snapshot: DogGearSnapshot = { code: t.code, name: t.name, budget: t.statBudget, named: t.named, alloc: {} }
        gear[slot] = snapshot
      }
      return { pet: await tx.characterPet.update({ where: { id: pet.id }, data: { gear: gear as object } }) }
    } })
  },

  /**
   * Очки вещи на собаке игрок раскладывает сам (Дима 10.11). Как у обычных
   * вещей: вложенное не снимается, переразбивка — отдельной платной услугой.
   */
  async allocateDogGear(characterId: string, petId: string, slot: DogGearSlot, add: Partial<Record<DogStat, number>>) {
    return withTransaction(async tx => {
      // Строка собаки блокируется: два быстрых клика не вложат одни и те же свободные очки дважды.
      await tx.$executeRaw`SELECT id FROM character_pets WHERE id = ${petId} FOR UPDATE`
      const pet = await tx.characterPet.findFirst({ where: { id: petId, characterId } })
      if (!pet || !breedOf(pet.code)) throw AppError.notFound('Собака')
      const worn = dogGear(pet)[slot]
      if (!worn || worn.budget == null) throw AppError.conflict('На этой вещи нечего распределять')
      // Стат, которого у собаки нет (меткость), не выбрасывается молча: иначе
      // вложилась бы только часть раскладки (обращение №124).
      if (Object.entries(add).some(([stat, n]) => !(DOG_STATS as readonly string[]).includes(stat) && Number(n) > 0)) {
        throw AppError.validation('Меткости у собак нет, вложите очки в другие характеристики')
      }
      const extra = cleanStats(add)
      const total = Object.values(extra).reduce((sum, n) => sum + (n ?? 0), 0)
      if (total < 1) throw AppError.validation('Выберите, куда вложить очки')
      if (total > (worn.free ?? 0)) throw AppError.conflict(`Свободных очков у вещи: ${worn.free ?? 0}`)
      const alloc = { ...worn.bonus }
      for (const stat of DOG_STATS) if (extra[stat]) alloc[stat] = (alloc[stat] ?? 0) + extra[stat]!
      const gear = { ...((pet.gear as Record<string, unknown> | null) ?? {}) }
      gear[slot] = { ...(gear[slot] as object), alloc }
      await tx.characterPet.update({ where: { id: pet.id }, data: { gear: gear as object } })
      return { slot, alloc, free: (worn.free ?? 0) - total }
    })
  },

  /** Очки донатной собаки распределяет игрок: +1 или −1 к характеристике. */
  async allocateDog(characterId: string, petId: string, stat: DogStat, delta: 1 | -1) {
    return withTransaction(async tx => {
      const pet = await tx.characterPet.findFirst({ where: { id: petId, characterId } })
      const breed = pet && breedOf(pet.code)
      if (!pet || !breed) throw AppError.notFound('Собака')
      if (!breed.freeAllocation) throw AppError.conflict('Очки этой породы распределены сами — свободно распределяются только у донатной собаки')
      const allocation = { ...dogAllocation(pet) }
      const next = (allocation[stat] ?? 0) + delta
      if (next < 0) throw AppError.conflict('Здесь нечего снимать')
      if (delta > 0 && freeDogPoints(pet) < 1) throw AppError.conflict('Свободных очков нет — растите собаку в боях')
      allocation[stat] = next
      return { pet: await tx.characterPet.update({ where: { id: pet.id }, data: { allocation } }) }
    })
  },

  /** Корм покупается сроком: собака сыта ещё на столько часов. */
  async buyFeedPack(characterId: string, petId: string, packCode: string, key: string) {
    const pack = CityConfig.feedPacks.find(p => p.code === packCode)
    if (!pack) throw AppError.validation('Неизвестный корм')
    return withIdempotency({ characterId, scope: `city.food.${petId}`, key, execute: async tx => {
      const pet = await tx.characterPet.findFirst({ where: { id: petId, characterId } })
      if (!pet) throw AppError.notFound('Питомец')
      const now = Date.now()
      const from = Math.max(now, pet.fedUntil?.getTime() ?? 0)
      const until = from + pack.hours * 3_600_000
      if (until > now + CityConfig.maxFedDays * 86_400_000) throw AppError.conflict(`Больше чем на ${CityConfig.maxFedDays} дней вперёд не накормить`)
      if (pack.currency === 'USD') {
        await DollarsService.debit(tx, { characterId, amount: pack.price, reason: 'PURCHASE', refId: pet.id, note: pack.name })
      } else {
        await EconomyService.debit(tx, { characterId, amount: pack.price, reasonCode: 'SHOP_PURCHASE', refType: 'pet-food', refId: petId })
      }
      return { pet: await tx.characterPet.update({ where: { id: petId }, data: { fedUntil: new Date(until) } }) }
    } })
  },
  /** Замена кота и пса прошлого выката на собаку (решение заказчика):
      порода на выбор, бесплатно, один раз. Сытость и непотраченные порции
      корма переходят к собаке. Оба старых питомца дают одну собаку —
      правило «одна собака на персонажа». */
  async exchangeLegacyPet(characterId: string, code: string, key: string) {
    const entry = CityConfig.pets.find(p => p.code === code)
    if (!entry) throw AppError.validation('Неизвестная порода')
    return withIdempotency({ characterId, scope: 'city.pet.exchange', key, execute: async tx => {
      await tx.$executeRaw`SELECT id FROM characters WHERE id = ${characterId} FOR UPDATE`
      const legacy = await tx.characterPet.findMany({ where: { characterId, code: { in: [...CityConfig.legacyPetCodes] } } })
      if (legacy.length === 0) throw AppError.conflict('Менять нечего: старого питомца нет')
      if (await tx.characterPet.findFirst({ where: { characterId, code: { in: CityConfig.pets.map(p => p.code) } } })) throw AppError.conflict('Собака у вас уже есть')
      const fedUntil = legacy.reduce<Date | null>((max, p) => (p.fedUntil && (!max || p.fedUntil > max) ? p.fedUntil : max), null)
      const food = legacy.reduce((sum, p) => sum + p.food, 0)
      await tx.characterPet.deleteMany({ where: { id: { in: legacy.map(p => p.id) } } })
      return { pet: await tx.characterPet.create({ data: { characterId, code, name: entry.name, fedUntil, food } }) }
    } })
  },
  async feed(characterId: string, petId: string, key: string) {
    return withIdempotency({ characterId, scope: `city.feed.${petId}`, key, execute: async tx => {
      const pet = await tx.characterPet.findFirst({ where: { id: petId, characterId } })
      if (!pet) throw AppError.notFound('Питомец')
      if (pet.food < 1) throw AppError.conflict('Сначала купите корм')
      const now = new Date()
      if (pet.fedUntil && pet.fedUntil > now) throw AppError.conflict('Питомец уже сыт')
      return { pet: await tx.characterPet.update({ where: { id: petId }, data: {
        food: { decrement: 1 }, fedUntil: new Date(now.getTime() + CityConfig.feedingHours * 3600000),
      } }) }
    } })
  },
  async expBonus(characterId: string) {
    const items = await prisma.itemInstance.findMany({ where: { ownerId: characterId, isEquipped: true,
      status: { in: ['NORMAL', 'EQUIPPED'] }, durabilityCurrent: { gt: 0 }, template: { battleExpBonus: { gt: 0 } } },
      select: { template: { select: { battleExpBonus: true } } } })
    // Дом из Жилого сектора добавляет свою долю (правка заказчика 21.10).
    const home = await prisma.playerHome.findUnique({ where: { characterId }, select: { kind: true, durability: true } })
    // Обручальные кольца (30.11): пара носит кольца с именами друг друга.
    return artifactBonus(items.map(i => i.template.battleExpBonus)) + (home ? homeExpBonus(home.kind, home.durability) : 0) + await weddingExpBonus(characterId)
  },
}
