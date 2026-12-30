// =============================================================
// Рынок (правка заказчика 21.10).
//
// «На рынок любой игрок выставляет ТОЛЬКО ресурсы. Вещи продаёт
// профессия Торгаш: 1 лвл — за рубли, 2 лвл (за донат) — и за доллары.
// Ресурсы за доллары — добытчик 2-го уровня. У торгаша магазин с ID,
// чтобы лавку было удобно искать и рекламировать».
//   /market          — объявления: только ресурсы
//   /market/trader   — Торгаш: уровни, свой магазин, продажа вещей
//   /market/shops    — магазины торгашей: поиск по номеру и список
// =============================================================
import { Fragment, useRef, useState } from 'react'
import { Link, useNavigate, useParams } from 'react-router-dom'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { marketApi, type MarketFilters, type MarketListingView, type MarketQuote, type Currency } from '../../shared/api/market.api'
import { inventoryApi } from '../../shared/api/inventory.api'
import { resourcesApi } from '../../shared/api/resources.api'
import { instanceImage, itemHoverText } from '../../shared/lib/item-bonuses'
import { QUALITY_LABELS } from '../../shared/types/api.types'
import { ApiError } from '../../shared/api/client'

const money = (value: number, currency: Currency = 'RUB') => `${value.toLocaleString('ru')} ${currency === 'USD' ? '$' : '₽'}`
/** Курс пошлины на сервере (market.service RUB_PER_USD): доллар как 100 ₽. */
const RUB_PER_USD = 100
// Дима 16.11: выставлять бесплатно, с продажи 10% (balance.config economy.market).
const fee = (_price: number, _currency: Currency) => 0
const SALE_TAX = '10%'

function useRefresh() {
  const qc = useQueryClient()
  return () => {
    for (const key of ['market', 'inventory', 'resources', 'character']) void qc.invalidateQueries({ queryKey: [key] })
  }
}

function ListingsTable({ items, mine, onBought, onCancel, onPrice, busy }: {
  items: MarketListingView[]; mine?: boolean; busy?: boolean
  onBought?: (amount: number, remainingAmount: number) => void; onCancel?: (id: string) => void
  onPrice?: (id: string, price: number) => void
}) {
  const [open, setOpen] = useState<string | null>(null)
  return <table className="data-table"><thead><tr><th>Тип</th><th>Название</th><th>Продавец</th><th>Кол-во</th><th>За штуку</th><th>Цена</th><th>Истекает</th><th /></tr></thead>
    <tbody>{items.map(listing => {
      const count = listing.resourceAmount ?? 1
      const total = listing.finalPrice ?? listing.price
      const detail = listing.item?.detail
      return <Fragment key={listing.id}><tr>
        <td>{listing.type === 'ITEM' ? 'Вещь' : 'Ресурс'}</td>
        {/* Металлика 14.11: по названию ресурса сразу видно, откуда он и куда идёт. */}
        <td>{listing.resource
          ? <Link to={`/recipes?product=${encodeURIComponent(listing.resource.code)}`} title="Откуда берётся и куда идёт">{listing.resource.name}</Link>
          : detail
            ? <button type="button" className="market-item-name" aria-expanded={open === listing.id}
                onClick={() => setOpen(open === listing.id ? null : listing.id)}>
                {instanceImage(detail) && <img src={instanceImage(detail)} alt="" width={28} height={28} draggable={false} />}
                <span>{listing.item?.name}</span><i aria-hidden="true">{open === listing.id ? '▴' : '▾'}</i>
              </button>
            : listing.item?.name ?? 'Неизвестно'}</td>
        <td><Link to={listing.sellerUrl}>{listing.sellerNickname}</Link></td>
        <td>{count}</td>
        <td>{count > 1 ? money(Math.round(total / count * 100) / 100, listing.currency) : '—'}</td>
        <td>{money(total, listing.currency)}</td>
        <td>{new Date(listing.expiresAt).toLocaleString('ru')}</td>
        <td>{mine
          ? <span className="market-row-actions">
              {onPrice && <PriceEditor listing={listing} busy={busy} onSave={price => onPrice(listing.id, price)} />}
              <button className="btn btn-sm" disabled={busy} onClick={() => onCancel?.(listing.id)}>Снять</button>
            </span>
          : onBought && <PurchaseEditor listing={listing} onBought={onBought} />}</td>
      </tr>
      {detail && open === listing.id && <tr className="market-item-row"><td colSpan={8}><ListingItemCard item={detail} /></td></tr>}
      </Fragment>
    })}</tbody>
  </table>
}

