// =============================================================
// API types — mirrors backend Prisma/DTO shapes
// =============================================================

export interface User {
  id: string
  login: string
  email: string
}

export interface CharacterStats {
  str: number
  agi: number
  rea: number
  acc: number
  end: number
  luck: number
  agr: number
  auth: number
  /** Антифарт блокера (Nobody 14.11). */
  aluck?: number
  pointsAvailable: number
  respecScrolls?: number
}

export type InjuryTier = 'LIGHT' | 'MEDIUM' | 'HEAVY' | 'CRITICAL' | 'COMA'

export interface Character {
  id: string
  userId: string
  nickname: string
  avatar?: string | null
  archetype: string
  battleLevel: number
  battleExp: number
  economicLevel: number
  economicExp: number
  /** Рейтинг (книга заказчика 23.10): статы с весами + надетые вещи. */
  rating?: number
  productionLevel: number
  productionExp: number
  money: number
  /** Игровые доллары — донатная валюта, покупаются у дилера. */
  dollars?: number
  isDealer?: boolean
  /** Модератор игры («Красные»): удаляет реплики в эфире. */
  isModerator?: boolean
  /** Кровавая травма после отбитой осады: до этого времени в бой нельзя. */
  traumaUntil?: string | null
  /** Травма после боя на Стрелках (документ Димы v8). */
  injuryTier?: InjuryTier | null
  injuryUntil?: string | null
  injuryTreatedAt?: string | null
  hpCurrent: number
  hpMax: number
  status: string
  battlesTotal: number
  battlesWon: number
  lastLocation?: string
  jailedUntil?: string | null
  jailReason?: string | null
  location: string | null
  isInvisible: boolean
  isPremium: boolean
  /** Этап 3: приходят в профиле как обычные поля персонажа. */
  clanId?: string | null
  clan?: { id: string; name: string; tag: string } | null
  gender?: 'MALE' | 'FEMALE'
  /** Собака из Зоомагазина: бонус к характеристикам, пока сыта. */
  dog?: { id: string; code: string; name: string; role: string; fedUntil: string | null; fed: boolean; bonus: Record<string, number> } | null
  /** Вторая половина по обручальным кольцам (30.11). */
  spouse?: { id: string; nickname: string } | null
  alcoholLevel?: number
  hangoverUntil?: string | null
  stats: CharacterStats | null
  weaponSkills?: WeaponSkill[]
  /** Прибавки и обереги от надетого — тем же расчётом, что в бою (26.10). */
  gear?: {
    stats: Record<'str' | 'end' | 'luck' | 'agi' | 'acc' | 'agr' | 'rea' | 'aluck', number>
    antiDodge: number; antiLuck: number; antiCrit: number; antiCounter: number; hp: number
    /** Мастерства и минус-мастерства, доли (правка 31.10). */
    mastery?: Record<'fist' | 'defense' | 'weapon' | 'accuracy', number>
    minusMastery?: Record<'fist' | 'defense' | 'weapon' | 'accuracy', number>
    /** Минус-обереги: на сколько срезают тот же оберег противника. */
    minus?: { antiDodge: number; antiLuck: number; antiCrit: number; antiCounter: number }
  }
  /** Сколько опыта нужно для следующего боевого уровня; null — последний. */
  nextLevelExp?: number | null
  /** Настойки и свитки, действующие сейчас. */
  activeEffects?: { name: string; expiresAt?: string }[]
  economy?: {
    /** №128: производственный уровень — своя шкала по всему опыту профессий. */
    productionLevel: number
    productionExp: number
    productionLevelExp?: number
    productionNextLevelExp?: number | null
    professions: Array<{ id:string; professionCode:string; name?:string; level:number; exp:number; unlockedAt:string; updatedAt:string }>
    economicLevel: number
    economicExp: number
    /** Порог текущего экономического уровня и следующего; null — последний (обращение №119). */
    economicLevelExp?: number
    economicNextLevelExp?: number | null
    activeShift: { id: string; status: string; startedAt: string; endsAt: string } | null
  }
  createdAt: string
  lastActiveAt: string
}

export type ItemStatKey = 'DAMAGE' | 'MIN_DAMAGE' | 'MAX_DAMAGE' | 'ACCURACY' | 'CRIT' | 'ARMOR' | 'DURABILITY' | 'ANTI_CRIT'

