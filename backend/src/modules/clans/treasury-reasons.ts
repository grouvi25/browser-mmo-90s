// Причины движений общака для игрока. Свои траты и реанимацию игра пишет
// сразу текстом, остальное — кодом; незнакомый код не показываем как есть.
const TITLES: Record<string, string> = {
  DEPOSIT: 'Взнос',
  MAINTENANCE: 'Содержание бригады',
  HOUSE_REPAIR: 'Ремонт дома бригады',
  TERRITORY_MARKET_SHARE: 'Доля от сделок рынка',
  TERRITORY_CLAIM_FEE: 'Заявка на район',
  TERRITORY_CLAIM_REFUND: 'Возврат за заявку на район',
  OBJECT_TOP_UP: 'Пополнение счёта объекта',
  OBJECT_WITHDRAW: 'Снято со счёта объекта',
  OBJECT_TRANSFERRED: 'Передача объекта бригаде',
  OBJECT_ROBBERY: 'Ограбление объекта',
}

export function treasuryReasonTitle(reason: string): string {
  return TITLES[reason] ?? (/^[A-Z][A-Z0-9_]+$/.test(reason) ? 'Другое' : reason)
}