function PurchaseEditor({ listing, onBought }: {
  listing: MarketListingView; onBought: (amount: number, remainingAmount: number) => void
}) {
  const count = listing.resourceAmount ?? 1
  const [open, setOpen] = useState(false)
  const [amount, setAmount] = useState(count)
  const attempted = useRef<{ quote: MarketQuote; key: string } | null>(null)
  const goodAmount = Number.isInteger(amount) && amount >= 1 && amount <= count
  const quote = useQuery({
    queryKey: ['market', 'quote', listing.id, amount], queryFn: () => marketApi.quote(listing.id, amount),
    enabled: open && goodAmount, staleTime: 0, retry: false,
  })
  const buy = useMutation({
    mutationFn: ({ quote, key }: NonNullable<typeof attempted.current>) => marketApi.buy(listing.id, quote, key),
    onSuccess: purchase => { attempted.current = null; setOpen(false); onBought(purchase.amount, purchase.remainingAmount) },
    onError: error => {
      if (error instanceof ApiError && error.status < 500) {
        attempted.current = null
        if (error.code === 'MARKET_002' || error.code === 'MARKET_009') void quote.refetch()
      }
    },
  })
  if (!open) return <button type="button" className="btn btn-sm btn-gold" onClick={() => {
    setAmount(count); buy.reset(); setOpen(true)
  }}>Купить</button>

  const purchase = attempted.current?.quote ?? quote.data
  return <form className="market-edit" onSubmit={event => {
    event.preventDefault()
    if (buy.isPending || !purchase || (!attempted.current && (quote.isError || quote.isFetching))) return
    attempted.current ??= { quote: purchase, key: crypto.randomUUID() }
    buy.mutate(attempted.current)
  }}>
    {listing.canBuyPart && <input aria-label="Количество для покупки" type="number" min={1} max={count} step={1}
      value={amount || ''} disabled={buy.isPending || !!attempted.current} onChange={event => {
        buy.reset(); setAmount(Number(event.target.value))
      }} />}
    {purchase && <span>{money(purchase.finalPrice, purchase.currency)} за {purchase.amount} шт.</span>}
    {quote.isFetching && !attempted.current && <span role="status">Уточняем цену…</span>}
    {quote.isError && !attempted.current && <span role="alert">{quote.error.message}</span>}
    {buy.isError && <span role="alert">{attempted.current ? 'Связь прервалась. Повторите подтверждение, чтобы узнать результат.' : buy.error.message}</span>}
    <button className="btn btn-sm btn-primary" type="submit"
      disabled={!goodAmount || !purchase || buy.isPending || (!attempted.current && (quote.isError || quote.isFetching))}>
      {attempted.current && buy.isError ? 'Повторить подтверждение' : 'Подтвердить покупку'}
    </button>
    <button className="btn btn-sm" type="button" disabled={buy.isPending || !!attempted.current} onClick={() => setOpen(false)}>Отмена</button>
  </form>
}

/** Вещь в лоте подробно, как карточка Госмагазина: картинка, описание, прочность и все статы. */
function ListingItemCard({ item }: { item: NonNullable<NonNullable<MarketListingView['item']>['detail']> }) {
  const t = item.template
  const image = instanceImage(item)
  const [, ...lines] = itemHoverText(item).split(/\r?\n/)
  return <div className="market-item-card">
    {image ? <img src={image} alt="" width={72} height={72} draggable={false} /> : <span className="market-item-card__noimg" />}
    <div>
      <b className={`q-${item.quality}`}>{t.name}</b>
      {t.description && <p>{t.description}</p>}
      <p className="text-dim">Качество: {QUALITY_LABELS[item.quality] ?? item.quality}{t.levelReq > 0 ? ` · с ${t.levelReq} уровня` : ''}{item.upgradeLevel ? ` · улучшена до ${item.upgradeLevel} ур.` : ''}</p>
      <ul>{lines.map(line => <li key={line}>{line}</li>)}</ul>
    </div>
  </div>
}

