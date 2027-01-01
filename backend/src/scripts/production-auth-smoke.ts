import { prisma, disconnectDb } from '../shared/db/prisma'
import { disconnectRedis } from '../shared/db/redis'
import { hashPassword } from '../shared/security/password'
import { BalanceConfig } from '../config/balance.config'

const LOGIN = 'stage2_prod_smoke'
const EMAIL = 'stage2-prod-smoke@internal.invalid'
const NICKNAME = 'Stage2 Smoke'
const BASE_URL = process.env.SMOKE_BASE_URL ?? 'https://game.grouvi.online'
const password = process.env.SMOKE_PASSWORD

if (!password || password.length < 24) {
  throw new Error('SMOKE_PASSWORD must contain at least 24 characters')
}

function assert(condition: unknown, message: string): asserts condition {
  if (!condition) throw new Error(message)
}

async function jsonRequest(path: string, init: RequestInit = {}, expected = 200): Promise<unknown> {
  const response = await fetch(`${BASE_URL}${path}`, {
    ...init,
    headers: { 'Content-Type': 'application/json', ...(init.headers ?? {}) },
  })
  const text = await response.text()
  let body: unknown = null
  try { body = text ? JSON.parse(text) : null } catch { body = text }
  if (response.status !== expected) {
    throw new Error(`${init.method ?? 'GET'} ${path}: expected ${expected}, got ${response.status}: ${text.slice(0, 300)}`)
  }
  return body
}

async function ensureSmokeAccount(): Promise<void> {
  const passwordHash = await hashPassword(password!)
  const user = await prisma.user.upsert({
    where: { login: LOGIN },
    update: { passwordHash, status: 'ACTIVE', emailVerified: true },
    create: { login: LOGIN, email: EMAIL, passwordHash, status: 'ACTIVE', emailVerified: true },
  })

  const existing = await prisma.character.findUnique({ where: { userId: user.id } })
  if (!existing) {
    const character = await prisma.character.create({
      data: {
        userId: user.id,
        nickname: NICKNAME,
        archetype: 'WORKER',
        hpCurrent: 86,
        hpMax: 86,
        money: 1250,
      },
    })
    await prisma.characterStats.create({
      data: { characterId: character.id, str: 4, end: 4 },
    })
  } else {
    // Раздача подписки всем 01.01 досталась и этому персонажу: норма смен выросла, и
    // выкладка откатилась. Тест сверяет базовые числа, поэтому льготы снимаются.
    await prisma.character.update({ where: { id: existing.id }, data: { status: 'ACTIVE', isPremium: false, premiumExpiresAt: null } })
  }
}

