/**
 * Можно ли сейчас взять игрока в засаду — одно правило для сервера и для
 * значка 🔭 в списке онлайн. Обращение №220 (05.12): список «онлайн» держит
 * игрока час, а засада требует, чтобы он был в игре последние 10 минут и не
 * стоял на смене или в бою. Значок горел, а нападение отвечало «цель не
 * найдена». Теперь значок виден только у тех, на кого засада пройдёт.
 */
import { BalanceConfig } from '../../config/balance.config'
import { blocksCombat, type InjuryState } from './injuries.formulas'
import { ambushShieldUntil, parseActiveEffects } from '../items/item-effects'

/** Своя квартира: у всех игроков одно и то же место, поэтому «в одной локации» тут не значит рядом. */
export const HOME_LOCATION = '/housing/home'

export interface AmbushTarget extends InjuryState {
  status: string
  location: string | null
  battleLevel: number
  activeEffects: unknown
}

const moscowTime = (date: Date) => date.toLocaleTimeString('ru-RU', { timeZone: 'Europe/Moscow', hour: '2-digit', minute: '2-digit' })

/** Почему на цель сейчас не напасть, или null — можно. seenAt — когда игрок был в игре, мс. */
export function ambushRefusal(target: AmbushTarget, seenAt: number | null, now = new Date()): string | null {
  const I = BalanceConfig.injuries
  if (target.battleLevel < I.ambushMinLevel) return 'Новичков не трогают'
  if (blocksCombat(target, now)) return 'На беспомощного не бьют'
  // Дима 30.11: дома на игрока не нападают.
  if (target.location === HOME_LOCATION) return 'Игрок у себя дома: дома не нападают, предмет не потрачен'
  // Дима 30.11: охранная грамота из госмагазина — 3 часа без нападений.
  const shield = ambushShieldUntil(parseActiveEffects(target.activeEffects), now)
  if (shield) return `У игрока охранная грамота до ${moscowTime(shield)} МСК, предмет не потрачен`
  if (target.status === 'WORKING') return 'Игрок на смене, предмет не потрачен'
  if (target.status === 'IN_BATTLE') return 'Игрок сейчас в бою, предмет не потрачен'
  if (target.status !== 'ACTIVE') return 'Цель сейчас недоступна, предмет не потрачен'
  if (seenAt === null || now.getTime() - seenAt > I.ambushOnlineMinutes * 60_000) {
    return `Игрок не заходил в игру последние ${I.ambushOnlineMinutes} минут, предмет не потрачен`
  }
  return null
}
