import { expect, test, type Page } from '@playwright/test'

const me = {
  id: 'me', userId: 'u', nickname: 'Проверка', archetype: 'WORKER', status: 'ACTIVE', clanId: 'c', money: 5000,
  battleLevel: 30, productionLevel: 30, economicLevel: 30, hpMax: 100, hpCurrent: 100,
  stats: { str: 3, end: 3, luck: 3, agi: 3, acc: 3, agr: 3, rea: 3, aluck: 3 },
}

/** `broken` — путь, который отвечает 500, пока не вызвали heal(). */
async function mockApi(page: Page, broken: string | null, replies: Record<string, unknown> = {}) {
  let down = true
  await page.addInitScript(() => {
    localStorage.setItem('mmo_token', 'fixture-token')
    localStorage.setItem('mmo_user', JSON.stringify({ userId: 'u', login: 'qa' }))
    sessionStorage.setItem('mmo_resumed', '1')
    sessionStorage.setItem('mmo_tour_paused', '1')
  })
  await page.route(url => url.pathname.startsWith('/api/'), route => {
    const { pathname, searchParams } = new URL(route.request().url())
    if (pathname === broken && down) return route.fulfill({ status: 500, json: { message: 'сбой' } })
    if (pathname === '/api/clans/storage/log') {
      return route.fulfill({ json: { items: [{ id: 'x', at: '2026-12-25T10:00:00Z', nickname: 'Боец', resource: 'Зелень', amount: 2 }], page: Number(searchParams.get('page')), pages: 40, total: 400 } })
    }
    if (pathname in replies) return route.fulfill({ json: replies[pathname] })
    if (pathname === '/api/characters/me') return route.fulfill({ json: me })
    if (pathname === '/api/inventory') return route.fulfill({ json: [] })
    return route.fulfill({ json: pathname.startsWith('/api/chat') ? { items: [] } : {} })
  })
  return () => { down = false }
}

const SCREENS = [
  { path: '/shop', api: '/api/shops/government/items', error: 'Товары не загрузились', empty: 'В этой категории пока пусто', ok: [] },
  { path: '/shops/private', api: '/api/private-shops/kommersant/items', error: 'Прилавок не загрузился', empty: 'Сейчас на прилавке пусто', ok: [] },
  { path: '/repair', api: '/api/repair/items', error: 'Вещи для ремонта не загрузились', empty: 'нет повреждённых вещей', ok: [] },
  { path: '/resources', api: '/api/resources', error: 'Сырьё не загрузилось', empty: 'Пока ничего нет', ok: { items: [], totalWeight: 0 } },
  { path: '/skills', api: '/api/characters/me/skills', error: 'Навыки не загрузились', empty: 'Навыков нет', ok: [] },
]

for (const s of SCREENS) {
  test(`сбой загрузки не выдаётся за «пусто»: ${s.path}`, async ({ page }) => {
    const heal = await mockApi(page, s.api, { [s.api]: s.ok, '/api/private-shops': [{ code: 'kommersant', name: 'Коммерсант' }] })
    await page.goto(s.path)
    const alert = page.getByRole('alert').filter({ hasText: s.error })
    await expect(alert).toBeVisible()
    await expect(page.getByText(s.empty)).toHaveCount(0)
    await page.screenshot({ path: test.info().outputPath('error.png') })
    heal()
    await alert.getByRole('button', { name: 'Повторить' }).click()
    await expect(page.getByText(s.empty)).toBeVisible()
    await expect(alert).toHaveCount(0)
  })
}

for (const s of [
  { path: '/news', api: '/api/announcements', error: 'Лента не загрузилась', wrong: 'Новостей пока нет', after: 'Новостей пока нет' },
  { path: '/updates', api: '/api/announcements', error: 'Лента не загрузилась', wrong: 'Об изменениях ещё не объявляли', after: 'Об изменениях ещё не объявляли' },
]) {
  test(`сбой не выдаётся за пустую ленту: ${s.path}`, async ({ page }) => {
    const heal = await mockApi(page, s.api, { '/api/announcements': { items: [] } })
    await page.goto(s.path)
    const alert = page.getByRole('alert').filter({ hasText: s.error })
    await expect(alert).toBeVisible({ timeout: 15_000 })
    await expect(page.getByText(s.wrong)).toHaveCount(0)
    await page.screenshot({ path: test.info().outputPath('error.png') })
    heal()
    await alert.getByRole('button', { name: 'Повторить' }).click()
    await expect(page.getByText(s.after).first()).toBeVisible()
    await expect(alert).toHaveCount(0)
  })
}

