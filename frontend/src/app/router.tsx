import { useEffect, useRef, useState } from 'react'
import { Routes, Route, Navigate, useParams, useLocation } from 'react-router-dom'
import { useQuery } from '@tanstack/react-query'
import { LoadError } from '../shared/ui/load-error'
import { useAuth } from './providers/auth-provider'
import { charactersApi } from '../shared/api/characters.api'
import { ApiError } from '../shared/api/client'
import { PublicLayout } from './layouts/public-layout'
import { GameShell } from './layouts/game-shell'
import { ViewportPanel, LockedSection } from '../shared/ui/viewport-panel'
import { SCENES } from '../shared/ui/sprite'
import { NewcomerLetterPage } from '../widgets/welcome/newcomer-letter-page'
import { TutorialPage } from '../pages/character/tutorial-page'
import { ForumPage } from '../pages/forum/forum-page'
import { loginDestination, loginUrl } from '../shared/lib/login-redirect'
import { holdChatConnection } from '../shared/lib/chat-socket'
import { ResumeLocation } from './location-persistence'
import { CityPage } from '../pages/locations/city-page'
import { HospitalPage, ClinicPage } from '../pages/locations/hospital-page'
import { AnnouncementsFeed } from '../pages/radio/announcements-feed'

import { LandingPage }         from '../pages/landing/landing-page'
import { RegisterPage }        from '../pages/auth/register-page'
import { ForgotPasswordPage, ResetPasswordPage } from '../pages/auth/password-reset-pages'
import { CreateCharacterPage } from '../pages/character/create-character-page'
import { HubPage }             from '../pages/hub/hub-page'
import { OutskirtsGate, OutskirtsReturn } from './outskirts-return'
import { DossierPage }         from '../pages/profile/dossier-page'
import { InventoryPage }       from '../pages/inventory/inventory-page'
import { GovernmentShopPage }  from '../pages/shop/government-shop-page'
import { BattlePage }          from '../pages/battle/battle-page'
import { BattleWatchPage }     from '../pages/battle/battle-watch-page'
import { BattleHistoryPage }   from '../pages/battles/battle-history-page'
import { RepairPage }          from '../pages/repair/repair-page'
import { SkillsPage }          from '../pages/skills/skills-page'
import { ArenaPage }           from '../pages/arena/arena-page'
import { AdminPage }           from '../pages/admin/admin-page'
import { LibraryPage }         from '../pages/library/library-page'
import { CodexPage }           from '../pages/codex/codex-page'
import { StatsPage }           from '../pages/character/stats-page'
import { ResourcesPage }       from '../pages/resources/resources-page'
import { WalletPage }          from '../pages/resources/wallet-page'
import { WorkPage }            from '../pages/work/work-page'
import { DumpPage }            from '../pages/dump/dump-page'
import { OutskirtsPage }       from '../pages/outskirts/outskirts-page'
import { PrivateShopsPage }    from '../pages/private-shops/private-shops-page'
import { MarketPage, TraderPage, ShopsPage, ShopPage } from '../pages/market/market-page'
import { BuyOrdersPage } from '../pages/market/buy-orders-page'
import { UpgradesPage }        from '../pages/upgrades/upgrades-page'
import { BalanceSandboxPage }   from '../pages/balance-sandbox/balance-sandbox-page'
import { LocationHubPage, type DistrictKey } from '../pages/locations/location-hub-page'
import { Stage3Page }           from '../pages/stage3/stage3-page'
import { Stage4Page }           from '../pages/stage4/stage4-page'
import { PolitikaPage, LegalPage } from '../pages/legal/politika-page'
import { HousingPage, HousingHomePage } from '../pages/housing/housing-page'
import { SupportPage }          from '../pages/support/support-page'

function RequireAuth({ children }: { children: React.ReactNode }) {
  const { isAuth } = useAuth()
  const location = useLocation()
  if (!isAuth) return <Navigate to={loginUrl(location.pathname + location.search + location.hash)} replace />
  return <>{children}</>
}

function RequireGuest({ children, authenticatedTo = '/' }: { children: React.ReactNode; authenticatedTo?: string }) {
  const { isAuth } = useAuth()
  const location = useLocation()
  if (isAuth) return <Navigate to={authenticatedTo === '/resume' ? loginDestination(location.search) : authenticatedTo} replace />
  return <>{children}</>
}

