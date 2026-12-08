// =============================================================
// Пригород: мешок (Дима 08.12). «Ресы на склад попадают тогда, когда игрок
// вернулся в город возле ворот. Иначе их можно отобрать». «При нападении на
// персонажа в пригороде тот, кто проиграл, отдаёт ресурсы победившему.
// И проигравший возвращается в город».
//
// Мешок живёт в Redis рядом с картой: код сырья → сколько. Здесь только
// Redis и уведомления, без боёв: этот модуль зовёт и конец дуэли в
// battles.service, а outskirts.service сам зовёт бои — так нет круга импортов.
// =============================================================
import { getRedis } from '../../shared/db/redis'
import { prisma } from '../../shared/db/prisma'
import { publish } from '../../shared/realtime/io'
import { privateRoom } from '../chat/chat.formulas'

/** Мешок и место живут сутки: не вернулся за это время — пропало. */
const BAG_TTL_SEC = 86_400
/** Где стоял, когда ушёл в бой или закрыл вкладку, с пустым мешком. */
const LAST_TTL_SEC = 1_800
const DUEL_TTL_SEC = 3 * 3_600

export const BAG_KEY = {
  bag: (id: string) => `outskirts:bag:${id}`,
  last: (id: string) => `outskirts:last:${id}`,
  duel: (battleId: string) => `outskirts:duel:${battleId}`,
}

export type Bag = Record<string, number>

export async function bagOf(characterId: string): Promise<Bag> {
  const raw = await getRedis().hgetall(BAG_KEY.bag(characterId))
  const out: Bag = {}
  for (const [code, value] of Object.entries(raw)) {
    const amount = Number(value)
    if (Number.isInteger(amount) && amount > 0) out[code] = amount
  }
  return out
}

export async function addToBag(characterId: string, bag: Bag) {
  const entries = Object.entries(bag).filter(([, amount]) => amount > 0)
  if (!entries.length) return
  const redis = getRedis()
  const multi = redis.multi()
  for (const [code, amount] of entries) multi.hincrby(BAG_KEY.bag(characterId), code, amount)
  multi.expire(BAG_KEY.bag(characterId), BAG_TTL_SEC)
  // С полным мешком место держим так же долго, как мешок: вернулся — стоишь там же.
  multi.expire(BAG_KEY.last(characterId), BAG_TTL_SEC)
  await multi.exec()
}

/** Забрать мешок целиком одним действием: дважды его не сдать и не отобрать. */
export async function takeBag(characterId: string): Promise<Bag> {
  const key = BAG_KEY.bag(characterId)
  const [[, raw]] = (await getRedis().multi().hgetall(key).del(key).exec()) as [[unknown, Record<string, string>], [unknown, number]]
  const out: Bag = {}
  for (const [code, value] of Object.entries(raw ?? {})) {
    const amount = Number(value)
    if (Number.isInteger(amount) && amount > 0) out[code] = amount
  }
  return out
}

export const bagSize = (bag: Bag) => Object.values(bag).reduce((sum, amount) => sum + amount, 0)

export async function rememberSpot(characterId: string, spot: { x: number; y: number }) {
  const full = bagSize(await bagOf(characterId)) > 0
  await getRedis().set(BAG_KEY.last(characterId), JSON.stringify(spot), 'EX', full ? BAG_TTL_SEC : LAST_TTL_SEC)
}

export async function forgetSpot(characterId: string) {
  await getRedis().del(BAG_KEY.last(characterId))
}

/** Дуэль началась в пригороде: по её концу мешок проигравшего уйдёт победителю. */
export async function markDuel(battleId: string, attackerId: string, targetId: string) {
  await getRedis().set(BAG_KEY.duel(battleId), JSON.stringify({ attackerId, targetId }), 'EX', DUEL_TTL_SEC)
}

/**
 * Конец дуэли. Если она из пригорода и есть победитель — мешок проигравшего
 * переходит победителю, проигравший при следующем входе стоит у ворот.
 * Ничья — у каждого остаётся своё. Ошибки здесь не роняют конец боя.
 */
export async function settleDuel(battleId: string, winnerId: string | null) {
  const redis = getRedis()
  const raw = await redis.get(BAG_KEY.duel(battleId))
  if (!raw) return null
  // Кто первый удалил запись, тот и делит: второй вызов ничего не сделает.
  if (!await redis.del(BAG_KEY.duel(battleId))) return null
  const duel = JSON.parse(raw) as { attackerId: string; targetId: string }
  if (!winnerId || ![duel.attackerId, duel.targetId].includes(winnerId)) return { moved: {} as Bag }
  const loserId = winnerId === duel.attackerId ? duel.targetId : duel.attackerId
  const loot = await takeBag(loserId)
  await addToBag(winnerId, loot)
  await forgetSpot(loserId)
  const total = bagSize(loot)
  const names = total ? await lootText(loot) : ''
  await prisma.gameNotice.createMany({ data: [
    { characterId: loserId, text: total ? `Пригород: вы проиграли, мешок (${names}) забрал победитель. Вы в городе.` : 'Пригород: вы проиграли и вернулись в город.' },
    { characterId: winnerId, text: total ? `Пригород: победа, в ваш мешок перешло ${names}. На склад — у ворот.` : 'Пригород: победа. Мешок у противника был пустой.' },
  ] })
  publish(privateRoom(winnerId), 'outskirts:loot', { loot })
  return { moved: loot }
}

/** «Древесина ×2, Уголь» — для уведомлений. */
export async function lootText(bag: Bag) {
  const codes = Object.keys(bag)
  const names = new Map((await prisma.resourceTemplate.findMany({ where: { code: { in: codes } }, select: { code: true, name: true } })).map(row => [row.code, row.name]))
  return codes.map(code => `${names.get(code) ?? code}${bag[code] > 1 ? ` ×${bag[code]}` : ''}`).join(', ')
}
