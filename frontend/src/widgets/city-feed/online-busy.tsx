// Значок «в бою» или «на смене» в списке онлайн (обращение №220, 05.12):
// на таких засада не проходит, и игрок должен видеть это заранее.
// Admin №231: по мечам открывается бой для наблюдения.
import { useNavigate } from 'react-router-dom'
import type { OnlinePlayer } from '../../shared/api/chat.api'

const BUSY = {
  BATTLE: { icon: '⚔️', title: 'В бою' },
  WORK: { icon: '🛠️', title: 'На смене' },
} as const

export function OnlineBusy({ busy, battleId }: { busy: OnlinePlayer['busy']; battleId?: string | null }) {
  const navigate = useNavigate()
  if (!busy) return null
  const b = BUSY[busy]
  if (busy === 'BATTLE' && battleId) {
    return (
      <button type="button" className="online-busy online-busy--watch" title="В бою — смотреть" aria-label="В бою — смотреть бой"
        onClick={event => { event.stopPropagation(); navigate(`/battle/${battleId}/watch`) }}>
        {b.icon}
      </button>
    )
  }
  return <span className="online-busy" title={b.title} aria-label={b.title}>{b.icon}</span>
}
