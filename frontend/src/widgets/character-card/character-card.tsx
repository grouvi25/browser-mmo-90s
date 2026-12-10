// =============================================================
// Левая карточка «личное дело» на главном экране.
// Всё кликабельно: вкладки, портрет, слоты снаряжения и зоны тела.
// Данные — настоящие, из /api/characters/me и /api/inventory.
//
// Второй режим — чужой профиль. Карточке отдают готовые данные
// (`profile`), и она перестаёт ходить в свои запросы: так тот же
// рисунок на псд-бумаге показывает противника на экране боя, а не
// только владельца аккаунта. В этом режиме карточка только
// показывает: вкладок, переходов и выбора зон нет, потому что о
// чужом персонаже мы знаем лишь то, что отдаёт боевой профиль.
// =============================================================
import { useMemo, useState } from 'react'
import { useNavigate } from 'react-router-dom'
import { openProfile } from '../../shared/lib/profile-link'
import { useQuery } from '@tanstack/react-query'

import { charactersApi } from '../../shared/api/characters.api'
import { inventoryApi } from '../../shared/api/inventory.api'
import { MENU, ZONE_ARMOR_SLOTS } from '../../shared/lib/layout-map'
/** Слоты, которые закрывают свою зону тела (BODY_ARMOR_SLOTS в zones.ts); остальное — поровну на все. */
const BODY_SLOTS = new Set(['HEAD', 'CHEST', 'BACK', 'BELT', 'RIGHT_HAND', 'GLOVES', 'HANDS', 'LEGS', 'FEET'])
import { FitText, Layer } from '../../shared/lib/stage'
import { Sprite, SpriteButton, SPRITES } from '../../shared/ui/sprite'
import type { ItemInstance } from '../../shared/types/api.types'
import { WEAPON_TYPE_LABELS } from '../../shared/types/api.types'
import { itemImage } from '../../shared/assets/shop/shop-images'
import { MASTERY_LABELS, instanceImage, itemHoverText } from '../../shared/lib/item-bonuses'
import { formatArmor } from '../../shared/lib/combat-hp'
import { IntoxicationBadge } from '../intoxication-badge/intoxication-badge'
import { dogTitle } from '../../shared/lib/dog'
import { dogImage } from '../../shared/assets/dogs/dog-images'

const C = MENU.card
/** Ник с рейтингом: правый край черты под ником, дальше кончается бумага. */
const NICK_WITH_RATING_W = 170

type CardTab = 'overview' | 'gear' | 'person'

/** Шесть боевых зон: у ног, как и у рук, левая и правая — разные цели. */
const ZONE_KEYS = ['HEAD', 'CHEST', 'LEFT_ARM', 'RIGHT_ARM', 'LEFT_LEG', 'RIGHT_LEG'] as const
type ZoneKey = (typeof ZONE_KEYS)[number]

const ZONE_LABELS: Record<ZoneKey, string> = {
  HEAD: 'Голова', CHEST: 'Корпус', LEFT_ARM: 'Левая рука',
  RIGHT_ARM: 'Правая рука', LEFT_LEG: 'Левая нога', RIGHT_LEG: 'Правая нога',
}

/** Художка есть только на автомат и биту — выбираем по типу оружия. */
function weaponSprite(item: ItemInstance | undefined): string {
  if (!item) return 'item-ak'
  const t = item.template.weaponType
  if (t && ['PISTOL', 'SHOTGUN', 'SMG', 'RIFLE', 'SNIPER', 'HEAVY'].includes(t)) return 'item-ak'
  return 'item-bat'
}

/** Характеристики во вкладке карточки — в порядке «Апехи» (правка 26.10). */
const CARD_STATS: [key: 'str' | 'agi' | 'rea' | 'agr' | 'luck' | 'end' | 'acc' | 'aluck', label: string][] = [
  ['str', 'Сила'], ['agi', 'Ловкость'], ['rea', 'Реакция'], ['agr', 'Агрессия'],
  ['luck', 'Фарт'], ['end', 'Выносливость'], ['aluck', 'Антифарт'],
]
const CARD_CHARMS: [key: 'antiDodge' | 'antiLuck' | 'antiCrit' | 'antiCounter', label: string][] = [
  ['antiDodge', 'Оберег уворота'], ['antiLuck', 'Оберег удачи'], ['antiCrit', 'Оберег крита'], ['antiCounter', 'Оберег ответа'],
]
const pctText = (share: number) => `${Math.round(share * 1000) / 10}%`