async function main(): Promise<void> {
  await ensureSmokeAccount()

  const login = await jsonRequest('/api/auth/login', {
    method: 'POST',
    body: JSON.stringify({ login: LOGIN, password }),
  }) as { token?: string; userId?: string }
  assert(login.token && login.userId, 'Login response is missing token/userId')
  const headers = { Authorization: `Bearer ${login.token}` }

  const auth = await jsonRequest('/api/auth/me', { headers }) as { userId?: string }
  assert(auth.userId === login.userId, 'Authenticated user mismatch')

  const profile = await jsonRequest('/api/characters/me', { headers }) as {
    id?: string
    economy?: { productionLevel?: number; professions?: unknown[]; economicLevel?: number; activeShift?: unknown }
  }
  assert(profile.id, 'Character profile is missing')
  assert(typeof profile.economy?.productionLevel === 'number', 'Profile production aggregate is missing')
  assert(Array.isArray(profile.economy?.professions), 'Profile professions contract is missing')
  assert(typeof profile.economy?.economicLevel === 'number', 'Profile economic level is missing')
  assert('activeShift' in (profile.economy ?? {}), 'Profile activeShift is missing')

  const loadout = await jsonRequest('/api/characters/me/battle-loadout', { headers }) as { itemInstanceIds?: unknown[] }
  assert(Array.isArray(loadout.itemInstanceIds), 'Battle loadout contract is invalid')

  const work = await jsonRequest('/api/work/objects', { headers }) as {
    items?: Array<{ code?: string; craft?: unknown; requiredProfessionCode?: string; requiredProfessionLevel?: number; profession?: { code?: string; level?: number }; equipment?: { requiredToolTier?: number }; toolAvailable?: boolean }>
    professions?: unknown[]
    daily?: { shiftsLimit?: number; minutesLimit?: number }
  }
  assert(Array.isArray(work.items) && work.items.length >= 6, 'Production object seed is incomplete')
  assert(work.items.every(item => typeof item.requiredProfessionCode === 'string' && typeof item.requiredProfessionLevel === 'number' && item.profession?.code === item.requiredProfessionCode), 'Profession object contract is invalid')
  // У объектов книги экономики и у госцехов без оборудования (Токарный цех,
  // №98) инструмент требует сам рецепт: признак такого цеха — список госкрафта.
  const govCraftCodes = new Set((work.items ?? []).filter(item => Array.isArray(item.craft) && !item.equipment).map(item => item.code))
  // Ювелирка (30.11, prisma/jewelry-table.ts) устроена как книга: прииски по лицензии в рецепте.
  const fromBook = (item: { code?: string }) => item.code?.startsWith('obj_tb_') || item.code?.startsWith('obj_jwl_') || govCraftCodes.has(item.code)
  assert(work.items.every(item => (fromBook(item) || typeof item.equipment?.requiredToolTier === 'number') && typeof item.toolAvailable === 'boolean'), 'Production equipment/tool contract is invalid')
  assert(Array.isArray(work.professions), 'Character professions contract is invalid')
  // Сверяем с конфигом, а не с числом: суточный потолок — балансовая
  // величина, и зашитая восьмёрка роняла выкат при её изменении.
  assert(work.daily?.shiftsLimit === BalanceConfig.economy.work.dailyShiftLimit, 'Daily shift limit contract is invalid')
  assert(work.daily?.minutesLimit === BalanceConfig.economy.work.dailyShiftMinutes, 'Daily shift minutes contract is invalid')

  const production = await jsonRequest('/api/production/objects', { headers }) as { items?: Array<{ id?: string; code?: string; requiredProfessionCode?: string; equipment?: { code?: string } }> }
  assert(Array.isArray(production.items) && production.items.length >= 6, 'Production API list contract is invalid')
  assert(production.items.every(item => fromBook(item) || typeof item.equipment?.code === 'string'), 'Production equipment seed is incomplete')
  const productionDetails = await jsonRequest(`/api/production/objects/${production.items[0].id}`, { headers }) as { id?: string; requiredProfessionCode?: string }
  assert(productionDetails.id === production.items[0].id && typeof productionDetails.requiredProfessionCode === 'string', 'Production API detail contract is invalid')

  const currentShift = await jsonRequest('/api/work/shifts/current', { headers }) as { daily?: { shiftsLimit?: number; minutesLimit?: number } }
  assert(currentShift.daily?.shiftsLimit === BalanceConfig.economy.work.dailyShiftLimit
    && currentShift.daily?.minutesLimit === BalanceConfig.economy.work.dailyShiftMinutes, 'Current shift contract is invalid')

  const resources = await jsonRequest('/api/resources', { headers }) as { items?: unknown[]; totalWeight?: number }
  assert(Array.isArray(resources.items) && typeof resources.totalWeight === 'number', 'Resources contract is invalid')

  const governmentItems = await jsonRequest('/api/shops/government/items', { headers }) as Array<{ template?: { code?: string; type?: string; toolTier?: number; usesMax?: number } }>
  assert(governmentItems.filter(item => item.template?.type === 'TOOL').length >= 3, 'Government tool seed is incomplete')
  assert(governmentItems.filter(item => item.template?.type === 'TOOL').every(item => typeof item.template?.toolTier === 'number' && typeof item.template?.usesMax === 'number'), 'Government tool contract is invalid')

  const shops = await jsonRequest('/api/private-shops', { headers }) as Array<{ code?: string }>
  assert(Array.isArray(shops) && shops.some(shop => shop.code === 'kommersant'), 'Kommersant shop is missing')
  assert(shops.some(shop => shop.code === 'armory_garage'), 'Armory garage is missing')

  // С 16.11 (№125) армейские бронежилет и берцы убраны: у Коммерсанта кожанка и два ремкомплекта.
  const privateItems = await jsonRequest('/api/private-shops/kommersant/items', { headers }) as Array<{ code?: string }>
  assert(Array.isArray(privateItems) && privateItems.length >= 3 && privateItems.some(item => item.code === 'armor_leather_jacket_private'), 'Private shop seed is incomplete')

  const market = await jsonRequest('/api/market/listings?page=1&limit=5', { headers }) as {
    items?: unknown[]
    total?: number
    totalPages?: number
  }
  assert(Array.isArray(market.items) && typeof market.total === 'number', 'Market contract is invalid')
  assert(typeof market.totalPages === 'number', 'Market pagination contract is invalid')

  const filteredMarket = await jsonRequest('/api/market/listings?page=1&limit=5&sort=PRICE_ASC&priceMin=1&priceMax=1000000', { headers }) as {
    items?: Array<{ price?: number }>
    page?: number
    limit?: number
  }
  assert(Array.isArray(filteredMarket.items), 'Market filters contract is invalid')
  assert(filteredMarket.page === 1 && filteredMarket.limit === 5, 'Market filtered pagination is invalid')
  const prices = filteredMarket.items.map(item => item.price ?? 0)
  assert(prices.every((price, index) => index === 0 || prices[index - 1] <= price), 'Market price sorting is invalid')

  const upgrades = await jsonRequest('/api/upgrades/items', { headers })
  assert(Array.isArray(upgrades), 'Upgrades items contract is invalid')

  await jsonRequest('/api/auth/logout', { method: 'POST', headers }, 200)
  console.log(JSON.stringify({ ok: true, baseUrl: BASE_URL, checks: 12 }))
}

main()
  .catch(error => {
    console.error(error instanceof Error ? error.message : error)
    process.exitCode = 1
  })
  .finally(async () => {
    await disconnectDb()
    await disconnectRedis()
  })
