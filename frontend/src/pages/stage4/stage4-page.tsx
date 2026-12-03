// =============================================================
// Оболочка разделов Этапа 4. Устроена ровно как оболочка Этапа 3:
// общий ViewportPanel города, полоса вкладок внутри своей группы,
// содержимое каждого раздела в своём файле рядом. Своя шапка выбивалась
// бы размером и не давала вернуться в город.
//
// Групп две, и деление — по правилу четвёртого уровня навигации,
// записанному в stage3-page.tsx: раздел, который нельзя назвать без
// родителя, живёт вкладкой; раздел, который называется сам по себе,
// обязан быть комнатой района.
//
//   «Территории» и «Премиум» — комнаты: называются сами по себе.
//   «Налёты», «Войны бригады», «Помощники» — вкладки: без родителя они
//   не называются («налёты» на что? «помощники» к чему?).
//
// Полосу районов это удлиняет на две подписи, а не на пять. На её длине
// уже сгорел вариант с девятью районами, и запас там небольшой.
// =============================================================
import { ViewportPanel } from '../../shared/ui/viewport-panel'
import { TerritoryMapSection } from './territory-map-section'
import { RaidsSection } from './raids-section'
import { WarsSection } from './wars-section'
import { ClaimSection } from './claim-section'
import { PremiumShopSection } from './premium-shop-section'
import { HelpersSection } from './helpers-section'
import { ExchangeSection } from './exchange-section'
import { ReferralSection } from './referral-section'
import { UndergroundSection } from './underground-section'
import { TicketSection } from './ticket-section'
import { TopupSection } from './topup-section'
import '../stage3/stage3.css'
import './stage4.css'

export type Stage4Section = 'territories' | 'raids' | 'wars' | 'claim' | 'premium' | 'helpers' | 'exchange' | 'referral' | 'underground' | 'topup' | 'ticket'

interface SectionMeta { title: string; kicker: string; group: Stage4Section[] }

const WAR_GROUP: Stage4Section[] = ['territories', 'raids', 'wars']
const PREMIUM_GROUP: Stage4Section[] = ['premium', 'topup', 'ticket', 'helpers', 'exchange', 'referral', 'underground']

const SECTIONS: Record<Stage4Section, SectionMeta> = {
  territories: { title: 'Территории', kicker: 'Районы и война', group: WAR_GROUP },
  raids: { title: 'Налёты', kicker: 'Районы и война', group: WAR_GROUP },
  wars: { title: 'Войны бригады', kicker: 'Районы и война', group: WAR_GROUP },
  // Заявка — не вкладка: попадают в неё с карты, и в полосе она была бы
  // пунктом, который никуда не ведёт, пока заявки нет.
  claim: { title: 'Заявка на район', kicker: 'Районы и война', group: WAR_GROUP },
  // Правка заказчика: «Премиум переименовываем в Чёрный рынок».
  premium: { title: 'Чёрный рынок', kicker: 'Подписка за доллары', group: PREMIUM_GROUP },
  helpers: { title: 'Помощники', kicker: 'Подписка', group: PREMIUM_GROUP },
  exchange: { title: 'Обменник', kicker: 'Рубли и доллары', group: PREMIUM_GROUP },
  // Заказчик 28.10: реферальные копятся отдельно, отсюда — на персонажа или на вывод.
  referral: { title: 'Реферальная система', kicker: 'Приглашай своих', group: PREMIUM_GROUP },
  // Травмы v8 (Дима 24.11): бинокль для засады.
  underground: { title: 'Подпольная лавка', kicker: 'Чёрный рынок', group: PREMIUM_GROUP },
  // Дима 29.11: оплата своей вкладкой — доллары картой или СБП через Т-Банк.
  topup: { title: 'Пополнить счёт', kicker: 'Чёрный рынок', group: PREMIUM_GROUP },
  // Caesar №215: билетик за заход, 1 в сутки, с подпиской 2.
  ticket: { title: 'Билетик дня', kicker: 'Чёрный рынок', group: PREMIUM_GROUP },
}


function Body({ section }: { section: Stage4Section }) {
  switch (section) {
    case 'territories': return <TerritoryMapSection />
    case 'raids': return <RaidsSection />
    case 'wars': return <WarsSection />
    case 'claim': return <ClaimSection />
    case 'premium': return <PremiumShopSection />
    case 'helpers': return <HelpersSection />
    case 'exchange': return <ExchangeSection />
    case 'referral': return <ReferralSection />
    case 'underground': return <UndergroundSection />
    case 'topup': return <TopupSection />
    case 'ticket': return <TicketSection />
  }
}

export function Stage4Page({ section }: { section: Stage4Section }) {
  const meta = SECTIONS[section]

  return (
    <ViewportPanel title={meta.title} subtitle={meta.kicker}>
      <main className="s3 s4">
        <Body section={section} />
      </main>
    </ViewportPanel>
  )
}
