// =============================================================
// Государственный магазин по макету «Фон основного меню Магазин».
// Плитки товаров вместо таблицы, шесть категорий, корзина и
// наличность в шапке — как нарисовано.
// =============================================================
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query'
import { useEffect, useMemo, useState } from 'react'
import { Link, useSearchParams } from 'react-router-dom'
import { Trash2 } from 'lucide-react'
import { shopApi } from '../../shared/api/shop.api'
import { barsApi } from '../../shared/api/bars.api'
import { charactersApi } from '../../shared/api/characters.api'
import { QUALITY_LABELS, type ShopItem } from '../../shared/types/api.types'
import { ApiError } from '../../shared/api/client'
import { SHOP_IMAGES, templateImageUrl } from '../../shared/assets/shop/shop-images'
import { SPRITES } from '../../shared/ui/sprite'
import { LoadError } from '../../shared/ui/load-error'
import { itemStatLines } from '../../shared/lib/item-stat-lines'
import { ARMOR_SHOP_TAB, tutorialWeaponTab, useCityTutorial } from '../../widgets/city-tutorial/use-city-tutorial'
import { DogGoods } from '../locations/dog-goods'
import './shop.css'

/** Стрелковое отделено от ближнего боя — как на Складе. */
const RANGED = new Set(['PISTOL', 'SHOTGUN', 'SMG', 'RIFLE', 'SNIPER', 'HEAVY', 'THROWN'])

type Category = 'MELEE' | 'RANGED' | 'HEAD' | 'NECK' | 'BODY' | 'FEET' | 'HANDS' | 'RINGS'
  | 'BRACERS' | 'PANTS' | 'BELT' | 'BRACELETS' | 'TOOL' | 'PAPERS' | 'MEDICINE' | 'DRINK' | 'DOGS'

/**
 * Вкладки по правке заказчика 28.10: вместо «Оружие» и «Броня» — по месту
 * на теле, в его порядке; «Бафф-еду» убрали, напитки оставили. «Бумаги» —
 * будущие свитки нападения и иммунитета (заказчик просил назвать ближе к
 * жизни). Вкладка «Накидки» (бывшие «Браслеты») — вещи на спину.
 */
const CATEGORIES: Array<{ key: Category; label: string; match?: (item: ShopItem) => boolean }> = [
  { key: 'MELEE', label: 'Ближний бой', match: i => i.template.type === 'WEAPON' && !RANGED.has(i.template.weaponType ?? '') },
  { key: 'RANGED', label: 'Стрелковое', match: i => i.template.type === 'WEAPON' && RANGED.has(i.template.weaponType ?? '') },
  { key: 'HEAD', label: 'Голова', match: i => i.template.armorSlot === 'HEAD' },
  { key: 'NECK', label: 'Шея', match: i => i.template.armorSlot === 'ACCESSORY' },
  { key: 'BODY', label: 'Тело', match: i => i.template.armorSlot === 'CHEST' },
  { key: 'FEET', label: 'Ноги', match: i => i.template.armorSlot === 'FEET' },
  { key: 'HANDS', label: 'Руки', match: i => i.template.type === 'SHIELD' || i.template.armorSlot === 'RIGHT_HAND' },
  { key: 'RINGS', label: 'Кольца', match: i => i.template.armorSlot === 'RING' },
  { key: 'BRACERS', label: 'Наручи', match: i => i.template.armorSlot === 'GLOVES' || i.template.armorSlot === 'HANDS' },
  { key: 'PANTS', label: 'Штаны', match: i => i.template.armorSlot === 'LEGS' },
  // Дима 17.11: «в Госе пояса нет раздела».
  { key: 'BELT', label: 'Пояса', match: i => i.template.armorSlot === 'BELT' },
  // Дима 16.11: «Браслеты» переименованы в «Накидки» — вещи на спину (слот BACK).
  { key: 'BRACELETS', label: 'Накидки', match: i => i.template.armorSlot === 'BACK' },
  { key: 'TOOL', label: 'Инструменты', match: i => i.template.type === 'TOOL' },
  { key: 'PAPERS', label: 'Бумаги' },
  { key: 'MEDICINE', label: 'Аптечки', match: i => i.template.type === 'CONSUMABLE' },
  { key: 'DRINK', label: 'Напитки' },
  // Корм и снаряжение собаки за рубли (правка 28.10: вкладка «Для собак»).
  { key: 'DOGS', label: 'Для собак' },
]

