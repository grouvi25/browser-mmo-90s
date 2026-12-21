import { BalanceConfig } from '../../config/balance.config'
const B=BalanceConfig.economy.market
export const RUB_PER_USD = 100
export function marketPriceInRub(price: number, currency: 'RUB' | 'USD') {
  return currency === 'USD' ? price * RUB_PER_USD : price
}
/**
 * Сколько рублей на деле уходит из рук в руки: доллар по курсу обменника. Для суточного
 * предела между двумя игроками: по 100 ₽ за доллар лоты в $ пропускали впятеро больше.
 * Сбор и рамки цены считаются по-прежнему, marketPriceInRub.
 */
export function transferValueInRub(price: number, currency: 'RUB' | 'USD') {
  return currency === 'USD' ? price * BalanceConfig.economy.exchange.sellRate : price
}
export function calcListingFee(price:number):number{return Math.max(B.listingFeeMin,Math.round(price*B.listingFeeRate))}
export function calcSaleTax(price:number):number{return Math.round(price*B.saleTaxRate)}
export function calcSellerPayout(price:number):number{return price-calcSaleTax(price)}
/** Экономический опыт продавца — 2% оборота, как у любой продажи (книга «Ревизия 2»). */
export function calcMarketSellerEcoExp(price:number):number{return Math.floor(price*BalanceConfig.economicExp.turnoverRate)}
export function marketListingExpiresAt(now=new Date()):Date{return new Date(now.getTime()+B.listingDurationHours*60*60*1000)}