/**
 * Правка цены своего лота (обращение №40). Ресурс правится ценой за штуку,
 * итог считается сам, как при выставлении. Подняли цену — доплата сбора.
 */
function PriceEditor({ listing, busy, onSave }: { listing: MarketListingView; busy?: boolean; onSave: (price: number) => void }) {
  const count = listing.resourceAmount ?? 1
  const start = Math.max(1, Math.round(listing.price / count))
  const [open, setOpen] = useState(false)
  const [unit, setUnit] = useState(start)
  const total = unit * count
  if (!open) return <button className="btn btn-sm" disabled={busy} onClick={() => { setUnit(start); setOpen(true) }}>Изменить цену</button>
  const extra = Math.max(0, fee(total, listing.currency ?? 'RUB') - (listing.listingFee ?? 0))
  return <form className="market-edit" onSubmit={e => { e.preventDefault(); if (total >= 1 && total <= 1_000_000) { onSave(total); setOpen(false) } }}>
    <input aria-label={count > 1 ? 'Новая цена за штуку' : 'Новая цена'} type="number" min={1} value={unit || ''} onChange={e => setUnit(Math.floor(Number(e.target.value)))} autoFocus />
    {(count > 1 || extra > 0) && <span>{count > 1 ? `× ${count} = ${money(total, listing.currency)}` : ''}{extra > 0 ? ` · доплата сбора ${extra} ₽` : ''}</span>}
    <button className="btn btn-sm btn-primary" type="submit" disabled={busy || !unit || total > 1_000_000 || total === listing.price}>Сохранить</button>
    <button className="btn btn-sm" type="button" onClick={() => setOpen(false)}>Отмена</button>
  </form>
}