const money = (value: number) => value.toLocaleString('ru-RU')
const shopTab = (tab: string | null): Category => tab === 'tools' ? 'TOOL' : tab === 'ranged' ? 'RANGED' : 'MELEE'

function itemImage(item: ShopItem) {
  return templateImageUrl(item.template.code) ?? SHOP_IMAGES[item.template.code] ?? SHOP_IMAGES.weapon_fists
}

/** Строки бонусов под названием — как в макете: «Силы +2», «Броня тела +20». */
const bonusLines = (item: ShopItem) => itemStatLines(item.template, item.fits)


export function GovernmentShopPage() {
  const qc = useQueryClient()
  // С экрана работы приходят сразу к инструменту для нужной профессии.
  const [params] = useSearchParams()
  const requestedTab = params.get('tab')
  const [category, setCategory] = useState(() => shopTab(requestedTab))
  useEffect(() => setCategory(shopTab(requestedTab)), [requestedTab])
  const tutorial = useCityTutorial().data
  // Обучение: оружие урока лежит в своём разделе, на чужом подсвечиваем вкладку.
  const tutorialCategory: Category | null = tutorial?.lesson === 'buy' && tutorial.weapon
    ? tutorialWeaponTab(tutorial.weapon.weaponType) === 'ranged' ? 'RANGED' : 'MELEE'
    : tutorial?.lesson === 'armor-buy' && tutorial.armor?.armorSlot
      ? (ARMOR_SHOP_TAB[tutorial.armor.armorSlot] as Category | undefined) ?? null
      : null
  const [profession, setProfession] = useState(params.get('profession') ?? 'ALL')
  // Обучение (02.12, №215): инструмент для первой смены — раздел «Инструменты» и кнопка нужного набора.
  const toolLesson = tutorial?.lesson === 'tool' ? tutorial.job : undefined
  const [level, setLevel] = useState<number | 'ALL'>('ALL')
  const [cart, setCart] = useState<string[]>([])
  const [cartOpen, setCartOpen] = useState(false)
  const [message, setMessage] = useState<{ type: 'success' | 'error'; text: string } | null>(null)

  const goods = useQuery({ queryKey: ['shop', 'government'], queryFn: shopApi.listItems })
  const { data: items = [], isLoading } = goods
  const me = useQuery({ queryKey: ['character'], queryFn: charactersApi.getMe })
  // Еда и напитки живут в барах, а не в госмагазине: в этих вкладках
  // показываем витрину с ценами и отправляем покупать туда.
  const bars = useQuery({
    queryKey: ['bars'],
    queryFn: barsApi.list,
    enabled: category === 'DRINK',
  })

  const showMsg = (type: 'success' | 'error', text: string) => {
    setMessage({ type, text })
    setTimeout(() => setMessage(null), 4000)
  }

  const buyMut = useMutation({
    mutationFn: (templateId: string) => shopApi.buy(templateId),
    onSuccess: data => {
      void qc.invalidateQueries({ queryKey: ['inventory'] })
      void qc.invalidateQueries({ queryKey: ['character'] })
      showMsg('success', `Куплено. Остаток: ${money(data.newBalance)} ₽`)
    },
    onError: err => {
      if (err instanceof ApiError) {
        showMsg('error', err.code === 'SHOP_001' ? 'Не хватает денег' : err.message)
      } else showMsg('error', 'Не удалось купить')
    },
  })

  /** Корзина покупается по одной позиции: у сервера один товар на запрос. */
  const checkout = useMutation({
    mutationFn: async (templateIds: string[]) => {
      let bought = 0
      for (const id of templateIds) {
        await shopApi.buy(id)
        bought += 1
      }
      return bought
    },
    onSuccess: bought => {
      setCart([])
      setCartOpen(false)
      void qc.invalidateQueries({ queryKey: ['inventory'] })
      void qc.invalidateQueries({ queryKey: ['character'] })
      showMsg('success', `Куплено позиций: ${bought}`)
    },
    onError: err => {
      void qc.invalidateQueries({ queryKey: ['character'] })
      showMsg('error', err instanceof ApiError ? err.message : 'Часть корзины не купилась')
    },
  })

  const levels = useMemo(
    () => [...new Set(items.map(i => i.template.levelReq))].sort((a, b) => a - b),
    [items],
  )

  const toolProfessions = useMemo(() => {
    const seen = new Map(items.flatMap(item => item.fits ?? []).map(row => [row.code, row.name]))
    return [...seen.entries()].sort((a, b) => a[1].localeCompare(b[1], 'ru'))
  }, [items])

  const matches = CATEGORIES.find(tab => tab.key === category)?.match
  const toolFilter = category === 'TOOL' && profession !== 'ALL'
  const visible = items.filter(item => {
    if (!matches?.(item)) return false
    if (level !== 'ALL' && item.template.levelReq !== level) return false
    if (toolFilter && !item.fits?.some(row => row.code === profession)) return false
    return true
  })
  // Под профессию нужен самый дешёвый подходящий: он и стоит первым.
  if (toolFilter) visible.sort((a, b) => (a.overridePrice ?? a.template.priceBase) - (b.overridePrice ?? b.template.priceBase))
  // Инструмент урока: тот, что назвала работа, иначе самый дешёвый подходящий в разделе.
  const tutorialToolId = toolLesson && category === 'TOOL'
    ? (visible.find(item => item.template.name === toolLesson.toolName) ?? visible.find(item => !toolFilter || item.fits?.some(row => row.code === toolLesson.profession.code)) ?? visible[0])?.template.id
    : undefined

  const cartItems = cart
    .map(id => items.find(i => i.template.id === id))
    .filter((i): i is ShopItem => Boolean(i))
  const cartTotal = cartItems.reduce((sum, i) => sum + (i.overridePrice ?? i.template.priceBase), 0)

  if (isLoading) return <div className="loading"><span className="spinner" />Загрузка магазина…</div>

  return (
    <div className="gshop">
      {message && <div className={`alert alert-${message.type} mb8`}>{message.text}</div>}

      <header className="gshop-head">
        {/* Наличность, уровень и корзина в макете лежат на белых плашках
            с той же рисованной рамкой, что вкладки категорий: слои
            «Наличность» 523x55, «Для уровня» 68x55 и «Корзина» 213x55 —
            все залиты #fffffe. Подпись «Для уровня» стоит вне плашки,
            в рамку взято только само значение. */}
        <span className="gshop-cash">
          <img className="gshop-frame" src={SPRITES['shop-tab-frame']} alt="" draggable={false} />
          <span>Ваша наличность: <b>{me.data ? money(me.data.money) : '—'} руб.</b></span>
        </span>
        <label className="gshop-level">
          <span>Для уровня:</span>
          <span className="gshop-level__box">
            <img className="gshop-frame" src={SPRITES['shop-tab-frame']} alt="" draggable={false} />
            <select value={String(level)} onChange={e => setLevel(e.target.value === 'ALL' ? 'ALL' : Number(e.target.value))}>
              <option value="ALL">все</option>
              {levels.map(lv => <option key={lv} value={lv}>{lv}</option>)}
            </select>
          </span>
        </label>
        <button className="gshop-cart-btn" onClick={() => setCartOpen(v => !v)} aria-expanded={cartOpen}>
          <img className="gshop-frame" src={SPRITES['shop-tab-frame']} alt="" draggable={false} />
          <span>Корзина{cart.length > 0 && <b> · {cart.length}</b>}</span>
        </button>
      </header>

      <nav className="gshop-tabs" aria-label="Категории товаров">
        {CATEGORIES.map(tab => (
          <button
            key={tab.key}
            className={category === tab.key ? 'active' : ''}
            aria-current={category === tab.key}
            data-tutorial-focus={tutorialCategory && tutorialCategory !== category && tab.key === tutorialCategory ? 'shop-tab'
              : toolLesson && category !== 'TOOL' && tab.key === 'TOOL' ? 'tools-tab' : undefined}
            onClick={() => setCategory(tab.key)}
          >
            <img className="gshop-frame" src={SPRITES['shop-tab-frame']} alt="" draggable={false} />
            <span>{tab.label}</span>
          </button>
        ))}
      </nav>

      {category === 'TOOL' && toolProfessions.length > 0 && (
        <label className="gshop-filter">
          <span>Для профессии:</span>
          <select value={profession} onChange={e => setProfession(e.target.value)}>
            <option value="ALL">все</option>
            {toolProfessions.map(([code, name]) => <option key={code} value={code}>{name}</option>)}
          </select>
        </label>
      )}

      {cartOpen && (
        <section className="gshop-cart">
          {cartItems.length === 0 ? (
            <p className="muted">Корзина пуста.</p>
          ) : (
            <>
              <ul>
                {cartItems.map((item, index) => (
                  <li key={`${item.id}-${index}`}>
                    <span>{item.template.name}</span>
                    <b>{money(item.overridePrice ?? item.template.priceBase)} ₽</b>
                    <button
                      aria-label={`Убрать ${item.template.name}`}
                      onClick={() => setCart(prev => prev.filter((_, i) => i !== index))}
                    >
                      <Trash2 size={13} />
                    </button>
                  </li>
                ))}
              </ul>
              <div className="gshop-cart-foot">
                <span>Итого: <b>{money(cartTotal)} ₽</b></span>
                <button
                  className="btn btn-success"
                  disabled={checkout.isPending}
                  onClick={() => checkout.mutate(cart)}
                >
                  Купить всё
                </button>
              </div>
            </>
          )}
        </section>
      )}

      {category === 'DOGS' ? (
        <DogGoods currency="RUB" kinds={['food', 'gear']} />
      ) : category === 'DRINK' && bars.isLoadingError ? (
        <LoadError text="Меню баров не загрузилось." query={bars} />
      ) : category === 'DRINK' ? (
        <BarShowcase loading={bars.isLoading} bars={bars.data?.items ?? []} />
      ) : goods.isLoadingError ? (
        <LoadError text="Товары не загрузились." query={goods} />
      ) : visible.length === 0 ? (
        <p className="gshop-empty">В этой категории пока пусто.</p>
      ) : (
        <section className="gshop-grid">
          {visible.map(item => {
            const t = item.template
            const price = item.overridePrice ?? t.priceBase
            const tooPoor = me.data ? me.data.money < price : false
            const tooLow = me.data ? me.data.battleLevel < t.levelReq : false
            return (
              <article key={item.id} className="gshop-card">
                <img src={itemImage(item)} alt="" width={64} height={64} />
                <div className="gshop-card-body">
                  <div className="gshop-card-head">
                    <h3 className={`q-${t.qualityBase}`}>{t.name}</h3>
                    {/* «Количество» макета здесь не показываем: у казённого
                        прилавка запаса нет, число было бы выдумкой. */}
                  </div>
                  {/* Прочность и цена — одной строкой под подписью, как в макете. */}
                  <p className="gshop-card-meta">
                    <span>{t.type === 'TOOL' ? `Использований: ${t.usesMax ?? 0}` : `Прочность: ${t.durabilityMax}`}</span>
                    <span>Цена в магазине: {money(price)} руб.</span>
                  </p>
                  <div className="gshop-card-lower">
                    <div className="gshop-card-stats">
                      <dl>
                        <div><dt>Требуемый уровень</dt><dd>{t.levelReq > 0 ? t.levelReq : '—'}</dd></div>
                        <div><dt>Качество</dt><dd>{QUALITY_LABELS[t.qualityBase]}</dd></div>
                      </dl>
                      <ul className="gshop-bonuses">
                        {bonusLines(item).map(line => <li key={line}>{line}</li>)}
                      </ul>
                    </div>
                    <div className="gshop-card-actions">
                      <button
                        className="gshop-btn"
                        data-tutorial-focus={(tutorial?.lesson === 'buy' && tutorial.weapon?.id === t.id) || (tutorial?.lesson === 'armor-buy' && tutorial.armor?.id === t.id) ? 'buy'
                          : toolLesson && t.id === tutorialToolId ? 'buy-tool' : undefined}
                        disabled={buyMut.isPending || tooPoor || tooLow}
                        title={tooLow ? `Нужен ${t.levelReq}-й уровень` : tooPoor ? 'Не хватает денег' : undefined}
                        onClick={() => buyMut.mutate(t.id)}
                      >
                        <img className="gshop-frame" src={SPRITES['shop-btn-frame']} alt="" draggable={false} />
                        <span>Купить</span>
                      </button>
                      <button className="gshop-btn" disabled={tooLow} onClick={() => setCart(prev => [...prev, t.id])}>
                        <img className="gshop-frame" src={SPRITES['shop-btn-frame']} alt="" draggable={false} />
                        <span>В корзину</span>
                      </button>
                    </div>
                  </div>
                </div>
              </article>
            )
          })}
        </section>
      )}
    </div>
  )
}