for (const path of ['/', '/stats', '/profile', '/battle/b1']) {
  test(`персонаж не загрузился: видно сообщение, а не пустой экран и поток запросов — ${path}`, async ({ page }) => {
    const heal = await mockApi(page, '/api/characters/me')
    let calls = 0
    page.on('request', r => { if (new URL(r.url()).pathname === '/api/characters/me') calls++ })
    await page.goto(path)
    await page.waitForTimeout(3000)
    expect(calls).toBeLessThanOrEqual(3)
    const alert = page.getByRole('alert').filter({ hasText: 'Игра не загрузилась' })
    await expect(alert).toBeVisible()
    await page.screenshot({ path: test.info().outputPath('error.png') })
    // Повтор при живом сбое сообщение не прячет.
    await alert.getByRole('button', { name: 'Повторить' }).click()
    await expect(alert.getByRole('button', { name: 'Повторить' })).toBeVisible()
    if (path !== '/stats') return
    heal()
    await alert.getByRole('button', { name: 'Повторить' }).click()
    await expect(page.getByText('Сила').first()).toBeVisible()
    await expect(alert).toHaveCount(0)
  })
}

test('«В дом»: сбой виден, повторное нажатие возвращает', async ({ page }) => {
  const heal = await mockApi(page, '/api/housing/return', {
    '/api/housing/exit': { via: 'market', area: ['/market'] }, '/api/housing/return': { to: '/housing/home' },
  })
  // Иначе заглушка ответит «жилья нет», и страница дома сразу уведёт на /housing.
  await page.route('**/api/housing', r => r.fulfill({ status: 500, json: {} }))
  await page.goto('/market')
  const home = page.getByRole('button', { name: 'В дом' })
  await home.click()
  await expect(page.getByRole('alert').filter({ hasText: 'Не получилось вернуться в дом' })).toBeVisible()
  await page.screenshot({ path: test.info().outputPath('error.png') })
  heal()
  await home.click()
  await expect(page).toHaveURL(/\/housing\/home/)
})

test('«В дом»: отказ сервера показан его словами', async ({ page }) => {
  await mockApi(page, null, { '/api/housing/exit': { via: 'market', area: ['/market'] } })
  await page.route('**/api/housing/return', r => r.fulfill({ status: 409, json: { code: 'CONFLICT', message: 'Сейчас нельзя вернуться домой' } }))
  await page.goto('/market')
  await page.getByRole('button', { name: 'В дом' }).click()
  await expect(page.getByRole('alert').filter({ hasText: 'Сейчас нельзя вернуться домой' })).toBeVisible()
})

test('журнал склада: длинный список страниц сжат, последняя открывается', async ({ page }) => {
  await mockApi(page, null, {
    '/api/resources': { items: [], totalWeight: 0 },
    '/api/clans/c': { id: 'c', name: 'Металл', tag: 'MTL', level: 1, treasury: 0, maintenanceDebt: 0, isFrozen: false, storage: [],
      members: [{ id: 'm', characterId: 'me', character: { id: 'me', nickname: 'Проверка' }, role: { id: 'r', code: 'boss', name: 'Главарь', rank: 100, permissions: [] } }] },
  })
  await page.goto('/clans/storage')
  const pages = page.getByRole('navigation', { name: 'Страницы журнала' })
  await expect(pages.getByRole('button')).toHaveText(['1', '2', '3', '40'])
  await pages.getByRole('button', { name: '40' }).click()
  await expect(pages.getByRole('button', { name: '40' })).toHaveAttribute('aria-current', 'page')
})

for (const works of [true, false]) {
  test(`реферальная ссылка без доступа к буферу: запасной способ ${works ? 'копирует' : 'не сработал — говорим об этом'}`, async ({ page }) => {
    await mockApi(page, null, { '/api/referral/me': { code: 'ABC', sharePercent: 10, minPayout: 10, invited: 0, referrals: [], earned: 0, balance: 0, payouts: [] } })
    await page.addInitScript(ok => {
      Object.defineProperty(navigator, 'clipboard', { value: undefined, configurable: true })
      document.execCommand = () => ok
    }, works)
    await page.goto('/premium/referral')
    await page.getByRole('button', { name: 'Скопировать', exact: true }).click()
    if (works) await expect(page.getByRole('button', { name: 'Скопировано' })).toBeVisible()
    else await expect(page.getByRole('alert')).toContainText('Не скопировалось')
  })
}