/**
 * Пускает дальше только тех, у кого есть персонаж.
 *
 * Регистрация заводит учётную запись, а персонаж создаётся отдельным
 * шагом. Если человек с этого шага ушёл — закрыл вкладку, обновил
 * страницу, вернулся по старой ссылке, — он попадал в игру без
 * персонажа: ни имени, ни денег, ни инвентаря. Все личные ручки при
 * этом отвечают CHAR_001, то есть город рисовался поверх пустоты.
 */
function RequireCharacter({ children }: { children: React.ReactNode }) {
  const me = useQuery({
    queryKey: ['character', 'me'],
    queryFn: () => charactersApi.getMe(),
    retry: false,
    // Тот же ключ, что у оболочки города: она подхватит уже готовый
    // ответ и не пойдёт за ним второй раз.
    staleTime: 30_000,
  })
  const { data, isLoading, error, errorUpdateCount } = me
  const [errorsBefore] = useState(errorUpdateCount)

  // Уводим на онбординг ровно по одному коду — «учётка есть, персонажа
  // нет». Обрыв связи не должен выкидывать игрока на регистрацию персонажа.
  if (error instanceof ApiError && error.code === 'CHAR_001') {
    return <Navigate to="/character/create" replace />
  }

  // Персонаж не загрузился. Экраны не рисуем: они тут же спрашивали его
  // заново, загрузка их убирала, и так по кругу — пустой экран и сотни
  // запросов в секунду. Во время повтора сообщение остаётся на месте.
  if (!data && errorUpdateCount > errorsBefore) {
    return <div className="game-load-error"><LoadError text="Игра не загрузилась." query={me} /></div>
  }

  // Пока ответ не пришёл, не рисуем ничего: иначе экран моргнёт
  // городом и только потом уедет на создание персонажа.
  if (isLoading) return null

  return <>{children}</>
}

/** Разделы Этапов 2–3: место в интерфейсе есть, наполнение позже. */
const SOON: Record<string, { title: string; stage: number; what: string }> = {
  storage:   { title: 'Склад', stage: 2, what: 'Хранение ресурсов и деталей сверх носимого веса.' },
  'equipment-production': { title: 'Производство шмота', stage: 3, what: 'Изготовление снаряжения в отдельной комнате Промзоны.' },
  logistics: { title: 'Перевозки', stage: 4, what: 'Доставка груза между районами и склад на станции.' },
}

function SoonRoute() {
  const { key = '' } = useParams()
  const cfg = SOON[key] ?? { title: 'Раздел', stage: 2, what: 'Раздел ещё не открыт.' }
  return <LockedSection title={cfg.title} stage={cfg.stage} what={cfg.what} />
}

/** Посадочная района: /district/<ключ>. Ключ неизвестен — уводим в Центр. */
const DISTRICTS: DistrictKey[] = ['market', 'industrial', 'station', 'garages', 'suburb']

function DistrictRoute() {
  const { kind = '' } = useParams()
  // Аграрный район убран: его в макете нет, а ферма и растения переехали
  // в Промзону. Старый адрес уводим туда же, а не в Центр.
  if (kind === 'agriculture') return <Navigate to="/district/industrial" replace />
  if (!DISTRICTS.includes(kind as DistrictKey)) return <Navigate to="/" replace />
  return <LocationHubPage kind={kind as DistrictKey} />
}

function ForeignDossier() {
  const { nickname = '' } = useParams()
  return <DossierPage key={nickname} nickname={nickname} />
}

/** Онлайн = игра открыта: связь с сервером живёт, пока игрок вошёл, на любой странице. */
function PresenceKeeper() {
  const { isAuth, userId } = useAuth()
  useEffect(() => (isAuth ? holdChatConnection() : undefined), [isAuth, userId])
  return null
}

function AnalyticsTracker() {
  const location = useLocation()
  const page = location.pathname + location.search
  const previous = useRef(page)
  useEffect(() => {
    if (previous.current === page) return
    previous.current = page
    const analytics = window as typeof window & {
      ym?: (id: number, action: string, url: string, options: Record<string, string>) => void
    }
    analytics.ym?.(111441325, 'hit', page, { title: document.title, referer: document.referrer })
  }, [page])
  return null
}

/**
 * Админка на своём поддомене (правка 30.10): на admin.kooperativ.space
 * панель живёт в корне и игры там нет. Когда поддомен заведён
 * (VITE_ADMIN_ORIGIN), /admin основного сайта уводит туда.
 */