/** Объявления: на общий рынок — только ресурсы. */
export function MarketPage() {
  const refresh = useRefresh()
  const [mine, setMine] = useState(false)
  const [price, setPrice] = useState(100)
  const [currency, setCurrency] = useState<Currency>('RUB')
  const [resourceId, setResourceId] = useState('')
  const [amount, setAmount] = useState(1)
  const [message, setMessage] = useState('')
  const [search, setSearch] = useState('')
  const [sort, setSort] = useState<MarketFilters['sort']>('NEWEST')
  const [page, setPage] = useState(1)

  const filters: MarketFilters = {
    mine, type: mine ? undefined : 'RESOURCE', page, limit: 20, sort,
    ...(search.trim().length >= 2 ? { search: search.trim() } : {}),
  }
  const listings = useQuery({ queryKey: ['market', filters], queryFn: () => marketApi.list(filters) })
  const resources = useQuery({ queryKey: ['resources'], queryFn: resourcesApi.list })
  const trader = useQuery({ queryKey: ['market', 'trader'], queryFn: marketApi.trader })

  const bought = (amount: number) => { setMessage(`Куплено: ${amount} шт.`); refresh() }
  const cancel = useMutation({ mutationFn: marketApi.cancel, onSuccess: () => { setMessage('Объявление снято'); refresh() }, onError: (e: Error) => setMessage(e.message) })
  const reprice = useMutation({ mutationFn: (v: { id: string; price: number }) => marketApi.updatePrice(v.id, v.price), onSuccess: r => { setMessage(r.feeCharged ? `Цена изменена, доплата сбора ${r.feeCharged} ₽` : 'Цена изменена'); refresh() }, onError: (e: Error) => setMessage(e.message) })
  // Цену вводят за штуку, итог считается сам (обращение №40). На сервер уходит итог, как и раньше.
  const total = price * amount
  const bounds = useQuery({ queryKey: ['market', 'bounds', resourceId], queryFn: () => marketApi.priceBounds(resourceId), enabled: !!resourceId, staleTime: 5 * 60_000 }).data?.bounds ?? null
  // Пределы в рублях; лот в долларах сравнивается по курсу пошлины.
  const unitRub = currency === 'USD' ? price * RUB_PER_USD : price
  const outOfBounds = !!bounds && !!price && (unitRub < bounds.min || unitRub > bounds.max)
  const create = useMutation({
    mutationFn: () => marketApi.createResource(resourceId, amount, total, currency),
    onSuccess: () => { setMessage(`Выставлено. С продажи налог ${SALE_TAX}`); refresh() },
    onError: (e: Error) => setMessage(e.message),
  })
  const totalPages = Math.max(1, listings.data?.totalPages ?? 1)
  const usd = trader.data?.canSellResourcesForUsd

  return <div>
    {message && <div className="alert mb8" role="status">{message}</div>}
    <div className="panel">
      <div className="panel-header"><span className="panel-title">Выставить ресурс</span></div>
      <div className="panel-body market-form">
        {/* Monnarhh 15.11: подписи над полями — где количество, где цена. */}
        <label className="market-field"><span>Ресурс</span>
          <select value={resourceId} onChange={e => setResourceId(e.target.value)}>
            <option value="">Выберите ресурс</option>
            {resources.data?.items?.filter(stack => stack.availableAmount > 0).map(stack => <option key={stack.template.id} value={stack.template.id}>{stack.template.name} ({stack.availableAmount})</option>)}
          </select></label>
        <label className="market-field"><span>Количество</span>
          <input type="number" min={1} value={amount || ''} onChange={e => setAmount(Number(e.target.value))} /></label>
        <label className="market-field"><span>Цена за штуку{bounds ? ` (${bounds.min}–${bounds.max} ₽)` : ''}</span>
          <input type="number" min={1} value={price || ''} aria-invalid={outOfBounds || undefined} onChange={e => setPrice(Math.floor(Number(e.target.value)))} /></label>
        <label className="market-field"><span>Валюта</span>
          <select value={currency} onChange={e => setCurrency(e.target.value as Currency)}>
            <option value="RUB">₽</option>
            <option value="USD" disabled={!usd}>${usd ? '' : ' — добытчик 2-го уровня'}</option>
          </select></label>
        <span>Итого {money(total, currency)} · налог с продажи {SALE_TAX}{total > 1_000_000 ? ' · больше 1 000 000 нельзя' : ''}</span>
        <button className="btn btn-primary" disabled={create.isPending || !resourceId || !amount || !price || total > 1_000_000 || outOfBounds}
          title={outOfBounds && bounds ? `Цена за штуку от ${bounds.min} до ${bounds.max} ₽` : undefined} onClick={() => create.mutate()}>Выставить</button>
      </div>
      <p className="text-dim market-note">На общий рынок — только ресурсы. Вещи продаёт <Link to="/market/trader">Торгаш</Link> в своём магазине.</p>
    </div>

    <div className="panel mb8">
      <div className="panel-body market-form">
        <input aria-label="Поиск на рынке" placeholder="Название или код" value={search} onChange={e => { setSearch(e.target.value); setPage(1) }} />
        <select aria-label="Сортировка рынка" value={sort} onChange={e => { setSort(e.target.value as MarketFilters['sort']); setPage(1) }}>
          <option value="NEWEST">Сначала новые</option><option value="PRICE_ASC">Сначала дешёвые</option><option value="PRICE_DESC">Сначала дорогие</option>
        </select>
        <button className={`btn ${!mine ? 'btn-primary' : ''}`} onClick={() => { setMine(false); setPage(1) }}>Рынок</button>
        <button className={`btn ${mine ? 'btn-primary' : ''}`} onClick={() => { setMine(true); setPage(1) }}>Мои объявления</button>
      </div>
    </div>

    <div className="panel"><div className="panel-body">
      <ListingsTable items={listings.data?.items ?? []} mine={mine} busy={cancel.isPending || reprice.isPending}
        onBought={bought} onCancel={id => cancel.mutate(id)} onPrice={(id, p) => reprice.mutate({ id, price: p })} />
      {!listings.data?.items?.length && <div className="text-dim">Подходящих объявлений нет.</div>}
      <div className="market-pages">
        <button className="btn btn-sm" disabled={page <= 1} onClick={() => setPage(v => v - 1)}>Назад</button>
        <span>Страница {page} из {totalPages}, всего {listings.data?.total ?? 0}</span>
        <button className="btn btn-sm" disabled={page >= totalPages} onClick={() => setPage(v => v + 1)}>Далее</button>
      </div>
    </div></div>
  </div>
}

