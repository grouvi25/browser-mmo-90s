import { expect, test, type Page } from '@playwright/test'

const id = (n: number) => `00000000-0000-4000-8000-00000000029${n}`
const character = {
  id: 'me', userId: 'u', nickname: 'Карман', archetype: 'WORKER', status: 'ACTIVE',
  money: 5000, battleLevel: 30, productionLevel: 1, economicLevel: 1, hpMax: 100, hpCurrent: 100,
  stats: { str: 3, end: 3, luck: 3, agi: 3, acc: 3, agr: 3, rea: 3, aluck: 3 },
}
const medkit = (n: number) => ({
  id: id(n), status: 'NORMAL', quality: 'COMMON', isEquipped: false, durabilityCurrent: 1, durabilityMax: 1,
  template: { id: 'medkit', code: 'medkit', name: 'Аптечка', type: 'CONSUMABLE', levelReq: 0, strReq: 0, hpBonus: 20, isEquippable: false },
})

async function mockApi(page: Page, saveDelay = 0, count = 5) {
  let loadout: string[] = []
  await page.addInitScript(() => {
    localStorage.setItem('mmo_token', 'fixture-token')
    localStorage.setItem('mmo_user', JSON.stringify({ userId: 'u', login: 'qa' }))
    sessionStorage.setItem('mmo_resumed', '1')
    sessionStorage.setItem('mmo_tour_paused', '1')
  })
  await page.route(url => url.pathname.startsWith('/api/'), async route => {
    const { pathname } = new URL(route.request().url())
    if (pathname === '/api/characters/me/battle-loadout') {
      if (route.request().method() === 'PUT') {
        await new Promise(resolve => setTimeout(resolve, saveDelay))
        loadout = route.request().postDataJSON().itemInstanceIds
      }
      return route.fulfill({ json: { itemInstanceIds: loadout } })
    }
    if (pathname === '/api/characters/me') return route.fulfill({ json: character })
    if (pathname === '/api/inventory') return route.fulfill({ json: Array.from({ length: count }, (_, n) => medkit(n + 1)) })
    if (pathname === '/api/upgrades/items') {
      return route.fulfill({ json: [{ id: id(1), upgradeLevel: 0, template: { name: 'Кольцо', type: 'ACCESSORY' } }] })
    }
    if (pathname === '/api/upgrades/stones') return route.fulfill({ json: { socketsPerItem: 3, grades: [], cuts: [] } })
    return route.fulfill({ json: pathname.startsWith('/api/chat') ? { items: [] } : {} })
  })
  return () => loadout
}

test('№291: одинаковыми расходниками заполняются все четыре кармана', async ({ page }) => {
  const saved = await mockApi(page)
  await page.goto('/inventory')
  await page.getByRole('navigation', { name: 'Категории вещей' }).getByRole('button', { name: /расход/i }).click()
  const pockets = page.getByRole('region', { name: 'Боевой карман' })
  for (let n = 1; n <= 4; n++) {
    await page.getByRole('button', { name: 'В карман', exact: true }).click()
    await expect(pockets.getByRole('button', { name: /Аптечка/ })).toHaveCount(n)
  }
  expect(new Set(saved()).size).toBe(4)
})

test('№291: быстрые клики по «В карман» не теряются при медленном сохранении', async ({ page }) => {
  const saved = await mockApi(page, 400)
  await page.goto('/inventory')
  await page.getByRole('navigation', { name: 'Категории вещей' }).getByRole('button', { name: /расход/i }).click()
  const put = page.getByRole('button', { name: 'В карман', exact: true })
  const place = await put.boundingBox()
  for (let n = 1; n <= 4; n++) {
    await expect(put).toBeEnabled()
    // Остаток пачки не прыгает: повторный клик в ту же точку снова попадает в «В карман».
    expect(await put.boundingBox()).toEqual(place)
    await put.click()
    // Пока карман сохраняется, кнопки ждут, и лишний клик ничего не меняет.
    await expect(page.getByRole('button', { name: /^(В карман|Из кармана)$/ }).first()).toBeDisabled()
  }
  await expect(page.getByRole('region', { name: 'Боевой карман' }).getByRole('button', { name: /Аптечка/ })).toHaveCount(4)
  expect(new Set(saved()).size).toBe(4)
})

test('№291: под курсором после последней вещи пачки — «Из кармана», а не «Использовать»', async ({ page }) => {
  await mockApi(page, 0, 1)
  await page.goto('/inventory')
  await page.getByRole('navigation', { name: 'Категории вещей' }).getByRole('button', { name: /расход/i }).click()
  const put = page.getByRole('button', { name: 'В карман', exact: true })
  const place = await put.boundingBox()
  await put.click()
  const take = page.getByRole('button', { name: 'Из кармана', exact: true })
  await expect(take).toBeEnabled()
  expect(await take.boundingBox()).toEqual(place)
})

test('№291: полный карман говорит об этом и ничего не сдвигает', async ({ page }) => {
  const saved = await mockApi(page)
  await page.goto('/inventory')
  await page.getByRole('navigation', { name: 'Категории вещей' }).getByRole('button', { name: /расход/i }).click()
  const put = page.getByRole('button', { name: 'В карман', exact: true })
  const pockets = page.getByRole('region', { name: 'Боевой карман' })
  for (let n = 1; n <= 4; n++) {
    await put.click()
    await expect(pockets.getByRole('button', { name: /Аптечка/ })).toHaveCount(n)
  }
  const place = await put.boundingBox()
  const before = saved()
  await put.click()
  const hint = page.getByRole('alert').filter({ hasText: 'Карман полон: максимум 4' })
  await expect(hint).toBeVisible()
  expect(await put.boundingBox()).toEqual(place)
  expect(saved()).toEqual(before)
  await page.screenshot({ path: test.info().outputPath('hint.png') })
  // Клик по подсказке закрывает её и не проваливается в «Использовать».
  let used = false
  page.on('request', request => { if (request.url().includes('use-item')) used = true })
  for (const x of [5, 80, 150]) {
    await hint.click({ position: { x, y: 8 } })
    await expect(hint).toHaveCount(0)
    await put.click()
    await expect(hint).toBeVisible()
  }
  expect(used).toBe(false)
})

test('№293: пункты списка в кузнице тёмные на светлом', async ({ page }) => {
  await mockApi(page)
  await page.goto('/upgrades')
  const option = page.locator('.upg-slot__pick option').first()
  await expect(option).toBeAttached()
  const style = await option.evaluate(el => { const s = getComputedStyle(el); return [s.color, s.backgroundColor] })
  expect(style).toEqual(['rgb(30, 26, 23)', 'rgb(255, 246, 234)'])
})