type MeCharacter = Awaited<ReturnType<typeof charactersApi.getMe>>

/** Обращение №119: экономический уровень с опытом и полоской до следующего, как у боевого. */
function EconomicProgress({ char }: { char?: MeCharacter }) {
  const eco = char?.economy
  if (!eco) return null
  const next = eco.economicNextLevelExp ?? null
  const from = eco.economicLevelExp ?? 0
  const share = next != null && next > from ? Math.min(1, Math.max(0, (eco.economicExp - from) / (next - from))) : 1
  return <>
    <div className="card-list__kv"><span>Экон. уровень</span><b>{eco.economicLevel}</b></div>
    <div className="card-list__kv"><span>Экон. опыт</span>
      <b>{eco.economicExp.toLocaleString('ru')}{next != null ? ` из ${next.toLocaleString('ru')}` : ''}</b></div>
    <div className="dog-exp" role="progressbar" aria-label="Экономический опыт до следующего уровня"
      aria-valuemin={0} aria-valuemax={100} aria-valuenow={Math.round(share * 100)}>
      <i style={{ width: `${Math.round(share * 100)}%` }} />
      <span>{next != null ? `до ${eco.economicLevel + 1}-го: ${Math.max(0, next - eco.economicExp).toLocaleString('ru')}` : 'максимальный уровень'}</span>
    </div>
  </>
}

/** №128: производственный уровень с полоской, как экономический. */
function ProductionProgress({ char }: { char?: MeCharacter }) {
  const eco = char?.economy
  if (!eco) return null
  const next = eco.productionNextLevelExp ?? null
  const from = eco.productionLevelExp ?? 0
  const share = next != null && next > from ? Math.min(1, Math.max(0, (eco.productionExp - from) / (next - from))) : 1
  return <>
    <div className="card-list__kv"><span>Произв. уровень</span><b>{eco.productionLevel}</b></div>
    <div className="card-list__kv"><span>Произв. опыт</span>
      <b>{eco.productionExp.toLocaleString('ru')}{next != null ? ` из ${next.toLocaleString('ru')}` : ''}</b></div>
    <div className="dog-exp" role="progressbar" aria-label="Производственный опыт до следующего уровня"
      aria-valuemin={0} aria-valuemax={100} aria-valuenow={Math.round(share * 100)}>
      <i style={{ width: `${Math.round(share * 100)}%` }} />
      <span>{next != null ? `до ${eco.productionLevel + 1}-го: ${Math.max(0, next - eco.productionExp).toLocaleString('ru')}` : 'максимальный уровень'}</span>
    </div>
  </>
}

/** Характеристики с прибавками от надетого, владение оружием, мастерства и обереги.
 *  Одни и те же строки — во вкладке карточки на большом экране и в досье на
 *  телефоне (обращение №86: на телефоне карточки нет, обереги было не увидеть). */
export function CharacterStatRows({ char }: { char: MeCharacter | undefined }) {
  return (
    <>
      <div className="card-list__title">Характеристики</div>
      {CARD_STATS.map(([key, label]) => {
        const base = char?.stats?.[key] ?? 0
        const plus = char?.gear?.stats[key] ?? 0
        return <div key={key} className="card-list__kv"><span>{label}</span>
          <b>{base + plus}{plus !== 0 && <small className="card-list__gain"> ({plus > 0 ? '+' : '−'}{Math.abs(plus)})</small>}</b></div>
      })}
      {(char?.weaponSkills ?? []).filter(s => s.skillLevel > 0).map(s => (
        <div key={s.id} className="card-list__kv"><span>{WEAPON_TYPE_LABELS[s.weaponType] ?? s.weaponType}</span><b>ур. {s.skillLevel}</b></div>
      ))}
      {MASTERY_LABELS.filter(([key]) => (char?.gear?.mastery?.[key] ?? 0) > 0).map(([key, label]) => (
        <div key={`mastery-${key}`} className="card-list__kv"><span>{label}</span><b>{pctText(char!.gear!.mastery![key])}</b></div>
      ))}
      {MASTERY_LABELS.filter(([key]) => (char?.gear?.minusMastery?.[key] ?? 0) > 0).map(([key, label]) => (
        <div key={`minus-mastery-${key}`} className="card-list__kv"><span>{label} противника</span><b>−{pctText(char!.gear!.minusMastery![key])}</b></div>
      ))}
      {CARD_CHARMS.map(([key, label]) => (
        <div key={key} className="card-list__kv"><span>{label}</span><b>{pctText(char?.gear?.[key] ?? 0)}</b></div>
      ))}
      {/* Минус-обереги срезают тот же оберег у противника (правило «Апехи»). */}
      {CARD_CHARMS.filter(([key]) => (char?.gear?.minus?.[key] ?? 0) > 0).map(([key, label]) => (
        <div key={`minus-${key}`} className="card-list__kv"><span>{label} противника</span><b>−{pctText(char!.gear!.minus![key])}</b></div>
      ))}
    </>
  )
}

