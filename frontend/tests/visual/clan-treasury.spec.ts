import { expect, test, type Page } from '@playwright/test'

const member = (id: string, nickname: string, rank: number, treasuryDebt: number) => ({
  id: `m-${id}`, characterId: id, treasuryDebt, character: { id, nickname, battleLevel: 5 },
  role: { id: `r-${rank}`, code: 'role', name: 'Роль', rank, permissions: ['TREASURY_PUT'] },
})

async function mockClan(page: Page, rank: number) {
  const asked: string[] = []
  await page.addInitScript(() => {
    localStorage.setItem('mmo_token', 'fixture-token')
    localStorage.setItem('mmo_user', JSON.stringify({ userId: 'u', login: 'qa' }))
    sessionStorage.setItem('mmo_resumed', '1')
    sessionStorage.setItem('mmo_tour_paused', '1')
  })
  await page.route(url => url.pathname.startsWith('/api/'), route => {
    const { pathname, search, searchParams } = new URL(route.request().url())
    if (pathname === '/api/characters/me') {
      return route.fulfill({ json: { id: 'me', userId: 'u', nickname: 'Проверка', archetype: 'WORKER', status: 'ACTIVE', clanId: 'c', money: 5000, battleLevel: 9, productionLevel: 1, economicLevel: 1, hpMax: 100, hpCurrent: 100, stats: { str: 3, end: 3, luck: 3, agi: 3, acc: 3, agr: 3, rea: 3, aluck: 3 } } })
    }
    if (pathname === '/api/clans/c') {
      return route.fulfill({ json: { id: 'c', name: 'Металл', tag: 'MTL', level: 1, treasury: 12500, maintenanceDebt: 0, isFrozen: false,
        members: [member('me', 'Проверка', rank, 700), member('a', 'Должник', 10, 3000), member('b', 'Чистый', 10, 0)] } })
    }
    if (pathname === '/api/clans/treasury/log') {
      asked.push(search)
      const row = { id: 'x', at: '2026-12-25T10:00:00Z', nickname: 'Должник', reason: 'Взнос', amount: 1500, balanceAfter: 12500 }
      const items = searchParams.get('deposits') ? [row] : [{ ...row, id: 'y', nickname: '—', reason: 'Содержание бригады', amount: -500, balanceAfter: 11000 }, row]
      return route.fulfill({ json: { items, page: Number(searchParams.get('page')), pages: 40, total: 400 } })
    }
    if (pathname === '/api/inventory') return route.fulfill({ json: [] })
    return route.fulfill({ json: pathname.startsWith('/api/chat') ? { items: [] } : {} })
  })
  return asked
}

test('№295: главарь видит долги бойцов и журнал взносов', async ({ page }) => {
  const asked = await mockClan(page, 100)
  await page.goto('/clans/treasury')
  const debts = page.getByRole('region', { name: 'Долги перед бригадой' })
  // На телефоне шапка таблицы скрыта — считаем строки тела.
  await expect(debts.locator('tbody tr')).toHaveText([/Должник.*3.000 ₽/, /Проверка.*700 ₽/])
  await expect(debts).not.toContainText('Чистый')

  const log = page.getByRole('region', { name: 'Журнал общака' })
  await expect(log.locator('tbody tr')).toHaveText([/Должник.*Взнос.*\+1.500 ₽.*12.500 ₽/])
  await expect(log).not.toContainText('Содержание бригады')
  await log.getByRole('button', { name: '40', exact: true }).click()
  await expect.poll(() => asked.at(-1)).toBe('?page=40&deposits=1')
  await log.getByRole('button', { name: 'Все движения' }).click()
  await expect(log.locator('tbody tr').first()).toHaveText(/Содержание бригады.*−500 ₽/)
  expect(asked.at(-1)).toBe('?page=1')
  await log.scrollIntoViewIfNeeded()
  await page.screenshot({ path: test.info().outputPath('treasury.png') })
})

test('№295: боец видит только свой долг, журнал не запрашивается', async ({ page }) => {
  const asked = await mockClan(page, 10)
  await page.goto('/clans/treasury')
  await expect(page.locator('.clan-ledger')).toContainText(/Ваш долг перед общаком\s*700 ₽/)
  await expect(page.getByRole('region', { name: 'Долги перед бригадой' })).toHaveCount(0)
  await expect(page.getByRole('region', { name: 'Журнал общака' })).toHaveCount(0)
  expect(asked).toEqual([])
})