export interface ItemTemplate {
  /** Настойка или свиток: что делает при применении. */
  useEffect?: UseEffect | null
  /** Инструмент: на сколько смен его хватает. */
  usesMax?: number | null
  battleExpBonus?: number
  id: string
  code: string
  name: string
  description: string | null
  type: string
  weaponType: string | null
  armorSlot: string | null
  // Weapon stats
  minDamage: number | null
  maxDamage: number | null
  weaponAccuracy: number | null
  /** Дальность в клетках поля боя: у ближнего оружия 1. */
  maxRange?: number | null
  critBonus: number | null
  // Armor stats
  armor: number | null
  dodgeBonus: number | null
  antiCrit: number | null
  /** Обереги: срезают у противника уворот, удачу и ответку (могут быть в минус). */
  antiDodge?: number | null
  antiLuck?: number | null
  antiCounter?: number | null
  /** Прибавки к характеристикам персонажа, пока вещь надета. */
  statBonuses?: Partial<Record<'str' | 'end' | 'luck' | 'agi' | 'acc' | 'agr' | 'rea' | 'aluck', number>> | null
  /** Минус-обереги и мастерства вещи, проценты (правка 31.10). */
  extraBonuses?: Partial<Pick<ItemBonuses, 'mastery' | 'minusMastery' | 'minusCharms'>> | null
  blockBonus: number | null
  // Consumable
  hpBonus: number | null
  /** Лечит долей максимального здоровья, %. Больше нуля: важнее hpBonus. */
  healPercent?: number | null
  /** Снимает опьянение на столько единиц; 100 снимает полностью. */
  soberAmount?: number | null
  // Physical
  weight: number
  durabilityMax: number
  qualityBase: string
  priceBase: number
  // Requirements
  levelReq: number
  skillReq: number
  strReq: number
  sourceType: string
  isEquippable: boolean
  statBudget: number
  statAllocation: Partial<Record<ItemStatKey, number>> | null
  allocationMode: 'FIXED' | 'MASTER' | 'PLAYER'
}

/** Что записано на вещи сверх базовых полей. Проценты: 5 = 5%. */
export interface ItemBonuses {
  stats: Partial<Record<'str' | 'end' | 'luck' | 'agi' | 'acc' | 'agr' | 'rea' | 'aluck', number>>
  mastery: Partial<Record<'fist' | 'defense' | 'weapon' | 'accuracy', number>>
  minusMastery: Partial<Record<'fist' | 'defense' | 'weapon' | 'accuracy', number>>
  charms: Partial<Record<'antiDodge' | 'antiLuck' | 'antiCrit' | 'antiCounter', number>>
  minusCharms: Partial<Record<'antiDodge' | 'antiLuck' | 'antiCrit' | 'antiCounter', number>>
}

export interface ItemInstance {
  id: string
  templateId: string
  ownerId: string
  quality: string
  durabilityCurrent: number
  durabilityMax: number
  upgradeLevel: number
  status: string
  isEquipped: boolean
  /** Надета на боевого помощника: его id. isEquipped тогда false, он только про себя. */
  helperId?: string | null
  armorSlot: string | null
  /** Куда игрок направил броню вещи (Дима 03.12), null — по слоту. */
  armorZone?: string | null
  weight: number
  template: ItemTemplate
  statAllocation: Partial<Record<ItemStatKey, number>> | null
  freePoints: number
  /** Что игрок вписал в именную вещь. */
  bonuses?: Partial<ItemBonuses> | null
  /** Всего очков на вещи: её бюджет плюс очки за уровни. */
  budget?: number
  namedLevel?: number
  iconVersion?: number
  canSetIcon?: boolean
  /** Подарок на срок: когда вещь пропадёт сама. */
  expiresAt?: string | null
  /** Откуда вещь: госмагазин, лавка, крафт, доллары, админ (№132). */
  sourceType?: string
  /** Сколько заплатит государство при продаже со склада, null — не продаётся. */
  sellPrice?: number | null
  /** Обручальное кольцо: чьё имя выгравировано (null — ещё нет). */
  wedding?: { engravedFor: string | null }
  percentPerPoint?: number
  damagePerPoint?: number
  /** Очки урона из шаблона, улучшений и камней, которые здесь не редактируются. */
  fixedDamageAllocation?: Partial<Record<'DAMAGE' | 'MIN_DAMAGE' | 'MAX_DAMAGE', number>>
  /** Брони за очко на вещи (Дима 15.11: броня единицами). */
  armorPerPoint?: number
  /** Условия следующего уровня, если вещь его поддерживает. */
  levelUp?: { priceUsd: number; points: number; maxLevel: number } | null
  /** Итог с сервера: база + очки + улучшения + камни (как считает бой). */
  effective?: { minDamage: number; maxDamage: number; weaponAccuracy: number; critBonus: number; armor: number; durabilityMax: number; antiCrit: number }
}