/** Витрина барного меню: тут только смотрят, покупают в самом баре. */
function BarShowcase({ loading, bars }: {
  loading: boolean
  bars: Array<{ id: string; name: string; barOffers: Array<{ id: string; name: string; price: number; hpRestore: number; alcoholDegrees: number; accuracyBuff: number; damageBuff: number; buffMinutes: number }> }>
}) {
  if (loading) return <div className="loading"><span className="spinner" />Загрузка меню…</div>

  const rows = bars.flatMap(bar => bar.barOffers
    .filter(offer => offer.alcoholDegrees > 0)
    .map(offer => ({ bar, offer })))

  if (rows.length === 0) {
    return <p className="gshop-empty">Ничего не выставлено. Бары варят из фермерского сырья — если пусто, значит его не подвезли.</p>
  }

  return (
    <>
      <p className="gshop-note">
        Еду и напитки продают бары, а не государство. Здесь витрина с ценами — заказать можно <Link to="/bars">в барах</Link>.
      </p>
      <section className="gshop-grid">
        {rows.map(({ bar, offer }) => (
          <article key={offer.id} className="gshop-card gshop-card--bar">
            <div className="gshop-card-body">
              <span className="gshop-bar-name">{bar.name}</span>
              <h3>{offer.name}</h3>
              <ul className="gshop-bonuses">
                {offer.hpRestore > 0 && <li>Восстановит: +{offer.hpRestore} HP</li>}
                {offer.alcoholDegrees > 0 && <li>Градус: {offer.alcoholDegrees}°</li>}
                {offer.accuracyBuff > 0 && <li>Точность: +{offer.accuracyBuff}</li>}
                {offer.damageBuff > 0 && <li>Урон: +{Math.round(offer.damageBuff * 100)}%</li>}
                {offer.buffMinutes > 0 && <li>Действует: {offer.buffMinutes} мин</li>}
              </ul>
            </div>
            <div className="gshop-card-actions">
              <b>{money(offer.price)} руб.</b>
              <Link className="btn" to="/bars">В бар</Link>
            </div>
          </article>
        ))}
      </section>
    </>
  )
}