const ADMIN_ORIGIN = (import.meta as ImportMeta & { env: Record<string, string> }).env.VITE_ADMIN_ORIGIN || ''
const isAdminHost = () => typeof window !== 'undefined' && window.location.hostname.startsWith('admin.')

function AdminEntry() {
  const location = useLocation()
  useEffect(() => {
    if (ADMIN_ORIGIN && !isAdminHost()) window.location.replace(ADMIN_ORIGIN + location.pathname.replace(/^\/admin/, '') + location.search)
  }, [location.pathname, location.search])
  if (ADMIN_ORIGIN && !isAdminHost()) return null
  return <AdminPage base="/admin" />
}

export function AppRouter() {
  if (isAdminHost()) {
    return <Routes><Route path="/*" element={<AdminPage base="" />} /></Routes>
  }
  return (
    <>
    <AnalyticsTracker />
    <PresenceKeeper />
    <Routes>
      {/* ── Публичная часть ───────────────────────────────── */}
      <Route element={<PublicLayout />}>
        {/* Гостя встречает главная с рассказом об игре и формой входа (28.10). */}
        <Route path="/login"    element={<RequireGuest authenticatedTo="/resume"><LandingPage /></RequireGuest>} />
        <Route path="/register" element={<RequireGuest authenticatedTo="/character/create"><RegisterPage /></RequireGuest>} />
        {/* Восстановление пароля — без входа: ссылку открывают с нового устройства. */}
        <Route path="/forgot-password" element={<ForgotPasswordPage />} />
        <Route path="/reset-password" element={<ResetPasswordPage />} />
        {/* Политика открыта всем: на неё ведёт согласие при регистрации. */}
        <Route path="/politika" element={<PolitikaPage />} />
        <Route path="/soglasie" element={<LegalPage slug="soglasie" />} />
        <Route path="/rassylka" element={<LegalPage slug="rassylka" />} />
        <Route path="/soglashenie" element={<LegalPage slug="soglashenie" />} />
        <Route path="/cookies" element={<LegalPage slug="cookies" />} />
      </Route>

      {/* ── Экраны без городской оболочки ─────────────────── */}
      {/* Админка живёт вне игровой оболочки и вне игрового входа.
          У администратора своя учётная запись и свой токен; требовать от
          него игрового персонажа неправильно — на проде админ может вовсе
          не играть. Раньше маршрут стоял внутри города, и попасть в него
          можно было только залогинившись игроком. */}
      <Route path="/admin/*" element={<AdminEntry />} />

      <Route path="/character/create"
        element={<RequireAuth><CreateCharacterPage /></RequireAuth>} />
      <Route path="/resume" element={<RequireAuth><RequireCharacter><ResumeLocation /></RequireCharacter></RequireAuth>} />
      <Route path="/profile"
        element={<RequireAuth><RequireCharacter><DossierPage /></RequireCharacter></RequireAuth>} />
      {/* Чужой профиль — то же «Личное дело», что и свой (правка 21.10). */}
      <Route path="/u/:nickname"
        element={<RequireAuth><RequireCharacter><ForeignDossier /></RequireCharacter></RequireAuth>} />
      <Route path="/battle/:id"
        element={<RequireAuth><RequireCharacter><BattlePage /></RequireCharacter></RequireAuth>} />
      <Route path="/balance-sandbox"
        element={<RequireAuth><RequireCharacter><BalanceSandboxPage /></RequireCharacter></RequireAuth>} />

      {/* ── Город: оболочка постоянна, меняется только вьюпорт ── */}
      <Route element={<RequireAuth><RequireCharacter><GameShell /></RequireCharacter></RequireAuth>}>
        {/* №280, №286: из пригорода в локации города не перепрыгнуть (outskirts-return.tsx). */}
        <Route element={<OutskirtsGate />}>
        <Route path="/" element={<OutskirtsReturn><HubPage /></OutskirtsReturn>} />
        <Route path="/hospital" element={<ViewportPanel title="Городская больница" subtitle="Травмпункт и реанимация"><HospitalPage /></ViewportPanel>} />
        <Route path="/clinic" element={<ViewportPanel title="ЧМЦ" subtitle="Частный медицинский центр"><ClinicPage /></ViewportPanel>} />
        <Route path="/city-hall" element={<CityPage kind="hall" />} />
        <Route path="/school" element={<CityPage kind="school" />} />
        <Route path="/prison" element={<CityPage kind="prison" />} />
        <Route path="/clan-houses" element={<CityPage kind="houses" />} />
        <Route path="/tsum" element={<CityPage kind="tsum" />} />
        <Route path="/berezka" element={<CityPage kind="berezka" />} />
        <Route path="/pet-shop" element={<CityPage kind="pets" />} />
        <Route path="/district/:kind" element={<DistrictRoute />} />
        {/* Прежние адреса посадочных остаются рабочими: на них есть ссылки
            в чужих закладках и в истории Метрики. */}
        <Route path="/garages" element={<Navigate to="/district/garages" replace />} />
        <Route path="/industrial" element={<Navigate to="/district/industrial" replace />} />
        <Route path="/agriculture" element={<Navigate to="/district/industrial" replace />} />
        {/* Этап 3: одиннадцать разделов вместо прежних заглушек. */}
        <Route path="/farm" element={<Stage3Page section="farm" />} />
        <Route path="/plants" element={<Stage3Page section="plants" />} />
        <Route path="/objects" element={<Stage3Page section="objects" />} />
        <Route path="/recipes" element={<Stage3Page section="recipes" />} />
        <Route path="/bars" element={<Stage3Page section="bars" />} />
        <Route path="/bars/mine" element={<Stage3Page section="mybar" />} />
        <Route path="/clans" element={<Stage3Page section="clan" />} />
        <Route path="/clans/storage" element={<Stage3Page section="clan-storage" />} />
        <Route path="/clans/treasury" element={<Stage3Page section="clan-treasury" />} />
        <Route path="/clans/relations" element={<Stage3Page section="clan-relations" />} />

        {/* Этап 4: две комнаты, остальное — вкладки внутри них. */}
        <Route path="/territories" element={<Stage4Page section="territories" />} />
        <Route path="/territories/raids" element={<Stage4Page section="raids" />} />
        <Route path="/territories/wars" element={<Stage4Page section="wars" />} />
        <Route path="/territories/:code/claims/:id" element={<Stage4Page section="claim" />} />
        <Route path="/premium" element={<Stage4Page section="premium" />} />
        <Route path="/premium/topup" element={<Stage4Page section="topup" />} />
        <Route path="/premium/helpers" element={<Stage4Page section="helpers" />} />
        <Route path="/premium/exchange" element={<Stage4Page section="exchange" />} />
        <Route path="/premium/underground" element={<Stage4Page section="underground" />} />
        <Route path="/premium/ticket" element={<Stage4Page section="ticket" />} />
        <Route path="/premium/referral" element={<Stage4Page section="referral" />} />

        <Route path="/shop" element={
          <ViewportPanel title="Госмагазин" subtitle="Государственные цены">
            <GovernmentShopPage />
          </ViewportPanel>} />

        <Route path="/repair" element={
          <ViewportPanel title="Мастерская" subtitle="Ремонт снаряжения">
            <RepairPage />
          </ViewportPanel>} />

        <Route path="/inventory" element={
          <ViewportPanel title="Склад" subtitle="Снаряжение">
            <InventoryPage />
          </ViewportPanel>} />

        <Route path="/upgrades" element={
          <ViewportPanel title="Улучшения" subtitle="Риск: усиление вещей навсегда">
            <UpgradesPage />
          </ViewportPanel>} />

        <Route path="/market" element={
          <ViewportPanel title="Рынок" subtitle="Объявления: только ресурсы">
            <MarketPage />
          </ViewportPanel>} />
        <Route path="/market/orders" element={
          <ViewportPanel title="Рынок" subtitle="Скупка: заявки на ресурсы">
            <BuyOrdersPage />
          </ViewportPanel>} />
        <Route path="/market/trader" element={
          <ViewportPanel title="Рынок" subtitle="Торгаш: свой магазин и продажа вещей">
            <TraderPage />
          </ViewportPanel>} />
        <Route path="/market/shops" element={
          <ViewportPanel title="Рынок" subtitle="Магазины торгашей">
            <ShopsPage />
          </ViewportPanel>} />
        <Route path="/market/shops/:number" element={
          <ViewportPanel title="Рынок" subtitle="Магазин торгаша">
            <ShopPage />
          </ViewportPanel>} />

        <Route path="/shops/private" element={
          <ViewportPanel title="Частные лавки" subtitle="Снаряжение 2-го уровня и детали">
            <PrivateShopsPage />
          </ViewportPanel>} />

        <Route path="/resources" element={
          <ViewportPanel title="Склад" subtitle="Сырьё и детали">
            <ResourcesPage />
          </ViewportPanel>} />
        <Route path="/wallet" element={
          <ViewportPanel title="Склад" subtitle="Кошелёк">
            <WalletPage />
          </ViewportPanel>} />

        <Route path="/skills" element={
          // Характеристики и оружейные навыки — одна локация «Навыки»
          // с двумя вкладками внизу (правка заказчика).
          <ViewportPanel title="Центр подготовки" subtitle="Оружейные навыки">
            <SkillsPage />
          </ViewportPanel>} />

        <Route path="/stats" element={
          <ViewportPanel title="Центр подготовки" subtitle="Характеристики">
            <StatsPage />
          </ViewportPanel>} />

        <Route path="/pvp" element={
          <ViewportPanel title="Стрелки" subtitle="Заявки на бой и бой с ботом">
            <ArenaPage />
          </ViewportPanel>} />

        <Route path="/battle/:id/watch" element={
          <ViewportPanel title="Стрелки" subtitle="Просмотр боя">
            <BattleWatchPage />
          </ViewportPanel>} />

        <Route path="/battles/history" element={
          <ViewportPanel title="Стрелки" subtitle="История боёв">
            <BattleHistoryPage />
          </ViewportPanel>} />


        <Route path="/soon/:key" element={<SoonRoute />} />
        {/* «Нераспределённое» и Радио убраны (правка заказчика 21.10). */}
        <Route path="/unsorted" element={<Navigate to="/" replace />} />
        <Route path="/support" element={
          <ViewportPanel title="Поддержка" subtitle="Вопросы и ошибки">
            <SupportPage />
          </ViewportPanel>} />
        <Route path="/support/:ticketId" element={
          <ViewportPanel title="Поддержка" subtitle="Обращение">
            <SupportPage />
          </ViewportPanel>} />
        <Route path="/housing" element={
          <ViewportPanel title="Жилой сектор" subtitle="Квартиры и дома" scene={SCENES.housing}>
            <HousingPage />
          </ViewportPanel>} />
        <Route path="/housing/home" element={
          <ViewportPanel title="Моё жильё" subtitle="Дома на вас не нападут">
            <HousingHomePage />
          </ViewportPanel>} />
        <Route path="/work" element={
          <ViewportPanel title="Работа" subtitle="Смены, зарплата и профессии">
            <WorkPage />
          </ViewportPanel>} />
        <Route path="/dump" element={<DumpPage />} />
        <Route path="/outskirts" element={<OutskirtsPage />} />
        <Route path="/station" element={<Navigate to="/district/station" replace />} />
        <Route path="/radio" element={<Navigate to="/" replace />} />
        {/* Новости и обновления — та же доска объявлений, что и в радио,
            только отфильтрованная по виду. Отдельных страниц под них не
            заводим: источник один и разметка одна. */}
        <Route path="/news" element={
          <ViewportPanel title="Новости" subtitle="Что говорит администрация">
            <AnnouncementsFeed kind="NEWS" empty="Новостей пока нет." />
          </ViewportPanel>} />
        <Route path="/updates" element={
          <ViewportPanel title="Обновления" subtitle="История изменений">
            <AnnouncementsFeed kind="PATCH" empty="Об изменениях ещё не объявляли." />
          </ViewportPanel>} />
        <Route path="/novichok" element={
          <ViewportPanel title="Кодекс выживания" subtitle="Письмо Бывалого приезжему">
            <NewcomerLetterPage />
          </ViewportPanel>} />
        <Route path="/library" element={
          <ViewportPanel title="Библиотека" subtitle="Что где делать">
            <LibraryPage />
          </ViewportPanel>} />
        <Route path="/codex" element={
          <ViewportPanel title="Кодекс" subtitle="Законы города">
            <CodexPage />
          </ViewportPanel>} />
        <Route path="/training" element={<TutorialPage />} />
        <Route path="/forum/:topicId?" element={<ViewportPanel title="Форум" subtitle="Общение игроков">
          <ForumPage />
        </ViewportPanel>} />
        </Route>
      </Route>

      <Route path="*" element={<Navigate to="/" replace />} />
    </Routes>
    </>
  )
}
