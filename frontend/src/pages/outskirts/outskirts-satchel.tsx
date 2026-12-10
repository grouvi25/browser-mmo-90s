// =============================================================
// Пригород: меню «Сумка» (Дима 09.12): «смотреть сумку с собранными ресами,
// вторая вкладка — карманы, потом ещё что-то будет». Сумка — мешок и
// инструмент под каждую находку; карманы — то, что возьмётся в бой;
// вещи — переодеться на месте (задача 159).
// =============================================================
import { useState } from 'react'
import { useQuery } from '@tanstack/react-query'
import { inventoryApi } from '../../shared/api/inventory.api'
import { POCKET_SLOTS, useBattleLoadout } from '../../shared/lib/battle-loadout'
import { OutskirtsWardrobe } from './outskirts-wardrobe'
import type { OutskirtsBagItem, OutskirtsTool } from '../../shared/api/outskirts.api'

type Tab = 'bag' | 'pockets' | 'gear'
const TABS: Array<{ key: Tab; label: string }> = [
  { key: 'bag', label: 'Сумка' },
  { key: 'pockets', label: 'Карманы' },
  { key: 'gear', label: 'Вещи' },
]

export function OutskirtsSatchel({ bag, tools, say, onClose }: { bag: OutskirtsBagItem[]; tools: OutskirtsTool[]; say: (text: string, tone?: 'ok' | 'bad') => void; onClose: () => void }) {
  const [tab, setTab] = useState<Tab>('bag')
  const pockets = useBattleLoadout()
  const items = useQuery({ queryKey: ['inventory'], queryFn: () => inventoryApi.getItems(), enabled: tab === 'pockets' })
  const names = new Map((items.data ?? []).map(item => [item.id, item.template.name]))

  return (
    <section className="outskirts-satchel" aria-label="Сумка">
      <header className="outskirts-satchel__head">
        <div className="outskirts-satchel__tabs" role="tablist">
          {TABS.map(t => (
            <button key={t.key} type="button" role="tab" aria-selected={tab === t.key}
              className={tab === t.key ? 'is-active' : ''} onClick={() => setTab(t.key)}>
              {t.label}
            </button>
          ))}
        </div>
        <button type="button" className="outskirts-satchel__close" onClick={onClose} aria-label="Закрыть">×</button>
      </header>

      {tab === 'bag' && (
        <div className="outskirts-satchel__body" role="tabpanel">
          {bag.length
            ? <ul>{bag.map(item => <li key={item.code}><span>{item.name}</span><b>{item.amount}</b></li>)}</ul>
            : <p className="outskirts-satchel__empty">Пусто</p>}
          <h3>Инструмент</h3>
          <ul>
            {tools.map(tool => (
              <li key={tool.kind} className={tool.usesLeft > 0 ? '' : 'is-missing'}>
                <span>{tool.name} <small>· {tool.find.toLowerCase()}</small></span>
                <b>{tool.usesLeft > 0 ? `${tool.usesLeft}` : 'нет'}</b>
              </li>
            ))}
          </ul>
        </div>
      )}

      {tab === 'pockets' && (
        <div className="outskirts-satchel__body" role="tabpanel">
          <ul>
            {Array.from({ length: POCKET_SLOTS }, (_, i) => {
              const id = pockets.ids[i]
              return <li key={i}><span>{i + 1}. {id ? names.get(id) ?? '…' : 'пусто'}</span></li>
            })}
          </ul>
        </div>
      )}

      {tab === 'gear' && (
        <div className="outskirts-satchel__body" role="tabpanel">
          <OutskirtsWardrobe say={say} />
        </div>
      )}
    </section>
  )
}