export interface ShopItem {
  id: string
  templateId: string
  isAvailable: boolean
  overridePrice: number | null
  template: ItemTemplate
  /** Инструмент: профессии, на смены которых он подходит. */
  fits?: { code: string; name: string }[]
}

export interface BattleParticipant {
  id: string
  characterId: string | null
  botId: string | null
  side: number
  hpCurrent: number
  hpMax: number
  isAlive: boolean
  isSurrendered: boolean
  damageDealt: number
  damageReceived: number
  expGained?: number
}

export interface BattleTurn {
  id: string
  roundNumber: number
  actorCharId: string | null
  actorBotId: string | null
  action: string
  sourceHand: string | null
  fromX: number | null
  fromY: number | null
  toX: number | null
  toY: number | null
  hit: boolean
  dodge: boolean
  block: boolean
  crit: boolean
  rawDamage: number
  finalDamage: number
  targetHpBefore: number
  targetHpAfter: number
  weaponDurLoss: number
  logLine: string | null
}

export interface Battle {
  id: string
  type: string
  status: string
  winnerId: string | null
  winnerParticipantId?: string | null
  roundCount: number
  startedAt: string | null
  finishedAt: string | null
  participants: BattleParticipant[]
  turns: BattleTurn[]
}

export type HelperTactic = 'ATTACK' | 'STANDARD' | 'DEFENSIVE'
/** Боевой помощник в бою (как бойцовый питомец «Апехи»). */
export interface LiveHelper {
  id: string; name: string; level: number; tactic: HelperTactic
  hp: number; hpMax: number; alive: boolean
  damageDealt?: number
  /** Вызван на поле (правка 28.10): стоит на клетке, ходит и бьёт сам. */
  summoned?: boolean
  position?: { x: number; y: number }
}

/** Собака хозяина в бою: после вызова — фигура на поле со своим здоровьем. */
export interface LiveDog {
  id: string; name: string; level: number; damageDealt: number
  hp: number; hpMax: number; alive: boolean
  summoned?: boolean
  position?: { x: number; y: number }
}

export interface LiveParticipant {
  participantId: string
  /** Фигура на поле: помощник или собака хозяина (адрес «helper:…» / «dog:…»). */
  companion?: 'helper' | 'dog'
  helper?: LiveHelper | null
  dog?: LiveDog | null
  /** Попадания по зонам: 1 — жёлтая, 2 — оранжевая, 3 — красная, вещь снята. */
  wounds?: Partial<Record<string, number>>
  characterId?: string
  botId?: string
  hpCurrent: number
  hpMax: number
  side: number
  isAlive: boolean
  isSurrendered: boolean
  hasActedThisRound: boolean
  /** Дима 15.11: второй пропущенный ход — замёрз до конца боя. */
  frozen?: boolean
  /** Сколько ходов пропущено за бой: второй замораживает. */
  missedTurns?: number
  weaponInstanceId?: string
  leftWeaponInstanceId?: string
  rightWeaponInstanceId?: string
  /** Карман, зафиксированный сервером на старте боя. */
  pocketItemIds?: string[]
  damageDealt: number
  damageReceived: number
  position: { x: number; y: number }
}

export interface LiveBattleState {
  battleId: string
  type: string
  roundNumber: number
  status: string
  participants: LiveParticipant[]
  roundDeadline?: number
  distance?: number
  /** Полоса дуэли (бой один на один); null — всё поле. */
  arena?: { x0: number; x1: number; y0: number; y1: number } | null
  /** Бочки: не пройти и не прострелить. */
  obstacles?: { x: number; y: number }[]
  /** Бой новичка с ботом: бот ждёт хода, экран подсказывает (задача 235). */
  novice?: boolean
}

