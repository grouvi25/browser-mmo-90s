/**
 * Письмо о новой карте (Дима 27.12). На сервере, в контейнере backend:
 *   node dist/scripts/send-map-letter.js                     сколько получателей, ничего не шлёт
 *   node dist/scripts/send-map-letter.js test <почта>        одно письмо себе
 *   node dist/scripts/send-map-letter.js send <сколько>      разослать, не больше стольких за запуск
 * Повторный send продолжает: кому письмо ушло, второй раз не придёт.
 */
import { env } from '../config/env'
import { reloadOverrides } from '../modules/admin-balance/balance-overrides.service'
import { mapLetter } from '../modules/mailing/map-letter'
import { sendCampaign } from '../modules/mailing/mailing.service'
import { prisma } from '../shared/db/prisma'
import { sendMail } from '../shared/mail/mailer'

async function main() {
  const [mode, value] = process.argv.slice(2)
  await reloadOverrides() // цифры в письме те же, что в игре, даже если их сменили в админке
  if (mode === 'test') {
    if (!value?.includes('@')) { console.log('Укажите почту'); return 2 }
    const site = env.APP_URL.replace(/\/+$/, '')
    const result = await sendMail({ to: value, ...mapLetter({ who: 'Проверка', site, unsubscribe: `${site}/api/mail/unsubscribe` }) })
    console.log(result.ok ? 'Пробное письмо ушло' : `Не ушло: ${result.error}`)
    return result.ok ? 0 : 1
  }
  if (mode && mode !== 'send') { console.log('Режим: без слов, test или send'); return 2 }
  const limit = Number(value)
  if (mode === 'send' && !(Number.isInteger(limit) && limit > 0)) { console.log('Укажите, сколько писем отправить'); return 2 }
  const report = await sendCampaign('map-2712', mapLetter, { limit: limit || 0, dry: mode !== 'send' })
  console.log(`Согласились на письма: ${report.recipients}. Ушло раньше: ${report.already}. Ушло сейчас: ${report.sent}. Осталось: ${report.left}.`)
  for (const error of new Set(report.errors)) console.log(`  отказ: ${error}`)
  return report.errors.length ? 1 : 0
}

main()
  .then(async code => { await prisma.$disconnect().catch(() => {}); process.exit(code) })
  .catch(async err => { console.log(err instanceof Error ? err.message : String(err)); process.exit(1) })
