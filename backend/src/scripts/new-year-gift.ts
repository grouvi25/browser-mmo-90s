/**
 * Подарок на Новый год (Дима 30.12). На сервере, в контейнере backend:
 *   node dist/scripts/new-year-gift.js                 что и скольким выдадим, ничего не меняет
 *   node dist/scripts/new-year-gift.js one <ник>       одному игроку
 *   node dist/scripts/new-year-gift.js all             всем
 * Повтор продолжает: у кого подарок уже был, второй раз не придёт.
 */
import { GIFT_DAYS, giftSet, grantNewYearGift } from '../modules/gifts/new-year'
import { PushService } from '../modules/push/push.service'
import { prisma } from '../shared/db/prisma'

async function main() {
  const [mode, nickname] = process.argv.slice(2)
  if (mode && !(mode === 'all' || (mode === 'one' && nickname))) { console.log('Режим: без слов, one <ник> или all'); return 2 }
  const set = await giftSet()
  const players = await prisma.character.findMany({
    where: { user: { status: 'ACTIVE' }, ...(mode === 'one' ? { nickname } : {}) }, select: { id: true, nickname: true, battleLevel: true }, orderBy: { lastActiveAt: 'desc' },
  })
  const level = Math.max(...set.map(template => template.levelReq))
  console.log(`Вещей в комплекте: ${set.length}. Игроков: ${players.length}, из них наденут всё (уровень ${level}): ${players.filter(p => p.battleLevel >= level).length}. Пуши ${PushService.enabled() ? 'включены' : 'ВЫКЛЮЧЕНЫ'}.`)
  if (!mode) return 0
  if (!players.length) { console.log('Игрок не найден'); return 1 }
  const expiresAt = new Date(Date.now() + GIFT_DAYS * 24 * 3600_000)
  let granted = 0, failed = 0
  for (const player of players) {
    try { if (await grantNewYearGift(player.id, set, expiresAt)) granted++ }
    catch (error) { failed++; console.log(`  ${player.nickname}: ${error instanceof Error ? error.message.slice(0, 200) : String(error)}`) }
  }
  console.log(`Выдано: ${granted}. Уже было: ${players.length - granted - failed}. Не вышло: ${failed}. Срок до ${expiresAt.toISOString()}`)
  return failed ? 1 : 0
}

main()
  .then(async code => { await prisma.$disconnect().catch(() => {}); process.exit(code) })
  .catch(async err => { console.log(err instanceof Error ? err.message : String(err)); process.exit(1) })