/** Торгаш: уровни профессии, свой магазин, продажа вещей. */
export function TraderPage() {
  const refresh = useRefresh()
  const [message, setMessage] = useState('')
  const [itemId, setItemId] = useState('')
  const [price, setPrice] = useState(100)
  const [currency, setCurrency] = useState<Currency>('RUB')
  const trader = useQuery({ queryKey: ['market', 'trader'], queryFn: marketApi.trader })
  const inventory = useQuery({ queryKey: ['inventory'], queryFn: inventoryApi.getItems })
  const mine = useQuery({ queryKey: ['market', 'mine-items'], queryFn: () => marketApi.list({ mine: true, type: 'ITEM', limit: 50 }) })
  const level = useMutation({ mutationFn: marketApi.buyTraderLevel, onSuccess: r => { setMessage(`Готово: Торгаш ${r.traderLevel}-го уровня, магазин №${r.shopNumber}`); refresh() }, onError: (e: Error) => setMessage(e.message) })
  const create = useMutation({ mutationFn: () => marketApi.createItem(itemId, price, currency), onSuccess: () => { setMessage('Вещь выставлена в вашем магазине'); setItemId(''); refresh() }, onError: (e: Error) => setMessage(e.message) })
  const cancel = useMutation({ mutationFn: marketApi.cancel, onSuccess: () => { setMessage('Снято с продажи'); refresh() }, onError: (e: Error) => setMessage(e.message) })
  const reprice = useMutation({ mutationFn: (v: { id: string; price: number }) => marketApi.updatePrice(v.id, v.price), onSuccess: r => { setMessage(r.feeCharged ? `Цена изменена, доплата сбора ${r.feeCharged} ₽` : 'Цена изменена'); refresh() }, onError: (e: Error) => setMessage(e.message) })
  const t = trader.data

  return <div>
    {message && <div className="alert mb8" role="status">{message}</div>}
    <div className="panel">
      <div className="panel-header"><span className="panel-title">Профессия «Торгаш»</span></div>
      <div className="panel-body">
        {!t ? <p>Загрузка…</p> : <>
          <p>Уровень: <b>{t.traderLevel || 'нет'}</b>{t.shopNumber ? <> · ваш магазин <b>№{t.shopNumber}</b> — номер для рекламы</> : null}</p>
          <ul className="market-levels">
            <li><b>1-й уровень</b> — продажа вещей за рубли, свой магазин с номером. {money(t.prices.level1PriceRub)}
              {t.traderLevel < 1 && <button className="btn btn-primary btn-sm" disabled={level.isPending} onClick={() => level.mutate(1)}>Купить</button>}</li>
            <li><b>2-й уровень</b> — продажа и за доллары. {money(t.prices.level2PriceUsd, 'USD')}
              {t.traderLevel === 1 && <button className="btn btn-primary btn-sm" disabled={level.isPending} onClick={() => level.mutate(2)}>Купить</button>}</li>
          </ul>
          <p className="text-dim">Налог с продажи берётся везде — и в рублях, и в долларах.</p>
        </>}
      </div>
    </div>

    {t && t.traderLevel > 0 && <>
      <div className="panel">
        <div className="panel-header"><span className="panel-title">Выставить вещь в магазине №{t.shopNumber}</span></div>
        <div className="panel-body market-form">
          <label className="market-field"><span>Вещь</span>
            <select value={itemId} onChange={e => setItemId(e.target.value)}>
              <option value="">Выберите вещь</option>
              {inventory.data?.filter(item => !item.isEquipped && !item.expiresAt && item.status === 'NORMAL').map(item => <option key={item.id} value={item.id}>{item.template.name}</option>)}
            </select></label>
          <label className="market-field"><span>Цена</span>
            <input type="number" min={1} max={1_000_000} value={price || ''} onChange={e => setPrice(Number(e.target.value))} /></label>
          <label className="market-field"><span>Валюта</span>
            <select value={currency} onChange={e => setCurrency(e.target.value as Currency)}>
              <option value="RUB">₽</option><option value="USD" disabled={t.traderLevel < 2}>${t.traderLevel < 2 ? ' — 2-й уровень' : ''}</option>
            </select></label>
          <span>Налог с продажи {SALE_TAX}</span>
          <button className="btn btn-primary" disabled={create.isPending || !itemId || !price} onClick={() => create.mutate()}>Выставить</button>
        </div>
      </div>
      <div className="panel"><div className="panel-body">
        <ListingsTable items={mine.data?.items ?? []} mine busy={cancel.isPending || reprice.isPending} onCancel={id => cancel.mutate(id)} onPrice={(id, p) => reprice.mutate({ id, price: p })} />
        {!mine.data?.items?.length && <div className="text-dim">В магазине пока пусто.</div>}
      </div></div>
    </>}
  </div>
}

