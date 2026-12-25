import { expect, test, type Page } from '@playwright/test'

const me = {
  id: 'me', userId: 'u', nickname: 'Проверка', archetype: 'WORKER', status: 'ACTIVE', money: 5000,
  battleLevel: 30, productionLevel: 30, economicLevel: 30, hpMax: 100, hpCurrent: 100,
  stats: { str: 3, end: 3, luck: 3, agi: 3, acc: 3, agr: 3, rea: 3, aluck: 3 },
}

/** Считает запросы трека: до нажатия их быть не должно. */
async function setup(page: Page, signedIn: boolean) {
  const track = { requests: 0, broken: false }
  if (signedIn) {
    await page.addInitScript(() => {
      localStorage.setItem('mmo_token', 'fixture-token')
      localStorage.setItem('mmo_user', JSON.stringify({ userId: 'u', login: 'qa' }))
      sessionStorage.setItem('mmo_resumed', '1')
      sessionStorage.setItem('mmo_tour_paused', '1')
    })
  }
  await page.route(url => url.pathname.startsWith('/api/'), route => {
    const { pathname } = new URL(route.request().url())
    if (!signedIn) return route.fulfill({ json: { items: [] } })
    if (pathname === '/api/characters/me') return route.fulfill({ json: me })
    if (pathname === '/api/inventory') return route.fulfill({ json: [] })
    return route.fulfill({ json: pathname.startsWith('/api/chat') ? { items: [] } : {} })
  })
  await page.route(/gimn.*\.mp3/, route => {
    track.requests += 1
    return track.broken ? route.abort() : route.continue()
  })
  return track
}

test('гимн в городе: включается кнопкой, играет при переходах, выключается где угодно', async ({ page }) => {
  const track = await setup(page, true)
  await page.goto('/')
  const button = page.locator('[data-stage-nav="anthem"]')
  await expect(button).toHaveText('Гимн')
  expect(track.requests).toBe(0)
  // Полоса помещается целиком, без прокрутки.
  const strip = page.locator('.city-locations')
  expect(await strip.evaluate(el => el.scrollHeight - el.clientHeight)).toBeLessThanOrEqual(0)
  const before = await button.boundingBox()
  await button.click()
  await expect(button).toHaveText('Выключить гимн')
  await expect(button).toHaveAttribute('aria-pressed', 'true')
  const after = await button.boundingBox()
  expect(after).toEqual(before)
  await page.screenshot({ path: test.info().outputPath('city.png') })

  await page.locator('[data-stage-nav="support"]').click()
  await expect(page).toHaveURL(/support/)
  await expect(button).toHaveText('Выключить гимн')
  await button.click()
  await expect(button).toHaveCount(0)
})

test('гимн в городе: сбой загрузки виден и повторяется', async ({ page }) => {
  const track = await setup(page, true)
  track.broken = true
  await page.goto('/')
  const button = page.locator('[data-stage-nav="anthem"]')
  await button.click()
  await expect(button).toHaveText('Гимн: повторить')
  track.broken = false
  await button.click()
  await expect(button).toHaveText('Выключить гимн')
})

test('гимн на главной для гостя', async ({ page }) => {
  const track = await setup(page, false)
  await page.goto('/')
  const block = page.locator('.landing__anthem')
  const button = block.getByRole('button')
  await expect(button).toHaveText('Включить')
  expect(track.requests).toBe(0)
  await button.click()
  await expect(button).toHaveText('Выключить')
  await block.scrollIntoViewIfNeeded()
  await page.screenshot({ path: test.info().outputPath('landing.png') })
  await button.click()
  await expect(button).toHaveText('Включить')
})