export interface RepairItem extends ItemInstance {
  repairCost: number
  /** Вещи второй ступени и улучшенные чинят ещё и деталями. */
  needsParts?: boolean
  partsName?: string | null
  requiredPartsAmount?: number
  partsAvailable?: number
  partsEnough?: boolean
  partsSoldAt?: { shopCode: string; shopName: string; price: number }[]
}

export interface WeaponSkill {
  id: string
  weaponType: string
  skillLevel: number
  skillExp: number
  antiSkillLevel: number
  antiSkillExp: number
}

export type BattleAction = 'attack' | 'block' | 'move' | 'use_item' | 'change_weapon' | 'surrender'

export const ARCHETYPE_LABELS: Record<string, string> = {
  ATHLETE:  'Спортсмен',
  WORKER:   'Работяга',
  SHUTTLE:  'Челнок',
  VETERAN:  'Бывший срочник',
  STREET:   'Уличный',
  MERCHANT: 'Коммерсант',
  STUDENT:  'Студент',
  RESOLVER: 'Решала',
}

export const ARCHETYPE_BONUS: Record<string, string> = {
  ATHLETE:  '+СИЛ +ВЫН',
  WORKER:   '+СИЛ +ВЫН',
  SHUTTLE:  '+МТК +ФРТ',
  VETERAN:  '+РЕА +МТК',
  STREET:   '+ЛВК +АГР',
  MERCHANT: '+ФРТ +АВТ',
  STUDENT:  '+2 очка характеристик',
  RESOLVER: '+АВТ +АВТ',
}

export const STAT_LABELS: Record<string, string> = {
  str:  'СИЛ', agi: 'ЛВК', rea: 'РЕА', acc: 'МТК',
  end:  'ВЫН', luck: 'ФРТ', agr: 'АГР', auth: 'АВТ', aluck: 'АФР',
}

export const STAT_DESCRIPTIONS: Record<string, string> = {
  str:  'Сила: урон в ближнем бою, перенос веса снаряжения',
  agi:  'Ловкость: попадание и уворот, сравнивается с ловкостью противника',
  rea:  'Реакция: шанс блока и ответного удара',
  acc:  'Меткость: шанс попадания, точность стрельбы',
  end:  'Выносливость: максимальный HP (+6 HP за 1 ВЫН), снижение урона',
  luck: 'Фарт: пробитие блока, сравнивается с фартом противника',
  agr:  'Агрессия: шанс крита, сравнивается с агрессией противника',
  auth: 'Авторитет: клановые бонусы, влияние, дипломатия',
  aluck: 'Антифарт: 1 очко = 1% удержать блок, когда удар пришел мимо блока или удачный пробил блок, до 20%',
}

export const STAT_FULL: Record<string, string> = {
  str: 'Сила', agi: 'Ловкость', rea: 'Реакция', acc: 'Меткость',
  end: 'Выносливость', luck: 'Фарт', agr: 'Агрессия', auth: 'Авторитет', aluck: 'Антифарт',
}

export const WEAPON_TYPE_LABELS: Record<string, string> = {
  MELEE:   'Рукопашка', KNIFE:  'Нож',
  CLUB:    'Дубинка',   PISTOL: 'Пистолет',
  SHOTGUN: 'Дробовик',  SMG:    'ПП',
  RIFLE:   'Автомат',   SNIPER: 'Винтовка',
  HEAVY:   'Тяжёлое',   THROWN: 'Метательное',
}

export const ARMOR_SLOT_LABELS: Record<string, string> = {
  HEAD: 'Голова', CHEST: 'Тело', LEGS: 'Ноги',
  FEET: 'Обувь',  HANDS: 'Руки', BELT: 'Пояс',
  BACK: 'Накидка',  POCKET: 'Карманы', ACCESSORY: 'Акс.',
  // слоты рук: в базе они есть, а подписей не было — в списке
  // снаряжения светились сырые LEFT_HAND / RIGHT_HAND / GLOVES
  LEFT_HAND: 'Левая рука', RIGHT_HAND: 'Правая рука', GLOVES: 'Перчатки',
  RING: 'Кольцо 1', RING_2: 'Кольцо 2', RING_3: 'Кольцо 3', RING_4: 'Кольцо 4',
  RING_5: 'Кольцо 5', RING_6: 'Кольцо 6', RING_7: 'Кольцо 7', RING_8: 'Кольцо 8',
}

