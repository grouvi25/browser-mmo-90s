// =============================================================
// Письмо игрокам (Дима 27.12): новая карта Пригорода, свалка, билетик дня и
// бонус 50 $ за слово «Бонус». Вёрстка таблицами и стилями в строке, как у
// остальных писем игры: одинаково в Gmail, Яндексе и Mail.ru.
// Скриншоты лежат на сайте (frontend/public/mail), без них письмо тоже
// читается: у каждого есть подпись, а главное сказано текстом.
//
// Числа берём из BalanceConfig: поменяют в игре — поменяются и в письме.
// Бонус выдаёт администратор руками (админка, карточка игрока).
// =============================================================
import { BalanceConfig } from '../../config/balance.config'

const escape = (text: string) =>
  text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;')

const PAPER = '#f3e8d6'
const INK = '#2a211a'
const RED = '#9b1c1c'
const DIM = '#6b5b4a'
const LINE = '#b9a382'
const TYPE = "'Courier New', Courier, monospace"

/** Бонус вернувшимся: сумма, слово и где его написать. */
export const LETTER_BONUS = { dollars: 50, word: 'Бонус' }

const rub = (value: number) => `${value.toLocaleString('ru-RU').replace(/\s/g, ' ')} ₽`

function facts() {
  const { prizes } = BalanceConfig.dailyTicket
  const top = (kind: string) => Math.max(0, ...prizes.filter(p => p.kind === kind && p.weight > 0).map(p => p.amount))
  const streak = [...BalanceConfig.dump.streakRewards].sort((a, b) => a.days - b.days)[0]
  return {
    bonus: `Зайдите в игру, откройте «Поддержку» и напишите слово «${LETTER_BONUS.word}». Администратор зачислит вам ${LETTER_BONUS.dollars} игровых долларов. Бонус даём один раз на игрока.`,
    outskirts: `Раньше в Пригороде было пять участков, теперь их 45: дачи, озеро, лес и промзона. По всей карте лежат доски, железо и камни. Мешок сдавайте у ворот, по дороге его могут отобрать. Пускают со ${BalanceConfig.outskirts.minLevel === 2 ? 'второго' : `${BalanceConfig.outskirts.minLevel}-го`} боевого уровня.`,
    daily: 'Раскопки на свалке и билетик выдаются заново каждые сутки. Не зашли сегодня, и сегодняшние пропали, а серия на свалке началась сначала.',
    dump: `${BalanceConfig.dump.digsPerDay} раскопок в день, сырьё сразу на склад. Изредка попадается сломанное оружие или броня, их можно починить. Выбираете все раскопки ${streak.days} дней подряд, получаете ${rub(streak.rub)}.`,
    ticket: `Каждый день один бесплатный. Внутри до ${rub(top('RUB'))}, до ${top('USD')} $ или дни подписки. Шансы написаны прямо на экране.`,
    battles: 'На первом уровне уличный бот ждёт вашего хода и не бьёт, пока вы думаете. После боя с ним здоровье снова полное, а опыта за победу вдвое больше.',
  }
}

