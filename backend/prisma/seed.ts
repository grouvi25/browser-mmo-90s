import { seedCity } from './seed-city'
// Seed database with initial data for Stage 1
// NOTE: DATABASE_URL must be set via environment variable (no dotenv needed in CI/Docker)
import { PrismaClient } from '@prisma/client'
import bcrypt from 'bcrypt'
import Redis from 'ioredis'
import { RESOURCES, PREMIUM_TOOLS, PRODUCTION_OBJECTS, PRODUCTION_RECIPES, OBJECT_PROFESSIONS, OBJECT_DISTRICTS, TERRITORIES, PREMIUM_PRODUCTS, PREMIUM_PRODUCTS_DEFERRED, PRIVATE_SHOP_RESOURCES } from './economy-data'
import { BAR_OFFERS, BAR_RECIPES, BAR_RESOURCES } from './bar-data'
import { seedEconomyTable } from './seed-economy-table'
import { seedJewelry } from './jewelry-table'
import { retireGearRecipes } from './craft-lineup'
import { seedAmbushShield } from './ambush-shield'
import { seedOutskirtsTools } from './outskirts-tools'

const prisma = new PrismaClient()

// Источник правды: PREMIUM.IMPLEMENTED_GRANTS в
// src/modules/premium/premium.service.ts. Дублируется здесь, а не
// импортируется, потому что прод-образ гоняет seed.ts без src/ (см.
// backend.Dockerfile) — импорт оттуда ронял CD на шаге сидинга с
// MODULE_NOT_FOUND, CI это не ловил, потому что запускает seed.ts через
// tsx прямо из чекаута, где src/ есть.
const SEED_IMPLEMENTED_PREMIUM_GRANTS: readonly string[] = ['SUBSCRIPTION_DAYS']
const isGrantImplemented = (code: string): boolean => SEED_IMPLEMENTED_PREMIUM_GRANTS.includes(code)

// Must match BalanceConfig.economy.tools; kept inside prisma because the production image runs seed.ts without src/.
// Ступень 4 — импортная оснастка Этапа 5 (G8). Государство её не продаёт:
// добывается только крафтом и перепродаётся на рынке и в частных лавках.
// Цена — ориентир для продажи, выведена из шага ступеней (500→1250→1800),
// подтверждается заказчиком по вопросу В7; реальная стоимость — компоненты
// верхнего передела в рецепте rcp_import_tool.
const STAGE2_TOOL_TIERS = { 1: { price: 500, uses: 50 }, 2: { price: 1250, uses: 50 }, 3: { price: 1800, uses: 50 }, 4: { price: 2500, uses: 50 } } as const