/** Магазины торгашей: поиск по номеру и общий список. */
export function ShopsPage() {
  const navigate = useNavigate()
  const [number, setNumber] = useState('')
  const shops = useQuery({ queryKey: ['market', 'shops'], queryFn: marketApi.shops })
  return <div>
    <form className="panel-body market-form" onSubmit={e => { e.preventDefault(); if (number.trim()) navigate(`/market/shops/${number.trim()}`) }}>
      <input aria-label="Номер магазина" inputMode="numeric" placeholder="Номер магазина, например 1001" value={number} onChange={e => setNumber(e.target.value.replace(/\D/g, ''))} />
      <button className="btn btn-primary" type="submit" disabled={!number}>Найти</button>
    </form>
    <div className="panel"><div className="panel-body">
      <table className="data-table"><thead><tr><th>№</th><th>Торгаш</th><th>Уровень</th><th>Лотов</th><th /></tr></thead>
        <tbody>{shops.data?.items.map(shop => <tr key={shop.id}>
          <td>{shop.shopNumber}</td><td>{shop.nickname}</td><td>{shop.traderLevel}</td><td>{shop.listings}</td>
          <td><Link className="btn btn-sm" to={`/market/shops/${shop.shopNumber}`}>Открыть</Link></td>
        </tr>)}</tbody>
      </table>
      {shops.data && !shops.data.items.length && <div className="text-dim">Торгашей пока нет.</div>}
    </div></div>
  </div>
}

export function ShopPage() {
  const { number = '' } = useParams()
  const refresh = useRefresh()
  const [message, setMessage] = useState('')
  const shop = useQuery({ queryKey: ['market', 'shop', number], queryFn: () => marketApi.shop(Number(number)), retry: false })
  const bought = (amount: number) => { setMessage(`Куплено: ${amount} шт.`); refresh() }
  return <div>
    {message && <div className="alert mb8" role="status">{message}</div>}
    {shop.isError && <p role="alert">Магазина №{number} нет. <Link to="/market/shops">К списку магазинов</Link></p>}
    {shop.data && <>
      <h2>Магазин №{shop.data.owner.shopNumber} · {shop.data.owner.nickname} <small className="text-dim">Торгаш {shop.data.owner.traderLevel}-го уровня</small></h2>
      <ListingsTable items={shop.data.listings.items} onBought={bought} />
      {!shop.data.listings.items.length && <div className="text-dim">В магазине пока пусто.</div>}
    </>}
  </div>
}