/** Подпись лечения расходника: процент от здоровья или единицы. */
/** Что вещь делает при применении: тот же текст, что в журнале боя (item-effects.ts). */
export interface UseEffect {
  buffs?: { stat: 'armor' | 'damage' | 'accuracy' | 'resist' | 'crit' | 'agi' | 'end' | 'nextHit' | 'reflect'; value: number }[]
  minutes?: number
  rounds?: number
  regenPercent?: number
  directDamage?: number
  /** Договор подряда: смен сверх суточной нормы до 3:00 МСК (№192). */
  extraShifts?: number
  /** Охранная грамота (30.11): защита от нападений. */
  ambushShield?: boolean
}
const BUFF_LABEL: Record<NonNullable<UseEffect['buffs']>[number]['stat'], (v: number) => string> = {
  armor: v => `Броня +${Math.round(v * 100)}%`,
  damage: v => `Урон +${Math.round(v * 100)}%`,
  accuracy: v => `Точность +${Math.round(v * 100)}%`,
  resist: v => `Сопротивление урону +${Math.round(v * 100)}%`,
  crit: v => `Шанс крита +${Math.round(v * 100)}%`,
  agi: v => `Ловкость +${v}`,
  end: v => `Выносливость +${v}`,
  nextHit: v => `Следующий удар +${Math.round(v * 100)}%`,
  reflect: v => `Отражает ${Math.round(v * 100)}% урона`,
}
export function effectLabel(effect: UseEffect | null | undefined): string {
  if (!effect) return ''
  const parts = [
    ...(effect.buffs ?? []).map(buff => BUFF_LABEL[buff.stat]?.(buff.value) ?? ''),
    ...(effect.regenPercent ? [`Здоровье +${effect.regenPercent}% за раунд`] : []),
    ...(effect.directDamage ? [`${effect.directDamage} урона врагу мимо брони`] : []),
    ...(effect.extraShifts ? [`+${effect.extraShifts} смена сверх суточной нормы до 3:00 МСК`] : []),
    ...(effect.ambushShield ? ['На вас нельзя напасть'] : []),
  ].filter(Boolean)
  const rounds = effect.rounds ?? 0
  const word = rounds === 1 ? 'раунд' : rounds >= 2 && rounds <= 4 ? 'раунда' : 'раундов'
  const time = effect.minutes ? `на ${effect.minutes} мин` : rounds ? `на ${rounds} ${word}` : ''
  return [parts.join(', '), time].filter(Boolean).join(' ')
}

export function healLabel(t: { healPercent?: number | null; hpBonus?: number | null }): string {
  return (t.healPercent ?? 0) > 0 ? `${t.healPercent}% здоровья` : `${t.hpBonus ?? 0} HP`
}

/** Тип предмета: показывается, когда у вещи нет ни типа оружия, ни слота брони. */
export const ITEM_TYPE_LABELS: Record<string, string> = {
  WEAPON: 'Оружие',   ARMOR: 'Броня',
  SHIELD: 'Щит',      ACCESSORY: 'Аксессуар',
  CONSUMABLE: 'Расходник', RESOURCE: 'Сырьё',
  COMPONENT: 'Деталь', UPGRADE_MODULE: 'Модуль улучшения',
}

export const QUALITY_LABELS: Record<string, string> = {
  JUNK:   'Хлам',    COMMON: 'Обычный',
  GOOD:   'Хороший', RARE:   'Редкий',
  NAMED:  'Именной', UNIQUE: 'Уникальный',
}

export const STATUS_LABELS: Record<string, string> = {
  ACTIVE:     'Активен',  IN_BATTLE:  'В бою',
  WORKING:    'Работает', RECOVERING: 'Отдых',
  TRAVELLING: 'В пути',   OFFLINE:    'Офлайн',
  BANNED:     'БАН',
}