async function main() {
  console.log('🌱 Seeding database...')

  // --- Government shop item templates ---
  const weaponTemplates = [
    // Урон масштабирован под формулы системы (WSK-мультипликатор, броня, выносливость)
    // Цель: бой 4–8 раундов при WSK=1, win rate 55–70% vs basic_gangster
    {
      code: 'weapon_fists', name: 'Кулаки', type: 'WEAPON' as const,
      weaponType: 'MELEE' as const,
      minDamage: 10, maxDamage: 25, weaponAccuracy: 0.85,
      weight: 0, durabilityMax: 999, qualityBase: 'COMMON' as const,
      priceBase: 0, levelReq: 0, isSellable: false, isActive: true,
      sourceType: 'GOVERNMENT' as const,
    },
    {
      code: 'weapon_knife_basic', name: 'Перочинный нож', type: 'WEAPON' as const,
      weaponType: 'KNIFE' as const,
      minDamage: 20, maxDamage: 45, weaponAccuracy: 0.80, critBonus: 0.03,
      weight: 0.5, durabilityMax: 100, qualityBase: 'COMMON' as const,
      priceBase: 200, levelReq: 0, sourceType: 'GOVERNMENT' as const,
    },
    {
      code: 'weapon_pipe_basic', name: 'Водопроводная труба', type: 'WEAPON' as const,
      weaponType: 'CLUB' as const,
      minDamage: 30, maxDamage: 65, weaponAccuracy: 0.70,
      weight: 2.0, durabilityMax: 100, qualityBase: 'COMMON' as const,
      priceBase: 350, levelReq: 0, strReq: 2, sourceType: 'GOVERNMENT' as const,
    },
    {
      code: 'weapon_pistol_pm', name: 'Пистолет ПМ', type: 'WEAPON' as const,
      weaponType: 'PISTOL' as const,
      minDamage: 40, maxDamage: 80, weaponAccuracy: 0.75,
      optimalRange: 4, maxRange: 5,
      weight: 1.0, durabilityMax: 100, qualityBase: 'COMMON' as const,
      priceBase: 800, levelReq: 2, sourceType: 'GOVERNMENT' as const,
    },
    {
      code: 'weapon_shotgun_basic', name: 'Охотничье ружьё', type: 'WEAPON' as const,
      weaponType: 'SHOTGUN' as const,
      minDamage: 70, maxDamage: 140, weaponAccuracy: 0.60,
      optimalRange: 2, maxRange: 3,
      weight: 3.5, durabilityMax: 100, qualityBase: 'COMMON' as const,
      priceBase: 1500, levelReq: 4, strReq: 3, sourceType: 'GOVERNMENT' as const,
    },
  ]

  const armorTemplates = [
    // Броня масштабирована под новую формулу ARM/(ARM+50)
    {
      code: 'armor_jacket_basic', name: 'Стёганая куртка', type: 'ARMOR' as const,
      armorSlot: 'CHEST' as const,
      armor: 10,
      weight: 1.5, durabilityMax: 100, qualityBase: 'COMMON' as const,
      priceBase: 300, levelReq: 0, sourceType: 'GOVERNMENT' as const,
    },
    {
      code: 'armor_cap_basic', name: 'Кепка', type: 'ARMOR' as const,
      armorSlot: 'HEAD' as const,
      armor: 4,
      weight: 0.2, durabilityMax: 100, qualityBase: 'COMMON' as const,
      priceBase: 100, levelReq: 0, sourceType: 'GOVERNMENT' as const,
    },
    {
      code: 'armor_jeans_basic', name: 'Джинсы', type: 'ARMOR' as const,
      armorSlot: 'LEGS' as const,
      armor: 6,
      weight: 0.8, durabilityMax: 100, qualityBase: 'COMMON' as const,
      priceBase: 200, levelReq: 0, sourceType: 'GOVERNMENT' as const,
    },
    {
      code: 'armor_boots_basic', name: 'Берцы', type: 'ARMOR' as const,
      armorSlot: 'FEET' as const,
      armor: 6, dodgeBonus: 0.02,
      weight: 1.0, durabilityMax: 100, qualityBase: 'COMMON' as const,
      priceBase: 250, levelReq: 0, sourceType: 'GOVERNMENT' as const,
    },
    {
      code: 'armor_vest_basic', name: 'Советский бронежилет', type: 'ARMOR' as const,
      armorSlot: 'CHEST' as const,
      armor: 25, antiCrit: 0.05,
      weight: 5.0, durabilityMax: 100, qualityBase: 'COMMON' as const,
      priceBase: 2000, levelReq: 3, strReq: 3, sourceType: 'GOVERNMENT' as const,
    },
  ]

  // --- Consumable templates ---
  const consumableTemplates = [
    {
      code: 'consumable_bandage', name: 'Бинт', type: 'CONSUMABLE' as const,
      hpBonus: 20, healPercent: 10,  // Лечит 10% здоровья (Дима 4.11)
      weight: 0.1, durabilityMax: 1, qualityBase: 'COMMON' as const,
      priceBase: 50, levelReq: 0, isSellable: true, isActive: true,
      sourceType: 'GOVERNMENT' as const, isEquippable: false,
    },
    {
      code: 'consumable_first_aid_kit', name: 'Аптечка', type: 'CONSUMABLE' as const,
      hpBonus: 50, healPercent: 25,  // Лечит 25% здоровья (Дима 4.11)
      weight: 0.3, durabilityMax: 1, qualityBase: 'COMMON' as const,
      priceBase: 170, levelReq: 0, isSellable: true, isActive: true,
      sourceType: 'GOVERNMENT' as const, isEquippable: false,
    },
    {
      code: 'consumable_energy_drink', name: 'Энергетик', type: 'CONSUMABLE' as const,
      hpBonus: 30,  // Restores 30 HP
      weight: 0.2, durabilityMax: 1, qualityBase: 'COMMON' as const,
      priceBase: 80, levelReq: 0, isSellable: true, isActive: true,
      sourceType: 'GOVERNMENT' as const, isEquippable: false,
    },
  ]

  const toolTemplates = [
    { code: 'tool_work_basic', name: 'Рабочий набор', description: 'Расходная оснастка для базовых производственных площадок.', type: 'TOOL' as const, toolTier: 1, usesMax: STAGE2_TOOL_TIERS[1].uses, weight: 1.0, durabilityMax: 1, priceBase: STAGE2_TOOL_TIERS[1].price, levelReq: 0, isSellable: true, isActive: true, sourceType: 'GOVERNMENT' as const, isEquippable: false },
    { code: 'tool_work_advanced', name: 'Профессиональная оснастка', description: 'Оснастка для оборудования второго тира.', type: 'TOOL' as const, toolTier: 2, usesMax: STAGE2_TOOL_TIERS[2].uses, weight: 1.5, durabilityMax: 1, priceBase: STAGE2_TOOL_TIERS[2].price, levelReq: 0, isSellable: true, isActive: true, sourceType: 'GOVERNMENT' as const, isEquippable: false },
    { code: 'tool_work_precision', name: 'Точная оснастка', description: 'Расходный инструмент для сложного производства.', type: 'TOOL' as const, toolTier: 3, usesMax: STAGE2_TOOL_TIERS[3].uses, weight: 2.0, durabilityMax: 1, priceBase: STAGE2_TOOL_TIERS[3].price, levelReq: 0, isSellable: true, isActive: true, sourceType: 'GOVERNMENT' as const, isEquippable: false },
    // Импортная оснастка (Этап 5, G8): 4-я ступень, +15% к скорости цикла
    // сверх третьей — тем же шагом equipmentTierSpeedBonus, что и между
    // прочими ступенями, так что формула цикла её уже учитывает без правок.
    // sourceType PRIVATE: сид госмагазина берёт только GOVERNMENT, поэтому
    // казна её не продаёт — только крафт и перепродажа игроками.
    { code: 'tool_work_import', name: 'Импортная оснастка', description: 'Редкий инструмент четвёртой ступени. Государство им не торгует — только собственная сборка из деталей верхнего передела.', type: 'TOOL' as const, toolTier: 4, usesMax: STAGE2_TOOL_TIERS[4].uses, weight: 2.5, durabilityMax: 1, priceBase: STAGE2_TOOL_TIERS[4].price, levelReq: 0, isSellable: true, isActive: true, sourceType: 'PRIVATE' as const, isEquippable: false },
  ]

  // Какие шаблоны уже были в базе до этого прогона: витрину ниже заводим только
  // для новых. Иначе каждая выкатка возвращала в госмагазин то, что администрация
  // убрала в админке (14.11: убранный госшмот вернулся после выкатки).
  const allSeedCodes = [...weaponTemplates, ...armorTemplates, ...consumableTemplates, ...toolTemplates].map(t => t.code)
  const preexisting = new Set((await prisma.itemTemplate.findMany({ where: { code: { in: allSeedCodes } }, select: { code: true } })).map(t => t.code))

  // Upsert templates. Прочность всех вещей — 100 (правка заказчика 28.10).
  for (const tpl of [...weaponTemplates, ...armorTemplates, ...consumableTemplates, ...toolTemplates]) {
    const { code, ...data } = tpl
    await prisma.itemTemplate.upsert({
      where: { code },
      update: data,
      create: { code, ...data, ...(code === 'weapon_knife_basic' ? { allocationMode: 'PLAYER', statBudget: 1 } : {}) },
    })
    console.log(`  ✓ Template: ${tpl.name}`)
  }

  // Витрина государства: только его собственный товар. Раньше сюда
  // сгребались все шаблоны подряд — и снаряжение частных лавок (ТТ,
  // обрез, бронежилет), которое государство продавать не должно, и
  // любые шаблоны, оставшиеся в базе от тестов.
  const ownTemplates = await prisma.itemTemplate.findMany({
    where: { sourceType: 'GOVERNMENT', priceBase: { gt: 0 } },
    orderBy: [{ priceBase: 'asc' }, { code: 'asc' }],
  })
  // sortOrder задаём явно: в сервисе список сортируется по нему, а без
  // значения все строки равны нулю и порядок витрины плавает от прогона
  // к прогону.
  // Витрину сид заводит только для шаблонов, которых не было до прогона (свежая
  // база или новая вещь в сиде). Состав и доступность витрины на живой базе — дело
  // админки: сид их не восстанавливает и не включает обратно.
  for (const [index, tpl] of ownTemplates.entries()) {
    if (preexisting.has(tpl.code) || !allSeedCodes.includes(tpl.code)) continue
    await prisma.governmentShopItem.upsert({
      where: { templateId: tpl.id },
      update: {},
      create: { templateId: tpl.id, isAvailable: true, sortOrder: index },
    })
  }
  // Чужой товар из витрины убираем — на случай, если он туда уже попал.
  // Только товар частных лавок (не GOVERNMENT): вещи, заведённые в админке, не трогаем.
  await prisma.governmentShopItem.deleteMany({
    where: { template: { sourceType: { not: 'GOVERNMENT' } } },
  })
  console.log('  ✓ Government shop entries created')

  // --- Bots ---
  // 27.11: «резка 0,35» с урона снята, HP ботов подняты в 100/35 раза (40→114 … 250→714),
  // чтобы бой с ботом длился как раньше. Удары ботов по игрокам режутся по-старому (pve.botDamageToHp).
  const bots = [
    {
      code: 'training_bandit',
      name: 'Тренировочный хулиган',
      battleLevel: 1,
      power: 100,
      hpMax: 115,
      stats: { str: 2, agi: 2, rea: 1, acc: 2, end: 2, luck: 1, agr: 1, armor: 5 },
      equipment: {
        weapon: { minDamage: 10, maxDamage: 22, accuracy: 0.65, maxRange: 1 },
        armor: { HEAD: 2, CHEST: 5, LEGS: 3, RIGHT_ARM: 2, LEFT_ARM: 2 },
      },
      expReward: 8,
      moneyRewardMin: 20,
      moneyRewardMax: 50,
    },
    {
      code: 'basic_gangster',
      name: 'Гопник',
      battleLevel: 2,
      power: 190,
      hpMax: 215,
      stats: { str: 3, agi: 3, rea: 2, acc: 3, end: 3, luck: 1, agr: 2, armor: 10 },
      equipment: {
        weapon: { minDamage: 20, maxDamage: 42, accuracy: 0.70, maxRange: 1 },
        armor: { HEAD: 6, CHEST: 12, LEGS: 8, RIGHT_ARM: 5, LEFT_ARM: 5 },
      },
      expReward: 20,
      moneyRewardMin: 50,
      moneyRewardMax: 120,
    },
    {
      code: 'armed_thug',
      name: 'Вооружённый бандит',
      battleLevel: 4,
      power: 679,
      hpMax: 255,
      // Ослаблен 26.10 (жалоба игрока 22.10: «−48 и −62 с четырёх клеток»).
      // Был пистолет 40–80 на 5 клеток при точности 72% и броне 18: игрок
      // 4-го уровня с трубой побеждал в 6% боёв — пока он подходил, бандит
      // успевал выстрелить три-четыре раза. Теперь бьёт с 3 клеток слабее
      // и бронирован легче: по прогону 4 000 боёв на формулах боя игрок
      // 4-го уровня с трубой побеждает в ~40%, с ПМ — в ~83% (Гопник — 82%
      // и 97%). Дальше правится в админке, «Боты».
      stats: { str: 4, agi: 3, rea: 2, acc: 4, end: 4, luck: 1, agr: 2, armor: 14 },
      equipment: {
        weapon: { minDamage: 25, maxDamage: 50, accuracy: 0.65, maxRange: 3 },
        armor: { HEAD: 8, CHEST: 16, LEGS: 11, RIGHT_ARM: 7, LEFT_ARM: 7 },
      },
      expReward: 50,
      moneyRewardMin: 100,
      moneyRewardMax: 300,
    },
    // Боты для кача выше 4-го уровня (обещано игрокам в чате 23.10). Образы —
    // по ТЗ на арты 24.10. Мощность — типовая цель книги заказчика:
    // Pтип(L) = 2,5 × L + 97,5 × 1,9^(L−1). Здоровье растёт как у игрока того
    // же уровня; урон к здоровью — в той же доле, что у Вооружённого бандита
    // (около 0,7), чтобы бой длился, а не решался одним выстрелом. Числа
    // стартовые: поправим по живым боям.
    {
      code: 'bratok',
      name: 'Браток',
      battleLevel: 6,
      power: 2429,
      hpMax: 330,
      stats: { str: 5, agi: 4, rea: 3, acc: 5, end: 6, luck: 2, agr: 3, armor: 24 },
      equipment: {
        weapon: { minDamage: 60, maxDamage: 110, accuracy: 0.66, maxRange: 3 },
        armor: { HEAD: 12, CHEST: 26, LEGS: 18, RIGHT_ARM: 11, LEFT_ARM: 11 },
      },
      expReward: 80,
      moneyRewardMin: 200,
      moneyRewardMax: 500,
    },
    {
      code: 'boevik',
      name: 'Боевик',
      battleLevel: 8,
      power: 8735,
      hpMax: 400,
      stats: { str: 6, agi: 5, rea: 4, acc: 6, end: 7, luck: 2, agr: 3, armor: 30 },
      equipment: {
        weapon: { minDamage: 75, maxDamage: 135, accuracy: 0.70, maxRange: 6 },
        armor: { HEAD: 16, CHEST: 32, LEGS: 22, RIGHT_ARM: 14, LEFT_ARM: 14 },
      },
      expReward: 120,
      moneyRewardMin: 350,
      moneyRewardMax: 800,
    },
    {
      code: 'avtoritet',
      name: 'Авторитет',
      battleLevel: 10,
      power: 31487,
      hpMax: 485,
      stats: { str: 7, agi: 6, rea: 5, acc: 7, end: 8, luck: 3, agr: 4, armor: 38 },
      equipment: {
        weapon: { minDamage: 90, maxDamage: 160, accuracy: 0.78, maxRange: 5 },
        armor: { HEAD: 20, CHEST: 40, LEGS: 28, RIGHT_ARM: 17, LEFT_ARM: 17 },
      },
      expReward: 180,
      moneyRewardMin: 600,
      moneyRewardMax: 1300,
    },
    {
      code: 'smotryashchiy',
      name: 'Смотрящий',
      battleLevel: 15,
      power: 779069,
      hpMax: 715,
      stats: { str: 10, agi: 8, rea: 7, acc: 10, end: 11, luck: 4, agr: 5, armor: 55 },
      equipment: {
        weapon: { minDamage: 120, maxDamage: 210, accuracy: 0.78, maxRange: 5 },
        armor: { HEAD: 28, CHEST: 55, LEGS: 38, RIGHT_ARM: 24, LEFT_ARM: 24 },
      },
      expReward: 300,
      moneyRewardMin: 1500,
      moneyRewardMax: 3000,
    },
  ]

  for (const bot of bots) {
    await prisma.bot.upsert({
      where: { code: bot.code },
      update: bot,
      create: bot,
    })
    console.log(`  ✓ Bot: ${bot.name}`)
  }

  // --- Stage 2 resource templates ---
  const resources = RESOURCES
  for (const [code, name, category, tier, basePrice, weight, isRepairMaterial, isUpgradeMaterial] of resources) {
    await prisma.resourceTemplate.upsert({
      where: { code },
      update: { name, category, tier, basePrice, weight, isRepairMaterial, isUpgradeMaterial, isActive: true },
      create: { code, name, category, tier, basePrice, weight, isRepairMaterial, isUpgradeMaterial },
    })
  }
  console.log(`  Resource templates: ${resources.length}`)

  const privateTemplates = [
    {code:'weapon_tt_private',isActive:false,name:'Пистолет ТТ',type:'WEAPON' as const,weaponType:'PISTOL' as const,minDamage:45,maxDamage:90,weaponAccuracy:.78,optimalRange:4,maxRange:5,weight:1.1,durabilityMax:100,priceBase:2400,levelReq:3,itemTier:2,sourceType:'PRIVATE' as const,privateShopAllowed:true,upgradeAllowed:true,allocationMode:'PLAYER' as const,statBudget:5,repairResourceCode:'comp_weapon_part'},
    {code:'weapon_sawnoff_private',isActive:false,name:'Обрез',type:'WEAPON' as const,weaponType:'SHOTGUN' as const,minDamage:80,maxDamage:150,weaponAccuracy:.63,optimalRange:2,maxRange:3,weight:3,durabilityMax:100,priceBase:3900,levelReq:4,itemTier:2,sourceType:'PRIVATE' as const,privateShopAllowed:true,upgradeAllowed:true,allocationMode:'PLAYER' as const,statBudget:5,repairResourceCode:'comp_weapon_part'},
    {code:'armor_leather_jacket_private',name:'Кожаная куртка с пластинами',type:'ARMOR' as const,armorSlot:'CHEST' as const,armor:16,weight:2,durabilityMax:100,priceBase:1300,levelReq:0,itemTier:2,sourceType:'PRIVATE' as const,privateShopAllowed:true,upgradeAllowed:true,allocationMode:'PLAYER' as const,statBudget:5,repairResourceCode:'comp_armor_plate'},
    {code:'armor_army_vest_private',isActive:false,name:'Армейский бронежилет',type:'ARMOR' as const,armorSlot:'CHEST' as const,armor:34,antiCrit:.07,weight:6,durabilityMax:100,priceBase:5200,levelReq:4,itemTier:2,sourceType:'PRIVATE' as const,privateShopAllowed:true,upgradeAllowed:true,allocationMode:'PLAYER' as const,statBudget:5,repairResourceCode:'comp_armor_plate'},
    {code:'armor_boots_army_private',isActive:false,name:'Армейские берцы',type:'ARMOR' as const,armorSlot:'FEET' as const,armor:9,dodgeBonus:.03,weight:1.2,durabilityMax:100,priceBase:700,levelReq:0,itemTier:2,sourceType:'PRIVATE' as const,privateShopAllowed:true,upgradeAllowed:true,allocationMode:'PLAYER' as const,statBudget:5,repairResourceCode:'comp_armor_plate'},
  ]
  for(const tpl of privateTemplates){await prisma.itemTemplate.upsert({where:{code:tpl.code},update:tpl,create:tpl})}
  // Вещи из премиальных ресурсов (заказчик 30.10): только крафт и перепродажа,
  // прочность выше обычной — так заказчик описал эти инструменты.
  const premiumCrafted = [
    { code: 'armor_prem_vest', name: 'Кованый бронежилет', description: 'Сделан кузнецом на наковальне: крепче армейского.', type: 'ARMOR' as const, armorSlot: 'CHEST' as const, armor: 42, antiCrit: .05, weight: 6, durabilityMax: 150, priceBase: 1500, levelReq: 5, itemTier: 3, sourceType: 'CRAFTED' as const, privateShopAllowed: true, upgradeAllowed: true, allocationMode: 'PLAYER' as const, statBudget: 10, repairResourceCode: 'comp_armor_plate' },
    { code: 'armor_prem_coat', name: 'Прошитая куртка', description: 'Лёгкая и плотная, шита на машинке мастера.', type: 'ARMOR' as const, armorSlot: 'CHEST' as const, armor: 30, dodgeBonus: .03, weight: 2, durabilityMax: 150, priceBase: 700, levelReq: 5, itemTier: 3, sourceType: 'CRAFTED' as const, privateShopAllowed: true, upgradeAllowed: true, allocationMode: 'PLAYER' as const, statBudget: 10, repairResourceCode: 'comp_armor_plate' },
    { code: 'weapon_prem_tt', name: 'ТТ мастера', description: 'Пистолет ТТ, собранный из точных деталей.', type: 'WEAPON' as const, weaponType: 'PISTOL' as const, minDamage: 55, maxDamage: 105, weaponAccuracy: .84, optimalRange: 4, maxRange: 5, weight: 1.1, durabilityMax: 150, priceBase: 1800, levelReq: 5, itemTier: 3, sourceType: 'CRAFTED' as const, privateShopAllowed: true, upgradeAllowed: true, allocationMode: 'PLAYER' as const, statBudget: 10, repairResourceCode: 'comp_weapon_part' },
    { code: 'consumable_prem_kit', name: 'Полевая аптечка', description: 'Лечит вдвое лучше обычной аптечки.', type: 'CONSUMABLE' as const, hpBonus: 100, healPercent: 50, weight: 0.3, durabilityMax: 1, priceBase: 250, levelReq: 0, isSellable: true, isEquippable: false, sourceType: 'CRAFTED' as const },
  ]
  // Крафт, вторая часть (18.11): вещи, которых в крафте не было. База как у госовских
  // (вся сила в очках), очков 40 — их проставляет seedCraftPoints.
  premiumCrafted.push(
    { code: 'craft_knife_finka', name: 'Финка', description: 'Нож, выкованный в цеху: всё решает заточка.', type: 'WEAPON' as const, weaponType: 'KNIFE' as const, minDamage: 0, maxDamage: 0, weaponAccuracy: 1, optimalRange: 1, maxRange: 1, weight: 0.4, durabilityMax: 100, priceBase: 700, levelReq: 1, itemTier: 2, sourceType: 'CRAFTED' as const, privateShopAllowed: true, upgradeAllowed: true, allocationMode: 'PLAYER' as const, statBudget: 40, repairResourceCode: 'comp_metal_plate' } as never,
    { code: 'craft_ring_signet', name: 'Печатка', description: 'Тяжёлая печатка из кованой стали.', type: 'ACCESSORY' as const, armorSlot: 'RING' as const, weight: 0.1, durabilityMax: 100, priceBase: 700, levelReq: 1, itemTier: 2, sourceType: 'CRAFTED' as const, privateShopAllowed: true, upgradeAllowed: true, allocationMode: 'PLAYER' as const, statBudget: 40, repairResourceCode: 'comp_metal_plate' } as never,
    { code: 'craft_amulet_chain', name: 'Цепь', description: 'Цепь на шею, звенья на крепеже.', type: 'ACCESSORY' as const, armorSlot: 'ACCESSORY' as const, weight: 0.2, durabilityMax: 100, priceBase: 700, levelReq: 1, itemTier: 2, sourceType: 'CRAFTED' as const, privateShopAllowed: true, upgradeAllowed: true, allocationMode: 'PLAYER' as const, statBudget: 40, repairResourceCode: 'comp_metal_plate' } as never,
    { code: 'craft_belt_buckle', name: 'Ремень с бляхой', description: 'Кожаный ремень, бляха из пластины.', type: 'ARMOR' as const, armorSlot: 'BELT' as const, armor: 0, weight: 0.4, durabilityMax: 100, priceBase: 700, levelReq: 1, itemTier: 2, sourceType: 'CRAFTED' as const, privateShopAllowed: true, upgradeAllowed: true, allocationMode: 'PLAYER' as const, statBudget: 40, repairResourceCode: 'res_leather' } as never,
  )
  for (const tpl of premiumCrafted) await prisma.itemTemplate.upsert({ where: { code: tpl.code }, update: tpl, create: tpl })
  // Сами инструменты завёл заказчик; здесь только то, что делает их рабочими.
  for (const tool of PREMIUM_TOOLS) {
    const saved = await prisma.itemTemplate.upsert({
      where: { code: tool.code },
      update: { toolTier: 5, usesMax: 100 },
      create: { ...tool, description: 'Создание уникальных изделий, увеличенная прочность', type: 'TOOL', toolTier: 5, usesMax: 100, levelReq: 5, priceBase: 500, sourceType: 'DONATE', isEquippable: false },
    })
    await prisma.dollarShopItem.upsert({ where: { shop_templateId: { shop: 'BEREZKA', templateId: saved.id } }, update: {}, create: { shop: 'BEREZKA', templateId: saved.id, priceDollars: 100 } })
  }
  await prisma.itemTemplate.updateMany({where:{type:'WEAPON'},data:{craftProfessionCode:'gunsmith'}})
  await prisma.itemTemplate.updateMany({where:{type:'ARMOR'},data:{craftProfessionCode:'cooperative_builder'}})
  await prisma.itemTemplate.updateMany({where:{type:'CONSUMABLE'},data:{craftProfessionCode:'pharmacist'}})
  // Армейские бронежилет и берцы убраны из игры 16.11 (№125, Дима): шаблоны выключены, в лавке их нет.
  const privateItemRows=[['kommersant','armor_leather_jacket_private',900,'INFINITE',null]] as const
  // Пистолет ТТ и Обрез убраны из игры 19.11 (Дима): шаблоны выключены, строки Оружейного гаража погашены.
  {const retired=await prisma.itemTemplate.findMany({where:{code:{in:['weapon_tt_private','weapon_sawnoff_private']}},select:{id:true}});await prisma.privateShopItem.updateMany({where:{itemTemplateId:{in:retired.map(t=>t.id)}},data:{isActive:false}})}
  for(const [shopCode,code,price,stockMode,stockAmount] of privateItemRows){const t=await prisma.itemTemplate.findUniqueOrThrow({where:{code}});await prisma.privateShopItem.upsert({where:{shopCode_itemTemplateId:{shopCode,itemTemplateId:t.id}},update:{price,stockMode,stockAmount,minBattleLevel:t.levelReq,isActive:true},create:{shopCode,itemTemplateId:t.id,price,stockMode,stockAmount,minBattleLevel:t.levelReq}})}
  const privateResourceRows=PRIVATE_SHOP_RESOURCES
  for(const {shopCode,resourceCode:code,price} of privateResourceRows){const r=await prisma.resourceTemplate.findUniqueOrThrow({where:{code}});await prisma.privateShopItem.upsert({where:{shopCode_resourceTemplateId:{shopCode,resourceTemplateId:r.id}},update:{price,isActive:true},create:{shopCode,resourceTemplateId:r.id,price}})}
  console.log(`  Private shop entries: ${privateItemRows.length+privateResourceRows.length}`)

  const productionObjects = PRODUCTION_OBJECTS
  // Цены пересчитаны под В1· (04.09.2026): владелец работает на объекте сам,
  // не нанимает штат — прежняя таблица (STAGE3_BALANCE.md 2.1) считала
  // прибыль от полного штата на всех workerSlots и ни разу не пересчитывалась
  // под собственное решение заказчика об одиночном труде. Каждая цена —
  // ~16 суток окупаемости (коридор 12-20) от честной прибыли одиночки,
  // посчитанной scripts/simulate-full.ts::ownerDay(). obj_parts_factory и
  // obj_pharmacy уже попадали в коридор и не тронуты.
  const purchasePrices: Record<string, number> = {
    // Дима 17.11: лом и древесина 1 за смену по 150 ₽ — владелец получает больше,
    // цена пересчитана под те же ~16 суток окупаемости.
    obj_scrapyard: 40000,
    obj_garage_workshop: 3800,
    obj_small_factory: 2000,
    obj_parts_factory: 55000,
    obj_cooperative_site: 5500,
    obj_kolhoz_zarya: 64000,
    obj_sawmill: 27000,
    obj_textile: 13000,
    obj_herb_point: 16000,
    obj_pharmacy: 28000,
    obj_chem_lab: 6500,
    // Госцех: пока не купят, в нём работают на себя (госкрафт).
    obj_lathe: 15000,
  }
  const objectProfessions = OBJECT_PROFESSIONS
  for(const {code,name,type,requiredProductionLevel,shiftDurationMinutes,baseSalary,baseProductionExp,producesResourceCode,outputAmountMin,outputAmountMax,economicExpReward} of productionObjects){
    const requiredProfessionCode = objectProfessions[code]
    const requiredProfessionLevel = Math.min(requiredProductionLevel, 3)
    const purchasePrice = purchasePrices[code] ?? null
    const isForSale = purchasePrice !== null
    const locationId = OBJECT_DISTRICTS[code] ?? null
    await prisma.productionObject.upsert({where:{code},update:{name,type,requiredProductionLevel,requiredProfessionCode,requiredProfessionLevel,shiftDurationMinutes,baseSalary,baseProductionExp,producesResourceCode,outputAmountMin,outputAmountMax,economicExpReward,purchasePrice,isForSale,locationId,isActive:true,status:'ACTIVE'},create:{code,name,type,requiredProductionLevel,requiredProfessionCode,requiredProfessionLevel,shiftDurationMinutes,baseSalary,baseProductionExp,producesResourceCode,outputAmountMin,outputAmountMax,economicExpReward,purchasePrice,isForSale,locationId}})
  }
  for (const recipeData of PRODUCTION_RECIPES) {
    const { inputs, ...recipe } = recipeData
    const saved = await prisma.productionRecipe.upsert({
      where: { code: recipe.code },
      update: recipe,
      create: recipe,
    })
    await prisma.productionRecipeInput.deleteMany({ where: { recipeId: saved.id } })
    if (inputs.length > 0) {
      await prisma.productionRecipeInput.createMany({
        data: inputs.map(input => ({ recipeId: saved.id, ...input })),
      })
    }
    // Профиль ставим только объекту без профиля. Раньше каждый выкат
    // переписывал его на последний рецепт объекта в этом списке — и у
    // владельцев частных заводов сбрасывался выбранный ими рецепт.
    // Рецепт под премиальный инструмент профилем по умолчанию не ставится.
    if (!saved.requiredToolCode) await prisma.productionObject.updateMany({
      where: { code: recipe.productionObjectCode, activeRecipeId: null },
      data: { activeRecipeId: saved.id },
    })
    await prisma.productionObject.update({
      where: { code: recipe.productionObjectCode },
      data: { storageCapacity: 1000 },
    })
  }
  const equipmentByObject: Record<string, { code: string; name: string; tier: number; requiredToolTier: number }> = {
    obj_warehouse_station: { code: 'equipment_warehouse_terminal', name: 'Складской терминал', tier: 1, requiredToolTier: 1 },
    obj_scrapyard: { code: 'equipment_scrap_sorter', name: 'Сортировочная линия', tier: 1, requiredToolTier: 1 },
    obj_market_loader: { code: 'equipment_market_loader', name: 'Погрузочный комплект', tier: 1, requiredToolTier: 1 },
    obj_garage_workshop: { code: 'equipment_garage_press', name: 'Гаражный пресс', tier: 2, requiredToolTier: 2 },
    obj_small_factory: { code: 'equipment_small_factory_line', name: 'Производственная линия', tier: 2, requiredToolTier: 2 },
    obj_parts_factory: { code: 'equipment_parts_precision', name: 'Точный станок', tier: 3, requiredToolTier: 3 },
    obj_kolhoz_zarya: { code: 'equipment_kolhoz_tractor', name: 'Колхозный трактор', tier: 2, requiredToolTier: 1 },
    obj_cooperative_site: { code: 'equipment_site_press', name: 'Листогиб', tier: 3, requiredToolTier: 3 },
    obj_sawmill: { code: 'equipment_sawmill_saw', name: 'Ленточная пила', tier: 1, requiredToolTier: 1 },
    obj_textile: { code: 'equipment_textile_machine', name: 'Швейная машина', tier: 2, requiredToolTier: 2 },
    obj_herb_point: { code: 'equipment_herb_dryer', name: 'Сушилка трав', tier: 1, requiredToolTier: 1 },
    obj_pharmacy: { code: 'equipment_pharmacy_still', name: 'Перегонный куб', tier: 2, requiredToolTier: 2 },
    obj_chem_lab: { code: 'equipment_chem_lab_bench', name: 'Лабораторный стол', tier: 3, requiredToolTier: 3 },
  }
  for (const [objectCode, equipment] of Object.entries(equipmentByObject)) {
    const object = await prisma.productionObject.findUniqueOrThrow({ where: { code: objectCode } })
    await prisma.productionEquipment.upsert({
      where: { productionObjectId: object.id },
      update: { ...equipment, producesResourceCode: object.producesResourceCode, ownerType: 'SYSTEM', ownerCharacterId: null, isActive: true },
      create: { productionObjectId: object.id, ...equipment, producesResourceCode: object.producesResourceCode, ownerType: 'SYSTEM' },
    })
  }
  console.log(`  Production objects: ${productionObjects.length}; equipment: ${Object.keys(equipmentByObject).length}`)
  await seedEconomyTable(prisma)
  // Ювелир и драгметаллы (30.11): своя таблица поверх книги.
  await seedJewelry(prisma)
  // Охранная грамота (Дима 30.11): 3 часа без нападений, госмагазин 300 ₽.
  await seedAmbushShield(prisma)
  await seedOutskirtsTools(prisma)

  // ── Территории Этапа 4 ───────────────────────────────────────
  // Сеются ПОСЛЕ объектов: связь идёт от объекта к району через
  // locationId, и проверка «в районе есть объекты» должна работать
  // сразу после первого прогона.
  //
  // update трогает только имя и бонус. Владелец, статус, долг, защита
  // и время захвата — игровое состояние: повторный сид на боевой базе
  // не имеет права его сбросить.
  for (const { code, name, bonusCode, bonusValue } of TERRITORIES) {
    await prisma.territory.upsert({
      where: { code },
      update: { name, bonusCode, bonusValue },
      create: { code, name, bonusCode, bonusValue },
    })
  }
  console.log(`  Territories: ${TERRITORIES.length}`)

  // Право WAR существующим ролям: добавляется, ничего не отбирая.
  // Клан, где главарь уже перенастроил роли под себя, не должен получить
  // сюрприз при выкате, поэтому правим только те роли, где права нет.
  const warRoles = await prisma.clanRole.findMany({ where: { code: { in: ['boss', 'brigadier'] } } })
  let warGranted = 0
  for (const role of warRoles) {
    const current = Array.isArray(role.permissions)
      ? role.permissions.filter((v): v is string => typeof v === 'string')
      : []
    if (current.includes('WAR')) continue
    await prisma.clanRole.update({ where: { id: role.id }, data: { permissions: [...current, 'WAR'] } })
    warGranted += 1
  }
  if (warGranted > 0) console.log(`  Clan roles granted WAR: ${warGranted}`)

  // Премиум-витрина. update не трогает историю покупок: цена в каталоге
  // меняется, а PremiumPurchase хранит её копией на момент сделки.
  for (const p of PREMIUM_PRODUCTS) {
    // Витрина первой версии — только то, что действительно работает.
    const active = isGrantImplemented(p.grantCode)
    await prisma.premiumProduct.upsert({
      where: { code: p.code },
      update: { name: p.name, description: p.description, kind: p.kind, priceRub: p.priceRub, priceDollars: p.priceDollars, grantCode: p.grantCode, grantValue: p.grantValue, sortOrder: p.sortOrder, isActive: active },
      create: { code: p.code, name: p.name, description: p.description, kind: p.kind, priceRub: p.priceRub, priceDollars: p.priceDollars, grantCode: p.grantCode, grantValue: p.grantValue, sortOrder: p.sortOrder, isActive: active },
    })
  }
  // Отложенные за первую версию (решение по В8): не заводим, но если строка
  // уже есть в базе — гасим. Удалять нельзя: на товар ссылаются покупки.
  const deferred = await prisma.premiumProduct.updateMany({
    where: { code: { in: PREMIUM_PRODUCTS_DEFERRED.map(p => p.code) }, isActive: true },
    data: { isActive: false },
  })
  console.log(`  Premium products: ${PREMIUM_PRODUCTS.length} active, ${deferred.count} deactivated`)


  for (const [code, name, basePrice, weight] of BAR_RESOURCES) {
    await prisma.resourceTemplate.upsert({
      where: { code }, update: { name, basePrice, weight, isActive: true },
      create: { code, name, category: 'PRIMARY', tier: 1, basePrice, weight },
    })
  }
  const bar = await prisma.productionObject.upsert({
    where: { code: 'obj_bar_station' },
    update: { name: 'Пивная «У вокзала»', type: 'BAR', requiredProfessionCode: 'procurer', requiredProfessionLevel: 0, shiftDurationMinutes: 60, baseSalary: 180, baseProductionExp: 18, purchasePrice: 100000, isForSale: true, storageCapacity: 1000, locationId: OBJECT_DISTRICTS.obj_bar_station, isActive: true },
    // 100000 ₽ (04.09.2026, было 40000): под В1· честная прибыль владельца,
    // варящего сам, даёт ~18.5 суток окупаемости — коридор 18-25, выше
    // производственных объектов намеренно (доход зависит от чужого спроса).
    create: { code: 'obj_bar_station', name: 'Пивная «У вокзала»', type: 'BAR', requiredProfessionCode: 'procurer', requiredProfessionLevel: 0, shiftDurationMinutes: 60, baseSalary: 180, baseProductionExp: 18, purchasePrice: 100000, isForSale: true, storageCapacity: 1000, locationId: OBJECT_DISTRICTS.obj_bar_station },
  })
  let firstBarRecipeId: string | null = null
  for (const row of BAR_RECIPES) {
    const recipe = await prisma.productionRecipe.upsert({
      where: { code: row.code },
      update: { name: row.name, outputResourceCode: row.output, outputAmount: row.amount, cycleMinutes: row.minutes, laborRequired: row.labor },
      create: { code: row.code, name: row.name, productionObjectCode: bar.code, outputResourceCode: row.output, outputAmount: row.amount, cycleMinutes: row.minutes, laborRequired: row.labor, requiredProfessionCode: 'procurer', requiredProfessionLevel: 0, requiredToolTier: 1 },
    })
    firstBarRecipeId ??= recipe.id
    await prisma.productionRecipeInput.deleteMany({ where: { recipeId: recipe.id } })
    await prisma.productionRecipeInput.createMany({ data: row.inputs.map(input => ({ recipeId: recipe.id, ...input, minQuality: 'POOR' })) })
  }
  await prisma.productionObject.update({ where: { id: bar.id }, data: { activeRecipeId: firstBarRecipeId } })
  await prisma.productionEquipment.upsert({
    where: { productionObjectId: bar.id },
    update: { code: 'equipment_bar_kitchen', name: 'Барная плита', tier: 2, requiredToolTier: 1, ownerType: 'SYSTEM', isActive: true },
    create: { productionObjectId: bar.id, code: 'equipment_bar_kitchen', name: 'Барная плита', tier: 2, requiredToolTier: 1, ownerType: 'SYSTEM' },
  })
  for (const offer of BAR_OFFERS) {
    await prisma.barOffer.upsert({
      where: { code: offer.code }, update: { ...offer, price: offer.baseCost, isActive: true },
      create: { productionObjectId: bar.id, ...offer, price: offer.baseCost },
    })
  }

  // --- Admin user ---
  const adminPw = await bcrypt.hash('admin_change_me_now', 10)
  await prisma.adminUser.upsert({
    where: { username: 'admin' },
    update: {},
    create: { username: 'admin', passwordHash: adminPw, role: 'SUPER_ADMIN' },
  })
  console.log('  ✓ Admin user created (username: admin, change password!)')

  await seedCity(prisma)
  await seedCraftPoints()
  await retireGearRecipes(prisma)
  await dropShopCache()
  console.log('\n✅ Seed complete!')
}