/** Чужой профиль: ровно то, что о бойце известно боевому экрану. */
export interface CardProfile {
  nickname: string
  level: number
  /** Рейтинг бойца: в бою пишется на табличке с ником (обращение №121). У ботов нет. */
  rating?: number | null
  hp: number
  hpMax: number
  avatar?: string | null
  gender?: 'MALE' | 'FEMALE' | null
  weaponName?: string | null
  weaponCode?: string | null
  weaponType?: string | null
  offhandName?: string | null
  offhandCode?: string | null
  /** Тип оружия правой руки: без него у пистолета без своей картинки рисовалась бита (№58). */
  offhandType?: string | null
  /** Броня противника по зонам боя (HEAD, CHEST, RIGHT_ARM, LEFT_ARM, LEGS), Дима 17.11. */
  zoneArmor?: Partial<Record<string, number>>
}

/** Раны по зонам в бою: 0 — зелёная, 1 — жёлтая, 2 — оранжевая, 3 — красная. */
export type CardWounds = Partial<Record<string, number>>
const WOUND_STRIP_AT = 3

export function CharacterCard({ profile, wounds, liveHp, showRating }: {
  profile?: CardProfile
  /** Своя карточка в бою: рейтинг на табличке с ником, как у противника (№121). */
  showRating?: boolean
  wounds?: CardWounds
  /** Здоровье своего бойца в идущем бою. Профиль персонажа обновляется
   *  раз в 30 секунд и в бою не меняется — без этого цифра на своей
   *  карточке не падала от ударов (заказчик 26.10). */
  liveHp?: { hp: number; hpMax: number }
} = {}) {
  const navigate = useNavigate()
  const [tab, setTab] = useState<CardTab>('overview')
  const [zone, setZone] = useState<ZoneKey | null>(null)
  // Чужая карточка не ходит в наши запросы: иначе она показала бы
  // владельца аккаунта под чужим именем.
  const own = !profile

  const { data: char } = useQuery({
    queryKey: ['character', 'me'],
    queryFn: () => charactersApi.getMe(),
    retry: false,
    refetchInterval: 30_000,
    enabled: own,
  })
  const { data: items } = useQuery({
    queryKey: ['inventory'],
    queryFn: () => inventoryApi.getItems(),
    retry: false,
    enabled: own,
  })

  const equipped = useMemo(
    () => (items ?? []).filter(i => i.isEquipped),
    [items],
  )

  /** Броня по зоне — та же карта слотов, что на бэкенде в zones.ts.
      В бою на красной зоне (3 попадания) броня сбита и не прикрывает (wounds.ts):
      показываем 0, а не надетую (Дима 15.11: «броня 500 не слетает»). Ноги в бою — одна зона LEGS. */
  const zoneArmor = useMemo(() => {
    const out: Record<string, number> = {}
    for (const z of ZONE_KEYS) {
      const slots = ZONE_ARMOR_SLOTS[z] ?? []
      const woundKey = z === 'LEFT_LEG' || z === 'RIGHT_LEG' ? 'LEGS' : z
      const stripped = (wounds?.[woundKey] ?? wounds?.[z] ?? 0) >= WOUND_STRIP_AT
      // Чужой боец: броню по зонам присылает сервер (ноги в бою одна зона LEGS).
      if (profile?.zoneArmor) { out[z] = stripped ? 0 : Math.round(profile.zoneArmor[woundKey] ?? 0); continue }
      // Как в бою (zones.ts): выбранная игроком зона, иначе зона по слоту; кольца,
      // амулет, карман и оружие делят броню поровну на пять зон (Дима 03.12, 15.11).
      out[z] = stripped ? 0 : Math.round(equipped.reduce((s, i) => {
        const armor = i.effective?.armor ?? i.template.armor ?? 0
        if (!armor) return s
        if (i.armorZone) return i.armorZone === woundKey ? s + armor : s
        const slot = i.armorSlot ?? i.template.armorSlot ?? null
        if (i.template.type === 'WEAPON' || !slot || !BODY_SLOTS.has(slot)) return s + armor / 5
        return slots.includes(slot) ? s + armor : s
      }, 0))
    }
    return out
  }, [equipped, wounds, profile?.zoneArmor])

  const weapon = equipped.find(i => i.template.type === 'WEAPON'
    && i.armorSlot !== 'RIGHT_HAND')
  const offhand = equipped.find(i => i.armorSlot === 'RIGHT_HAND')
  // Амулет (правка заказчика 21.10: «надел, но не видно на картинке»).
  const amulet = equipped.find(i => i.armorSlot === 'ACCESSORY')

  // Третье попадание в руку выбивает оружие до конца боя (правка 22.10).
  const leftKnocked = (wounds?.LEFT_ARM ?? 0) >= WOUND_STRIP_AT
  const rightKnocked = (wounds?.RIGHT_ARM ?? 0) >= WOUND_STRIP_AT

  const hp = profile?.hp ?? liveHp?.hp ?? char?.hpCurrent ?? 0
  const energy = profile?.level ?? char?.battleLevel ?? 0
  const nickname = profile?.nickname ?? char?.nickname ?? '—'
  const rating = profile ? profile.rating : showRating ? char?.rating : null
  const hpMax = profile?.hpMax ?? liveHp?.hpMax ?? char?.hpMax

  return (
    <>
      {/* ── вкладки карточки ─────────────────────────────── */}
      {/* У чужой карточки вкладок нет: «Надето» и «Личное дело»
          показывать нечем — боевой профиль этих данных не отдаёт. */}
      {own && C.tabs.map(t => (
        <SpriteButton
          key={t.key}
          name={t.sprite}
          box={t.box}
          title={t.label}
          active={tab === t.key}
          onClick={() => setTab(t.key as CardTab)}
        />
      ))}

      {/* ── портрет ──────────────────────────────────────── */}
      <SpriteButton
        name={(profile ? profile.gender : char?.gender) === 'FEMALE' ? 'portrait-female' : 'portrait'}
        src={(profile ? profile.avatar : char?.avatar) ?? undefined}
        box={C.portrait}
        className="portrait-hot"
        disabled={!own}
        title={own
          ? (char ? `${char.nickname} — открыть личное дело` : 'Личное дело')
          : nickname}
        onClick={own ? () => openProfile(navigate) : undefined}
      />

      {/* ── показатели поверх портрета ───────────────────── */}
      {/* Иконки вырезаны из подложки отдельными спрайтами, поэтому
          рисуем их сами — иначе над цифрами будет пустое место. */}
      <Sprite name="icon-energy" box={C.energyIcon} />
      <Sprite name="icon-hp" box={C.hpIcon} />
      <FitText
        x={C.energyText.x} y={C.energyText.y} w={C.energyText.w}
        size={20.8} className="stat-num stat-num--energy"
        title={`Боевой уровень: ${energy}`}
      >
        {energy}
      </FitText>
      <FitText
        x={C.hpText.x} y={C.hpText.y} w={C.hpText.w}
        size={20.8} className="stat-num stat-num--hp"
        title={hpMax != null ? `Здоровье: ${hp} из ${hpMax}` : 'Здоровье'}
      >
        {hp}
      </FitText>

      {/* Этап 3: градус рядом с ХП — сам прячется, пока персонаж трезв.
          У чужой карточки его нет: градус читается только у себя. */}
      {own && <IntoxicationBadge />}

      {/* ── ник ──────────────────────────────────────────── */}
      <FitText
        // С рейтингом строка длиннее макетной: держим её в пределах черты под ником.
        x={C.nickname.x} y={C.nickname.y} w={rating != null ? NICK_WITH_RATING_W : C.nickname.w}
        size={C.nickname.size} className="nick-badge"
        title={own ? 'Открыть личное дело' : nickname}
        as={own ? 'button' : 'div'}
        onClick={own ? () => openProfile(navigate) : undefined}
      >
        {nickname}{rating != null && <span className="nick-badge__rating" title="Рейтинг"> · {String(rating).replace('.', ',')}</span>}
      </FitText>

      {/* ── тело карточки: зависит от выбранной вкладки ──── */}
      {(!own || tab === 'overview') && (
        <>
          {/* рамки слотов: вырезаны из подложки, поэтому рисуем их сами
              и только здесь — на других вкладках карточка остаётся чистой */}
          {C.slots.map(s => <Sprite key={s.key} name={`slot-frame-${s.key}`} box={s.frame} />)}

          <SpriteButton
            name={own ? weaponSprite(weapon) : 'item-ak'}
            src={own
              ? (weapon ? instanceImage(weapon) : undefined)
              : (profile?.weaponCode
                ? itemImage(profile.weaponCode, profile.weaponType ?? undefined, 'WEAPON') ?? undefined
                : undefined)}
            box={C.slots[0].box}
            empty={leftKnocked || (own ? !weapon : !profile?.weaponCode)}
            disabled={!own}
            title={leftKnocked ? 'Левая рука: оружие выбито' : own
              ? (weapon
                ? itemHoverText(weapon)
                : 'Оружие не надето — открыть снаряжение')
              : `Левая рука: ${profile?.weaponName || 'кулак'}`}
            onClick={own ? () => navigate('/inventory') : undefined}
          />
          <SpriteButton
            name="item-bat"
            src={own
              ? (offhand ? instanceImage(offhand) : undefined)
              : (profile?.offhandCode ? itemImage(profile.offhandCode, profile.offhandType ?? undefined, 'WEAPON') ?? undefined : undefined)}
            box={C.slots[1].box}
            empty={rightKnocked || (own ? !offhand : !profile?.offhandCode)}
            disabled={!own}
            title={rightKnocked ? 'Правая рука: оружие выбито' : own
              ? (offhand
                ? itemHoverText(offhand)
                : 'Правая рука свободна — открыть снаряжение')
              : `Правая рука: ${profile?.offhandName || 'кулак'}`}
            onClick={own ? () => navigate('/inventory') : undefined}
          />
          <SpriteButton
            name="item-dog"
            // Своя порода (Валерий 14.11: купил добермана, а в ячейке питбуль из макета).
            src={own && char?.dog ? dogImage(char.dog.code) : undefined}
            box={C.slots[2].box}
            empty={own ? !char?.dog : true}
            disabled={!own}
            onClick={own ? () => navigate('/pet-shop') : undefined}
            title={own ? dogTitle(char?.dog) : 'Собака'}
          />

          {/* амулет — на шее фигуры, поверх зон */}
          {own && amulet && (
            <button type="button" className="card-amulet"
              style={{ left: C.zones[0].box.x + C.zones[0].box.w / 2 - 9, top: C.zones[1].box.y - 4 }}
              title={itemHoverText(amulet)}
              onClick={() => navigate('/inventory')}>
              <img src={instanceImage(amulet) ?? ''} alt={amulet.template.name} />
            </button>
          )}

          {/* зоны тела — цели ударов в бою */}
          {C.zones.map(z => {
            const key = z.key as ZoneKey
            const armor = zoneArmor[key] ?? 0
            return (
              <SpriteButton
                key={z.key}
                name={z.sprite}
                box={z.box}
                className="zone-hot"
                active={own && zone === key}
                disabled={!own}
                // Броня чужого бойца приходит в боевом профиле (Дима 17.11).
                title={own || profile?.zoneArmor ? `${z.label} · броня ${formatArmor(armor)}` : z.label}
                onClick={own ? () => setZone(zone === key ? null : key) : undefined}
              />
            )
          })}

          {/* Надетая броня видна на самой фигурке (обращение №50): часть тела
              в стальной штриховке и цифра защиты. Только своя: броню чужого
              бойца боевой профиль не отдаёт. */}
          {own && !wounds && C.zones.map(z => {
            const armor = zoneArmor[z.key] ?? 0
            if (armor <= 0) return null
            const mask = `url("${SPRITES[z.sprite]}")`
            return <span key={`armor-${z.key}`} className="zone-armor" aria-hidden="true"
              style={{ left: z.box.x, top: z.box.y, width: z.box.w, height: z.box.h, maskImage: mask, WebkitMaskImage: mask }} />
          })}
          {/* Цифра защиты — и в бою, поверх цвета ран: там она нужнее всего.
              У противника тоже (Дима 17.11: «в бою не видно броню противника»). */}
          {(own || profile?.zoneArmor) && C.zones.map(z => {
            const armor = zoneArmor[z.key] ?? 0
            if (armor <= 0) return null
            return <span key={`armor-n-${z.key}`} className="zone-armor-n" aria-hidden="true"
              style={{ left: z.box.x + z.box.w / 2, top: z.box.y + z.box.h / 2 }}>{formatArmor(armor)}</span>
          })}

          {/* Раны в бою: человечек зелёный, после попаданий жёлтый,
              оранжевый и красный (правка заказчика 22.10). Цвет кладётся
              маской по рисунку самой зоны, поэтому повторяет её контур. */}
          {wounds && C.zones.map(z => {
            // Ноги в бою — одна зона (правка 22.10): обе ноги одного цвета.
            const key = z.key === 'LEFT_LEG' || z.key === 'RIGHT_LEG' ? 'LEGS' : z.key
            const level = Math.min(WOUND_STRIP_AT, wounds[key] ?? 0)
            const mask = `url("${SPRITES[z.sprite]}")`
            return <span key={`wound-${z.key}`} className={`zone-wound is-${level}`} aria-hidden="true"
              style={{ left: z.box.x, top: z.box.y, width: z.box.w, height: z.box.h, maskImage: mask, WebkitMaskImage: mask }} />
          })}

          {/* подпись выбранной зоны */}
          {zone && (
            <Layer box={C.zoneNote} className="card-note">
              {ZONE_LABELS[zone]}: броня {zoneArmor[zone] ?? 0}
            </Layer>
          )}
        </>
      )}

      {/* Вкладка характеристик — как у «Апехи» (правка 26.10): статы с
          прибавками от надетого, владение оружием и обереги. Надетое и так
          видно на портрете и на складе. */}
      {tab === 'gear' && (
        <Layer box={C.body} className="card-list">
          <CharacterStatRows char={char} />
        </Layer>
      )}

      {tab === 'person' && (
        <Layer box={C.body} className="card-list">
          <div className="card-list__title">Личное дело</div>
          <div className="card-list__kv"><span>Уровень</span><b>{char?.battleLevel ?? '—'}</b></div>
          <div className="card-list__kv"><span>Здоровье</span><b>{hp} / {hpMax ?? '—'}</b></div>
          <div className="card-list__kv"><span>Наличные</span><b>{(char?.money ?? 0).toLocaleString('ru')} ₽</b></div>
          <div className="card-list__kv"><span>Доллары</span><b>{(char?.dollars ?? 0).toLocaleString('ru')} $</b></div>
          <div className="card-list__kv"><span>Побед</span><b>{char?.battlesWon ?? 0}</b></div>
          <div className="card-list__kv"><span>Поражений</span><b>{Math.max(0, (char?.battlesTotal ?? 0) - (char?.battlesWon ?? 0))}</b></div>
          <div className="card-list__kv"><span>Опыт</span><b>{(char?.battleExp ?? 0).toLocaleString('ru')}</b></div>
          <div className="card-list__kv"><span>Следующий уровень</span><b>{char?.nextLevelExp != null ? char.nextLevelExp.toLocaleString('ru') : 'максимум'}</b></div>
          <EconomicProgress char={char} />
          <ProductionProgress char={char} />
          <div className="card-list__kv"><span>Очки статов</span><b>{char?.stats?.pointsAvailable ?? 0}</b></div>
          <button type="button" className="card-list__more" onClick={() => openProfile(navigate)}>
            Открыть полностью →
          </button>
        </Layer>
      )}

    </>
  )
}
