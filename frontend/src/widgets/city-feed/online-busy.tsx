// Значок «в бою» или «на смене» в списке онлайн (обращение №220, 05.12):
// на таких засада не проходит, и игрок должен видеть это заранее.
import type { OnlinePlayer } from '../../shared/api/chat.api'

const BUSY = {
  BATTLE: { icon: '⚔️', title: 'В бою' },
  WORK: { icon: '🛠️', title: 'На смене' },
} as const

export function OnlineBusy({ busy }: { busy: OnlinePlayer['busy'] }) {
  if (!busy) return null
  const b = BUSY[busy]
  return <span className="online-busy" title={b.title} aria-label={b.title}>{b.icon}</span>
}