// Крафт (Дима 17.11): вещь из крафта даёт 40 очков на раскладку (в 2 раза больше госовской),
// очки игрок раскладывает сам, вещь улучшается в Кузнице на +20 очков. Касается только вещей,
// которые делаются по рецепту и не продаются в магазинах. Идёт последним: рецепты и шаблоны
// к этому моменту уже на месте. Уже сделанным вещам без раскладки освобождаются новые очки.
// Шаблоны, которые продаются ещё и в лавках NPC (ТТ, куртка с пластинами), не трогаются:
// купленная в лавке вещь остаётся с прежними очками, а скрафченной добавка ложится на сам экземпляр.
// Must match BalanceConfig.economy.crafting.itemPoints (seed runs without src/ in the image).
const CRAFT_ITEM_POINTS = 40
async function seedCraftPoints() {
  const changed = await prisma.$executeRaw`
    UPDATE item_templates t SET stat_budget = ${CRAFT_ITEM_POINTS}, allocation_mode = 'PLAYER', upgrade_allowed = true
    WHERE t.type IN ('WEAPON', 'ARMOR', 'ACCESSORY', 'SHIELD')
      AND t.code IN (SELECT output_item_template_code FROM production_recipes WHERE output_item_template_code IS NOT NULL)
      AND NOT EXISTS (SELECT 1 FROM shop_items_government g WHERE g.template_id = t.id)
      AND NOT EXISTS (SELECT 1 FROM shop_items_dollar d WHERE d.template_id = t.id)
      AND NOT EXISTS (SELECT 1 FROM private_shop_items p WHERE p.item_template_id = t.id)
      AND t.code NOT LIKE 'tb_jwl_%'`
  await prisma.$executeRaw`
    UPDATE item_instances i SET free_points = t.stat_budget + i.extra_points
    FROM item_templates t
    WHERE i.template_id = t.id AND t.allocation_mode = 'PLAYER' AND t.stat_budget = ${CRAFT_ITEM_POINTS}
      AND i.stat_allocation IS NULL AND i.bonuses IS NULL AND i.source_type = 'CRAFTED'`
  console.log(`  ✓ Craft gear: ${changed} templates at ${CRAFT_ITEM_POINTS} points`)
}

// Сид меняет витрину госмагазина, а список держится в Redis 5 минут: без сброса
// дымовой тест выкатки читал бы старые записи (09.12 откат из-за инструментов без уровня).
async function dropShopCache() {
  if (!process.env.REDIS_URL) return
  const redis = new Redis(process.env.REDIS_URL, { lazyConnect: true, maxRetriesPerRequest: 1, connectTimeout: 3000 })
  try {
    await redis.connect()
    await redis.del('cache:shop:government:items')
    console.log('  ✓ Government shop cache dropped')
  } catch (error) {
    console.log('  ! Government shop cache not dropped:', (error as Error).message)
  } finally {
    redis.disconnect()
  }
}

main()
  .catch((e) => { console.error(e); process.exit(1) })
  .finally(() => prisma.$disconnect())