export function mapLetter(input: { who: string; site: string; unsubscribe: string }): { subject: string; text: string; html: string } {
  const f = facts()
  const subject = `Новая карта Пригорода и ${LETTER_BONUS.dollars} игровых долларов для вас`
  const preheader = `Напишите в игре слово «${LETTER_BONUS.word}», а потом загляните в лес, на озеро и на свалку.`
  const link = `${input.site}/?utm_source=email&utm_medium=letter&utm_campaign=map-2712`
  const image = (name: string) => `${input.site}/mail/${name}`
  const intro = 'В «Кооперативе» прибавилось мест, и теперь есть за чем заходить каждый день.'

  const text = [
    `${input.who}, здравствуйте!`,
    '',
    intro,
    '',
    `${LETTER_BONUS.dollars} ИГРОВЫХ ДОЛЛАРОВ`,
    f.bonus,
    '',
    'ПРИГОРОД',
    f.outskirts,
    '',
    'ЗАХОДИТЕ КАЖДЫЙ ДЕНЬ',
    f.daily,
    '',
    'СВАЛКА',
    f.dump,
    '',
    'БИЛЕТИК ДНЯ',
    f.ticket,
    '',
    'ПЕРВЫЕ БОИ СТАЛИ ПРОЩЕ',
    f.battles,
    '',
    `Зайти в игру: ${link}`,
    '',
    'Письмо пришло, потому что при регистрации вы согласились получать новости игры «Кооператив» (ООО «АРТЕФАКТУМ», ИНН 5040200767).',
    `Отписаться: ${input.unsubscribe}`,
  ].join('\n')

  const button = `<table role="presentation" cellpadding="0" cellspacing="0" align="center" style="margin:0 auto;"><tr><td bgcolor="${RED}" style="background:${RED};border:2px solid ${INK};"><a href="${link}" style="display:inline-block;padding:14px 30px;font:bold 17px/1 ${TYPE};color:#fffaf0;text-decoration:none;">Зайти в игру</a></td></tr></table>`
  const heading = (title: string) => `<h2 style="margin:0 0 8px;font:bold 20px/1.25 ${TYPE};color:${INK};">${escape(title)}</h2>`
  const wide = (name: string, alt: string) => `<a href="${link}" style="text-decoration:none;"><img src="${image(name)}" width="544" alt="${escape(alt)}" style="display:block;width:100%;height:auto;border:2px solid ${INK};box-sizing:border-box;"></a>`

  const html = `<!doctype html>
<html lang="ru"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="color-scheme" content="light only"><title>${escape(subject)}</title>
<style>@media (max-width:480px){.k-pad{padding-left:16px!important;padding-right:16px!important}.k-side td{display:block!important;width:auto!important;padding:0 0 10px!important}.k-side img{width:100%!important;height:auto!important}}</style></head>
<body style="margin:0;padding:0;background:#d9c9ae;">
<div style="display:none;max-height:0;overflow:hidden;">${escape(preheader)}</div>
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" bgcolor="#d9c9ae" style="background:#d9c9ae;">
<tr><td align="center" style="padding:24px 8px;">
  <table role="presentation" width="100%" cellpadding="0" cellspacing="0" bgcolor="${PAPER}" style="max-width:600px;background:${PAPER};border:1px solid ${LINE};">
    <tr><td class="k-pad" style="padding:22px 26px 14px;border-bottom:3px double ${INK};font:bold 24px/1 ${TYPE};letter-spacing:4px;color:${INK};">КООПЕРАТИВ</td></tr>
    <tr><td class="k-pad" style="padding:24px 26px 0;font:16px/1.55 ${TYPE};color:${INK};">
      <p style="margin:0 0 10px;">${escape(input.who)}, здравствуйте!</p>
      <p style="margin:0 0 20px;">${escape(intro)}</p>
      <table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="margin:0 0 30px;border:2px solid ${INK};"><tr><td bgcolor="#fbf4e6" style="padding:20px 18px 22px;background:#fbf4e6;font:16px/1.55 ${TYPE};color:${INK};">
        <h1 style="margin:0 0 10px;font:bold 25px/1.25 ${TYPE};color:${RED};">${LETTER_BONUS.dollars} игровых долларов вам на счёт</h1>
        <p style="margin:0 0 18px;">${escape(f.bonus)}</p>
        ${button}
      </td></tr></table>
    </td></tr>
    <tr><td class="k-pad" style="padding:0 26px 28px;font:16px/1.55 ${TYPE};color:${INK};">
      ${heading('Пригород: карта стала больше')}
      <p style="margin:0 0 14px;">${escape(f.outskirts)}</p>
      ${wide('news-forest.jpg', 'Лесопилка в новом Пригороде')}
      <table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="margin:8px 0 0;"><tr>
        <td width="50%" style="padding:0 4px 0 0;"><img src="${image('news-lake.jpg')}" width="268" alt="Причал в Озёрном районе" style="display:block;width:100%;height:auto;border:2px solid ${INK};box-sizing:border-box;"></td>
        <td width="50%" style="padding:0 0 0 4px;"><img src="${image('news-gate.jpg')}" width="268" alt="Ворота и гаражи" style="display:block;width:100%;height:auto;border:2px solid ${INK};box-sizing:border-box;"></td>
      </tr></table>
    </td></tr>
    <tr><td class="k-pad" style="padding:0 26px 28px;font:16px/1.55 ${TYPE};color:${INK};">
      <h2 style="margin:0 0 8px;padding:22px 0 0;border-top:3px double ${INK};font:bold 22px/1.25 ${TYPE};color:${RED};">Заходите каждый день</h2>
      <p style="margin:0 0 22px;">${escape(f.daily)}</p>
      ${heading('Свалка')}
      <p style="margin:0 0 14px;">${escape(f.dump)}</p>
      ${wide('news-dump.jpg', 'Свалка: кучи, в которых можно рыться')}
    </td></tr>
    <tr><td class="k-pad k-side" style="padding:0 26px 24px;">
      <table role="presentation" width="100%" cellpadding="0" cellspacing="0"><tr>
        <td width="256" valign="top" style="width:256px;padding:4px 18px 0 0;"><img src="${image('news-ticket.jpg')}" width="238" alt="Билетик дня" style="display:block;width:238px;height:auto;"></td>
        <td valign="top" style="font:16px/1.55 ${TYPE};color:${INK};">${heading('Билетик дня')}${escape(f.ticket)}</td>
      </tr></table>
    </td></tr>
    <tr><td class="k-pad" style="padding:0 26px 28px;font:16px/1.55 ${TYPE};color:${INK};">
      ${heading('Первые бои стали проще')}
      <p style="margin:0 0 22px;">${escape(f.battles)}</p>
      ${button}
    </td></tr>
    <tr><td class="k-pad" style="padding:14px 26px 20px;border-top:1px dashed ${LINE};font:12px/1.5 ${TYPE};color:${DIM};">
      Письмо пришло, потому что при регистрации вы согласились получать новости игры «Кооператив» (ООО «АРТЕФАКТУМ», ИНН 5040200767).<br>
      <a href="${escape(input.unsubscribe)}" style="color:${DIM};text-decoration:underline;">Отписаться от писем</a>
    </td></tr>
  </table>
</td></tr>
</table>
</body></html>`
  return { subject, text, html }
}
