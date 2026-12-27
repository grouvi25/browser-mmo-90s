// =============================================================
// Письмо о новой карте Пригорода (Дима 27.12). Вёрстка таблицами и стилями
// в строке, как у остальных писем игры: одинаково в Gmail, Яндексе и Mail.ru.
// Картинки лежат на сайте (frontend/public/mail), без них письмо тоже
// читается: у каждой есть подпись, а главное сказано текстом.
// =============================================================
const escape = (text: string) =>
  text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;')

const PAPER = '#f3e8d6'
const INK = '#2a211a'
const RED = '#9b1c1c'
const DIM = '#6b5b4a'
const LINE = '#b9a382'
const TYPE = "'Courier New', Courier, monospace"

const DISTRICTS = [
  { image: 'map-lake.jpg', name: 'Озёрный район', text: 'Причал, лодки, дом рыбака и берег, по которому можно обойти всю воду.' },
  { image: 'map-forest.jpg', name: 'Лес', text: 'Лесопилка, кордон, старая застава. Дорог мало, деревьев много.' },
  { image: 'map-prom.jpg', name: 'Промзона', text: 'Склады, разрушенный завод, нефтебаза и товарная станция.' },
]

export function mapLetter(input: { who: string; site: string; unsubscribe: string }): { subject: string; text: string; html: string } {
  const subject = 'За воротами Пригорода открылась новая карта'
  const preheader = 'Озеро, лес и промзона: 45 участков, куда можно дойти пешком.'
  const link = `${input.site}/?utm_source=email&utm_medium=letter&utm_campaign=map-2712`
  const image = (name: string) => `${input.site}/mail/${name}`

  const text = [
    `${input.who}, здравствуйте!`,
    '',
    'Раньше в Пригороде было пять участков. Теперь их 45: за воротами дачи, дальше озеро, лес и промзона, и до каждого можно дойти пешком.',
    '',
    ...DISTRICTS.map(d => `${d.name}. ${d.text}`),
    '',
    'Доски, железо и камни лежат по всей карте. Возьмите топор, кирку и рукавицы, а мешок сдавайте у ворот: по дороге его могут отобрать.',
    'В Пригород пускают со второго боевого уровня.',
    '',
    `Зайти в игру: ${link}`,
    '',
    'Письмо пришло, потому что при регистрации вы согласились получать новости игры «Кооператив» (ООО «АРТЕФАКТУМ», ИНН 5040200767).',
    `Отписаться: ${input.unsubscribe}`,
  ].join('\n')

  const districts = DISTRICTS.map(d => `
      <table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="margin:0 0 16px;"><tr>
        <td width="216" valign="top" style="width:216px;padding:0 16px 0 0;"><img src="${image(d.image)}" width="200" height="116" alt="${escape(d.name)}" style="display:block;width:200px;height:116px;border:2px solid ${INK};"></td>
        <td valign="top" style="font:15px/1.5 ${TYPE};color:${INK};"><b style="font-size:17px;">${escape(d.name)}</b><br>${escape(d.text)}</td>
      </tr></table>`).join('')

  const html = `<!doctype html>
<html lang="ru"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="color-scheme" content="light only"><title>${escape(subject)}</title>
<style>@media (max-width:480px){.k-pad{padding-left:16px!important;padding-right:16px!important}.k-side td{display:block!important;width:auto!important;padding:0 0 8px!important}.k-side img{width:100%!important;height:auto!important}}</style></head>
<body style="margin:0;padding:0;background:#d9c9ae;">
<div style="display:none;max-height:0;overflow:hidden;">${escape(preheader)}</div>
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" bgcolor="#d9c9ae" style="background:#d9c9ae;">
<tr><td align="center" style="padding:24px 8px;">
  <table role="presentation" width="100%" cellpadding="0" cellspacing="0" bgcolor="${PAPER}" style="max-width:600px;background:${PAPER};border:1px solid ${LINE};">
    <tr><td class="k-pad" style="padding:22px 26px 14px;border-bottom:3px double ${INK};font:bold 24px/1 ${TYPE};letter-spacing:4px;color:${INK};">КООПЕРАТИВ</td></tr>
    <tr><td><a href="${link}" style="text-decoration:none;"><img src="${image('map-gate.jpg')}" width="598" alt="Ворота Пригорода, гаражи и дорога" style="display:block;width:100%;height:auto;border:0;border-bottom:2px solid ${INK};"></a></td></tr>
    <tr><td class="k-pad" style="padding:24px 26px 4px;font:16px/1.55 ${TYPE};color:${INK};">
      <h1 style="margin:0 0 16px;font:bold 25px/1.25 ${TYPE};color:${RED};">За воротами открылась новая карта</h1>
      <p style="margin:0 0 14px;">${escape(input.who)}, здравствуйте!</p>
      <p style="margin:0 0 22px;">Раньше в Пригороде было пять участков. Теперь их 45: за воротами дачи, дальше озеро, лес и промзона, и до каждого можно дойти пешком.</p>
    </td></tr>
    <tr><td class="k-pad k-side" style="padding:0 26px 4px;">${districts}
    </td></tr>
    <tr><td class="k-pad" style="padding:6px 26px 26px;font:16px/1.55 ${TYPE};color:${INK};">
      <p style="margin:0 0 14px;">Доски, железо и камни лежат по всей карте. Возьмите топор, кирку и рукавицы, а мешок сдавайте у ворот: по дороге его могут отобрать.</p>
      <p style="margin:0 0 22px;">В Пригород пускают со второго боевого уровня.</p>
      <table role="presentation" cellpadding="0" cellspacing="0" align="center" style="margin:0 auto;"><tr><td bgcolor="${RED}" style="background:${RED};border:2px solid ${INK};"><a href="${link}" style="display:inline-block;padding:14px 30px;font:bold 17px/1 ${TYPE};color:#fffaf0;text-decoration:none;">Зайти в игру</a></td></tr></table>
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
