// =============================================================
// Тематические смайлы чата (правка заказчика 21.10). В тексте сообщения
// смайл хранится кодом «:mobila:» — сервер и старые клиенты видят обычный
// текст, а лента подставляет картинку. Рисунки — tools/art/smiles.cjs.
// =============================================================
import type { ReactNode } from 'react'

const FILES = import.meta.glob('../assets/smiles/*.svg', { eager: true, query: '?url', import: 'default' }) as Record<string, string>
const url = (code: string) => FILES[`../assets/smiles/${code}.svg`]
/** Адрес картинки смайла — для поля ввода, где смайлы стоят картинками. */
export const smileUrl = (code: string): string | undefined => url(code)

/** Группы во вкладках выбора смайлов (29.11). */
export type SmileGroup = 'face' | 'sign' | 'era' | 'street'
export const SMILE_GROUPS: { id: SmileGroup; name: string; icon: string }[] = [
  { id: 'face', name: 'Лица', icon: 'ulybka' },
  { id: 'sign', name: 'Знаки', icon: 'respekt' },
  { id: 'era', name: 'Эпоха', icon: 'mobila' },
  { id: 'street', name: 'Улица', icon: 'pivo' },
]

/** Порядок внутри группы — как в окне выбора. */
const ALL_SMILES: { code: string; name: string; group: SmileGroup }[] = [
  { code: 'ulybka', name: 'Улыбка', group: 'face' },
  { code: 'podmig', name: 'Подмигнул', group: 'face' },
  { code: 'rzhaka', name: 'Ржака', group: 'face' },
  { code: 'krutoy', name: 'Крутой', group: 'face' },
  { code: 'vlyublen', name: 'Влюблён', group: 'face' },
  { code: 'hm', name: 'Хм', group: 'face' },
  { code: 'shok', name: 'Шок', group: 'face' },
  { code: 'grust', name: 'Грусть', group: 'face' },
  { code: 'zloy', name: 'Злой', group: 'face' },
  { code: 'pyany', name: 'Пьяный', group: 'face' },
  { code: 'splyu', name: 'Сплю', group: 'face' },
  { code: 'molchu', name: 'Молчу', group: 'face' },
  { code: 'bratok', name: 'Браток', group: 'face' },
  { code: 'respekt', name: 'Респект', group: 'sign' },
  { code: 'palec', name: 'Класс', group: 'sign' },
  { code: 'dizlayk', name: 'Не катит', group: 'sign' },
  { code: 'serdce', name: 'Сердце', group: 'sign' },
  { code: 'razbito', name: 'Разбитое сердце', group: 'sign' },
  { code: 'ogon', name: 'Огонь', group: 'sign' },
  { code: 'kubok', name: 'Кубок', group: 'sign' },
  { code: 'bablo', name: 'Бабло', group: 'sign' },
  { code: 'golda', name: 'Голда', group: 'sign' },
  { code: 'mobila', name: 'Мобила', group: 'era' },
  { code: 'pager', name: 'Пейджер', group: 'era' },
  { code: 'kasseta', name: 'Кассета', group: 'era' },
  { code: 'telik', name: 'Телик', group: 'era' },
  { code: 'dendy', name: 'Денди', group: 'era' },
  { code: 'tetris', name: 'Тетрис', group: 'era' },
  { code: 'vaucher', name: 'Ваучер', group: 'era' },
  { code: 'pidzhak', name: 'Малиновый пиджак', group: 'era' },
  { code: 'devyatka', name: 'Девятка', group: 'era' },
  { code: 'krossy', name: 'Кроссы', group: 'era' },
  { code: 'chasy', name: 'Часы', group: 'era' },
  { code: 'ushanka', name: 'Ушанка', group: 'era' },
  { code: 'gitara', name: 'Гитара', group: 'era' },
  { code: 'larek', name: 'Ларёк', group: 'era' },
  { code: 'zhvachka', name: 'Жвачка', group: 'era' },
  { code: 'lapsha', name: 'Лапша', group: 'era' },
  { code: 'semki', name: 'Семки', group: 'street' },
  { code: 'pivo', name: 'Пиво', group: 'street' },
  { code: 'vodka', name: 'Водка', group: 'street' },
  { code: 'podstakannik', name: 'Чай', group: 'street' },
  { code: 'sigareta', name: 'Сигарета', group: 'street' },
  { code: 'kachalka', name: 'Качалка', group: 'street' },
  { code: 'kastet', name: 'Кастет', group: 'street' },
  { code: 'babochka', name: 'Бабочка', group: 'street' },
  { code: 'stvol', name: 'Ствол', group: 'street' },
  { code: 'braslety', name: 'Браслеты', group: 'street' },
  { code: 'furazhka', name: 'Мусора', group: 'street' },
]
export const SMILES = ALL_SMILES.filter(item => url(item.code))

const BY_CODE = new Map(SMILES.map(item => [item.code, item]))
const TOKEN = /:([a-z]+):/g

export const smileToken = (code: string) => `:${code}:`

export function SmileImage({ code, className = 'smile' }: { code: string; className?: string }) {
  const item = BY_CODE.get(code)
  if (!item) return null
  return <img className={className} src={url(code)} alt={item.name} title={item.name} draggable={false} />
}

/** Текст сообщения с картинками вместо известных кодов; незнакомые остаются текстом. */
export function withSmiles(text: string): ReactNode[] {
  const out: ReactNode[] = []
  let last = 0
  for (const match of text.matchAll(TOKEN)) {
    if (!BY_CODE.has(match[1])) continue
    const at = match.index ?? 0
    if (at > last) out.push(text.slice(last, at))
    out.push(<SmileImage key={at} code={match[1]} />)
    last = at + match[0].length
  }
  if (last < text.length) out.push(text.slice(last))
  return out
}
