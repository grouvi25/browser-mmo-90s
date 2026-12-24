// =============================================================
// РЕЕСТР ФОРМУЛ И КОЭФФИЦИЕНТОВ
//
// Что игра считает, по какой формуле и на что это влияет. Раньше это знание
// жило только в девятнадцати файлах *.formulas.ts и в голове того, кто их
// писал: администратор видел последствия (деньги, бои, жалобы), но не мог
// посмотреть причину.
//
// Здесь НЕТ копий чисел. Значения берутся из BalanceConfig в момент запроса,
// поэтому реестр физически не может разойтись с игрой: правится конфиг —
// меняется и то, что показано в админке.
//
// Формулы записаны словами, а не кодом, и указывают на файл-источник:
// панель объясняет механику, а не заменяет чтение кода.
// =============================================================
import { BalanceConfig as B } from '../../config/balance.config'
import { BALANCE_EXAMPLES, type BalanceExample } from './balance-examples'

/** Один коэффициент: путь в BalanceConfig, значение и зачем он такой. */
export interface BalanceParam {
  path: string
  value: unknown
  note: string
}

/** Одна формула игры. */
export interface BalanceFormula {
  id: string
  title: string
  /** Сама формула, словами. */
  formula: string
  /** Что она вычисляет. */
  what: string
  /** На что влияет результат — почему это важно. */
  affects: string
  /** Что подаётся на вход. */
  inputs: string[]
  /** Коэффициенты, которыми она управляется. */
  params: BalanceParam[]
  /** Файл, где формула живёт. */
  source: string
  /** Разбор на живых числах — считается настоящими функциями игры. */
  example?: BalanceExample
}

export interface BalanceGroup {
  id: string
  title: string
  /** Зачем эта группа существует и как связана с остальными. */
  intro: string
  formulas: BalanceFormula[]
}

const p = (path: string, value: unknown, note: string): BalanceParam => ({ path, value, note })

export function balanceRegistry(): BalanceGroup[] {
  // Примеры считаются на месте, теми же функциями, что работают в игре:
  // разойтись с ней разбор не может.
  return withExamples([
    {
      id: 'character',
      title: 'Персонаж',
      intro: 'С чего начинается игрок: стартовые деньги, здоровье, переносимый вес и восемь характеристик. Отсюда растут и бой, и работа — все прочие системы читают эти же числа.',
      formulas: [
        {
          id: 'character.hp',
          title: 'Максимум здоровья',
          formula: 'HP = 60 + END × 6 + боевой_уровень × 2',
          what: 'Запас здоровья персонажа.',
          affects: 'Сколько ударов держит боец. END поэтому ценнее для выживания, чем брони: броня режет урон, а END добавляет запас и вдобавок снижает урон отдельной формулой.',
          inputs: ['END', 'боевой уровень'],
          params: [
            p('character.baseHp', B.character.baseHp, 'база, одинаковая у всех архетипов'),
            p('character.hpPerEnd', B.character.hpPerEnd, 'вклад одной единицы выносливости'),
            p('character.hpPerGearEnd', B.character.hpPerGearEnd, 'вклад единицы выносливости с вещи'),
            p('character.hpPerBattleLevel', B.character.hpPerBattleLevel, 'прибавка за боевой уровень'),
          ],
          source: 'config/balance.config.ts → character',
        },
        {
          id: 'character.carry',
          title: 'Переносимый вес',
          formula: 'вес = 20 + STR × 6',
          what: 'Сколько килограммов персонаж уносит на себе.',
          affects: 'Потолок на снаряжение и добычу. Перегруз бьёт по инициативе и уворотам — тяжёлая броня замедляет.',
          inputs: ['STR'],
          params: [
            p('character.baseCarryWeight', B.character.baseCarryWeight, 'без единой единицы силы'),
            p('character.carryWeightPerStr', B.character.carryWeightPerStr, 'за каждую единицу силы'),
          ],
          source: 'config/balance.config.ts → character',
        },
        {
          id: 'character.start',
          title: 'Старт и архетипы',
          formula: 'база 3/3/2/3/3/1/1/1 + бонус архетипа + распределяемые очки',
          what: 'С какими характеристиками и деньгами персонаж входит в игру.',
          affects: 'Первые часы игры целиком. Студент — единственный без бонуса к характеристикам, зато с двумя свободными очками: это выбор «сейчас или потом», а не слабый архетип.',
          inputs: ['архетип'],
          params: [
            p('character.startMoney', B.character.startMoney, 'стартовый капитал'),
            p('character.newbiePremiumDays', B.character.newbiePremiumDays, 'дней подписки в подарок новому персонажу, 0 — без подарка'),
            p('character.baseStats', B.character.baseStats, 'одинаковая база до бонусов'),
            p('character.archetypeBonuses', B.character.archetypeBonuses, 'кому что добавляется'),
            p('character.startingPoints', B.character.startingPoints, 'свободные очки на старте'),
            p('battleExp.maxStatValue', B.battleExp.maxStatValue, 'потолок одной характеристики'),
          ],
          source: 'config/balance.config.ts → character',
        },
      ],
    },

    {
      id: 'battle',
      title: 'Бой',
      intro: 'Порядок удара: уворот (цепочка: оберег, ловкость, крит, удачный) → блок зоны (удачный пробивает одиночный, антифарт) → крит → урон → броня единицами → мастерство защиты → разброс и масштаб. Правила Дмитрия и Nobody 14–16.11; все 24 проверены на коде сервера 16.11.',
      formulas: [
        {
          id: 'battle.initiative',
          title: 'Инициатива',
          formula: 'REA × 1.2 + AGI × 0.6 + WSK × 0.3 − вес_снаряжения × 0.25 + случайно(−5…+5), минимум 1',
          what: 'Кто ходит первым.',
          affects: 'Первый ход в размене часто и решает бой. Единственное место, где вес снаряжения бьёт напрямую: тяжёлый боец бьёт вторым.',
          inputs: ['REA', 'AGI', 'уровень владения оружием', 'вес снаряжения'],
          params: [
            p('initiative.reaMultiplier', B.initiative.reaMultiplier, 'реакция — главный вклад'),
            p('initiative.agiMultiplier', B.initiative.agiMultiplier, 'ловкость вдвое слабее реакции'),
            p('initiative.wskMultiplier', B.initiative.wskMultiplier, 'владение оружием'),
            p('initiative.weightPenalty', B.initiative.weightPenalty, 'штраф за каждый килограмм'),
            p('initiative.randomRange', B.initiative.randomRange, 'разброс: слабый иногда ходит первым'),
          ],
          source: 'modules/battles/battle.formulas.ts:76',
        },
        {
          id: 'battle.edge',
          title: 'Перевес статов и оберегов',
          formula: 'шанс = середина + разница_стата/(2 × порог_статов) + разница_оберегов/(2 × порог_оберегов); перевес на порог — 100% или 0%',
          what: 'Попадание (ловкость), крит (агрессия), пробитие блока (фарт) и ответка (реакция) по схеме обращения №76.',
          affects: 'При равных статах шанс равен середине. Каждый стат разницы сдвигает шанс плавно; разница в порог статов или оберегов убирает рандом. Для крита, удачного и ответки оберег только защищает цель. Попадание считается цепочкой (см. «Уворот»): оберег не главнее ловкости. Выключить — вернутся прежние формулы книги.',
          inputs: ['ловкость', 'агрессия', 'фарт', 'реакция', 'обереги уворота, крита, удачи, ответа и минус-обереги'],
          params: [
            p('edge.enabled', B.edge.enabled, 'включено: true — новая схема, false — прежние формулы'),
            p('edge.statGap', B.edge.statGap, 'разница статов, после которой рандома нет'),
            p('edge.charmGap', B.edge.charmGap, 'разница оберегов, после которой рандома нет (2.5 = 250%)'),
            p('edge.hitMid', B.edge.hitMid, 'шанс попасть при равенстве'),
            p('edge.critMid', B.edge.critMid, 'шанс крита при равенстве'),
            p('edge.pierceMid', B.edge.pierceMid, 'шанс пробить блок при равенстве'),
            p('edge.counterMid', B.edge.counterMid, 'шанс ответки при равенстве'),
            p('edge.antiFartPerPoint', B.edge.antiFartPerPoint, 'антифарт: шанс удержать блок за 1 очко (0.01 = 1%)'),
            p('edge.antiFartCap', B.edge.antiFartCap, 'антифарт: предел шанса (0.2 = 20%)'),
            p('edge.dodgePierceCrit', B.edge.dodgePierceCrit, 'шанс крита сквозь уворот ловкача (0.33 = 33%), всегда рандом'),
            p('edge.dodgePierceLuck', B.edge.dodgePierceLuck, 'шанс удачного сквозь уворот ловкача (0.25 = 25%), всегда рандом'),
            p('counter.onPiercedBlock', B.counter.onPiercedBlock, 'ответка и тогда, когда удачный пробил одиночный блок (удар при этом проходит)'),
            p('counter.onHit', B.counter.onHit, 'ответка и тогда, когда удар прошёл по защитнику (не только на блок); на уворот и промах ответа нет'),
            p('counter.maxDistance', B.counter.maxDistance, 'ответка только рукопашным оружием и не дальше стольких клеток (1 — вплотную; 0 — по дальности оружия, и пистолет отвечает)'),
          ],
          source: 'modules/battles/battle.formulas.ts → edgeChance',
        },
        {
          id: 'battle.strengthMastery',
          title: 'Сила и мастерство',
          formula: 'шанс, что сила целиком = мастерство / порог; иначе сила = от floorMin до floorMax',
          what: 'Сколько силы игрока идёт в удар. Голыми руками и рукопашкой — мастерство кулачного боя, остальным оружием — мастерство исп. оружия.',
          affects: 'С мастерством на пороге (250%) сила работает всегда. Без мастерства сила считается как 5–10. Боты не затронуты.',
          inputs: ['сила', 'мастерство кулачного боя или исп. оружия за вычетом минус-мастерства противника'],
          params: [
            p('strengthMastery.enabled', B.strengthMastery.enabled, 'включено: true — по мастерству, false — сила всегда целиком'),
            p('strengthMastery.fullAt', B.strengthMastery.fullAt, 'мастерство, с которого сила целиком (2.5 = 250%)'),
            p('strengthMastery.floorMin', B.strengthMastery.floorMin, 'сила без мастерства, от'),
            p('strengthMastery.floorMax', B.strengthMastery.floorMax, 'сила без мастерства, до'),
          ],
          source: 'modules/battles/battle.formulas.ts → effectiveStrength',
        },
        {
          id: 'battle.dodge',
          title: 'Уворот',
          formula: `попал, если оберег уворота бьющего − минус цели ≥ ${B.edge.charmGap * 100}% ИЛИ ловкость больше на ${B.edge.statGap}; не попал, если ловкость цели больше на ${B.edge.statGap}; иначе ${B.edge.hitMid * 100}% ± разница ловкости и оберегов (минус цели снимает не больше ${B.edge.charmGap * 100}%) ± точность оружия. Не попал — крит (${(B.edge.dodgePierceCrit ?? 0.33) * 100}%) или удачный (${(B.edge.dodgePierceLuck ?? 0.25) * 100}%) сквозь уворот, если у бьющего перевес минус-оберега и агрессии (фарта); всегда рандом`,
          what: 'Увернётся ли защитник. При увороте урона нет вовсе.',
          affects: 'Nobody 16.11 (№130): условия проверяются все, минус-оберег цели гасит только оберег бьющего, а перевес ловкости всё равно даёт попадание. Так не бывает боя, где обе стороны не могут попасть. Параметры strike.dodge* ниже работают, только если edge.enabled выключить.',
          inputs: ['ЛВК защитника', 'МТК атакующего', 'точность оружия', 'обереги уворота'],
          params: [
            p('strike.dodgeBase', B.strike.dodgeBase, 'уворот при равных характеристиках'),
            p('strike.dodgeSpread', B.strike.dodgeSpread, 'насколько решает перевес ловкости'),
            p('strike.dodgeMin', B.strike.dodgeMin, 'нижний предел'),
            p('strike.dodgeMax', B.strike.dodgeMax, 'верхний предел: увернуться всегда нельзя'),
            p('strike.baseWeaponAccuracy', B.strike.baseWeaponAccuracy, 'точность оружия сверх этой мешает увернуться'),
            p('strike.statSoftener', B.strike.statSoftener, 'добавка в знаменатель перевеса: смягчает малые характеристики'),
          ],
          source: 'modules/battles/battle.formulas.ts → calcDodgeChance',
        },
        {
          id: 'battle.block',
          title: 'Шанс блока и его сила',
          formula: 'шанс = ограничить(0.10 + REA_защ/(REA_атак+REA_защ) × 0.40, …, 0.80); успешный блок пропускает 35% урона',
          what: 'Примет ли защитник удар на блок и сколько урона просочится.',
          affects: 'В зональном бою блоки выставляет сам игрок: удар в закрытую зону гасится целиком. Удачный (перевес фарта) пробивает одиночный блок, двойной держит. Крит блок не пробивает. Антифарт блокера держит удар мимо блока. Ответка — по перевесу реакции. Параметры blockChance ниже от прежней формулы и в зональном бою не участвуют.',
          inputs: ['REA обеих сторон', 'LUCK атакующего (пробитие)'],
          params: [
            p('blockChance.base', B.blockChance.base, 'базовый шанс блока'),
            p('blockChance.reactionRatioMult', B.blockChance.reactionRatioMult, 'вес отношения реакций'),
            p('blockChance.blockReduction', B.blockChance.blockReduction, 'какая доля урона проходит сквозь блок'),
            p('blockChance.max', B.blockChance.max, 'потолок'),
            p('blockChance.luckPierceMult', B.blockChance.luckPierceMult, 'удача атакующего пробивает блок'),
          ],
          source: 'modules/battles/battle.formulas.ts:160',
        },
        {
          id: 'battle.crit',
          title: 'Критический удар',
          formula: `шанс = ${B.edge.critMid * 100}% ± разница агрессии/(2 × ${B.edge.statGap}) ± разница оберегов крита/(2 × ${B.edge.charmGap * 100}%); перевес на порог — 100% или 0%; множитель ${B.crit.multiplierBase}`,
          what: 'Шанс и сила критического удара.',
          affects: 'Агрессия против агрессии, оберег крита цели защищает. Крит сквозь уворот: минус-оберег крита у бьющего больше и агрессия выше. Крит и удачный вместе — крито-удачный. Параметры strike.crit* ниже работают, только если edge.enabled выключить.',
          inputs: ['АГР обеих сторон', 'обереги крита'],
          params: [
            p('strike.critBase', B.strike.critBase, 'крит при равной агрессии'),
            p('strike.critSpread', B.strike.critSpread, 'насколько решает перевес агрессии'),
            p('strike.critMin', B.strike.critMin, 'нижний предел'),
            p('strike.critMax', B.strike.critMax, 'верхний предел'),
            p('crit.multiplierBase', B.crit.multiplierBase, 'во сколько раз крит больнее'),
          ],
          source: 'modules/battles/battle.formulas.ts → calcCritChance',
        },
        {
          id: 'battle.damage',
          title: 'Урон до брони',
          formula: 'атака в HP = (оружие в HP × владение + СИЛ × вклад силы в HP + бонус в HP) × исходящий эффект',
          what: 'Урон до брони.',
          affects: 'Сила и оружие складываются в шкале HP. Владение оружием даёт до +50% к вкладу оружия. Параметры справочника хранятся в исходных единицах.',
          inputs: ['урон оружия', 'эффективное владение', 'СИЛ'],
          params: [
            p('strike.strCoeff', B.strike.strCoeff, 'вклад силы в единицах справочника'),
            p('damage.wskBase', B.damage.wskBase, 'множитель без навыка — ровно 100%'),
            p('damage.wskPerLevel', B.damage.wskPerLevel, 'прибавка за уровень до 20-го'),
            p('damage.wskPerLevelOver20', B.damage.wskPerLevelOver20, 'после 20-го растёт медленнее'),
            p('damage.wskCap', B.damage.wskCap, 'потолок множителя владения'),
          ],
          source: 'modules/battles/battle.formulas.ts → calcRawDamage',
        },
        {
          id: 'battle.armor',
          title: 'Броня',
          formula: `урон в HP = (атака в HP − броня в HP, если она сработала) × разброс(1 ± ${B.strike.spread}), не меньше 0; шанс срабатывания = ${B.strike.armorChanceBase} + ${Math.round((B.strike.armorChanceFull - B.strike.armorChanceBase) * 100) / 100} × мастерство_защиты/${(B.strike.defenseFullAt ?? 2.5) * 100}%, не больше ${B.strike.armorChanceFull}`,
          what: 'Во что превращается урон на защите.',
          affects: 'Броня зоны и вклад выносливости вычитаются из атаки в HP. Вещь без зоны делит свою броню на все зоны. На красной зоне броня вещи не действует.',
          inputs: ['урон до брони', 'броня зоны', 'ВЫН защитника', 'уровень защитника'],
          params: [
            p('strike.endArmor', B.strike.endArmor, 'броня за единицу выносливости в единицах справочника'),
            p('strike.armorPerPoint', B.strike.armorPerPoint, 'броня за очко вещи в единицах справочника'),
            p('strike.defenseFullAt', B.strike.defenseFullAt, 'мастерство защиты, при котором шанс брони наибольший (2.5 = 250%)'),
            p('strike.armorChanceBase', B.strike.armorChanceBase, 'шанс, что броня сработает, без мастерства защиты'),
            p('strike.armorChanceFull', B.strike.armorChanceFull, 'наибольший шанс, что броня сработает'),
            p('strike.spread', B.strike.spread, 'разброс удара в обе стороны'),
            p('damage.minFinalDamage', B.damage.minFinalDamage, 'меньше этого удар не бывает'),
          ],
          source: 'modules/battles/battle.formulas.ts → calcArmorFlat',
        },
        {
          id: 'battle.antimastery',
          title: 'Антимастерство',
          formula: 'эффективный_навык = навык_атакующего − антинавык_защитника × 0.5, не ниже 0',
          what: 'Насколько контр-навык защитника обесценивает владение оружием атакующего.',
          affects: 'Единственное место, где применяется антимастерство. Второй слой (отдельная скидка на урон тем же числом) был удалён 04.09.2026: из-за него специалист проигрывал 91% дуэлей вместо ≤60%.',
          inputs: ['уровень владения атакующего', 'антинавык защитника'],
          params: [
            p('weaponSkill.antiSkillReductionPerLevel', B.weaponSkill.antiSkillReductionPerLevel, 'уровень антинавыка съедает пол-уровня владения'),
          ],
          source: 'modules/battles/battle.formulas.ts:64',
        },
        {
          id: 'battle.freeze',
          title: 'Пропуск хода и заморозка',
          formula: 'на ход 60 секунд; не сходил — стоит без ударов и блоков; второй пропуск за бой (даже не подряд) — замёрз до конца боя: за него сразу ходит таймер, ни ходить, ни сдаться он не может',
          what: 'Что бывает с бойцом, который не делает ход.',
          affects: 'Дима 15.11, без сдачи с 24.12. Раньше за пропуск ставилась полная защита. Замёрзший не задерживает раунд. В журнале «пропустил ход и стоит» и «замёрз до конца боя».',
          inputs: ['пропущенные ходы за бой'],
          params: [],
          source: 'modules/battles/battle-timeout.ts → FREEZE_AFTER_MISSED',
        },
        {
          id: 'battle.injuries',
          title: 'Травмы после боёв на Стрелках',
          formula: 'победитель — без травм; проигравший — бросок: лёгкая, средняя, тяжёлая или реанимация по своим шансам, на остаток — целым; ничья — без травм',
          what: 'Документ Димы v8, раздел I, шансы — Дима 25.11. Лёгкая и средняя режут урон, уворот и опыт; с тяжёлой бои закрыты, и напасть нельзя; из реанимации закрыто всё.',
          affects: 'Лечение: травмпункт больницы (₽ и ожидание) и ЧМЦ (доллары, сразу, лёгкую не берёт). Осады, налёты, войны за район и боты травм не дают.',
          inputs: ['исход боя'],
          params: [
            p('injuries.lightMinutes', B.injuries.lightMinutes, 'лёгкая держится, мин'),
            p('injuries.mediumMinutes', B.injuries.mediumMinutes, 'средняя держится, мин'),
            p('injuries.heavyMinutes', B.injuries.heavyMinutes, 'тяжёлая держится, мин'),
            p('injuries.lightPenalty', B.injuries.lightPenalty, 'лёгкая: минус к урону и увороту, доля'),
            p('injuries.mediumPenalty', B.injuries.mediumPenalty, 'средняя: минус к урону и увороту, доля'),
            p('injuries.lightExp', B.injuries.lightExp, 'лёгкая: множитель опыта за бой'),
            p('injuries.mediumExp', B.injuries.mediumExp, 'средняя: множитель опыта за бой'),
            p('injuries.lightHospitalRub', B.injuries.lightHospitalRub, 'травмпункт, лёгкая, ₽'),
            p('injuries.mediumHospitalRub', B.injuries.mediumHospitalRub, 'травмпункт, средняя, ₽'),
            p('injuries.heavyHospitalRub', B.injuries.heavyHospitalRub, 'травмпункт, тяжёлая, ₽'),
            p('injuries.lightHospitalWaitMinutes', B.injuries.lightHospitalWaitMinutes, 'травмпункт, лёгкая: ожидание, мин'),
            p('injuries.mediumHospitalWaitMinutes', B.injuries.mediumHospitalWaitMinutes, 'травмпункт, средняя: ожидание, мин'),
            p('injuries.heavyHospitalWaitMinutes', B.injuries.heavyHospitalWaitMinutes, 'травмпункт, тяжёлая: ожидание, мин'),
            p('injuries.mediumClinicUsd', B.injuries.mediumClinicUsd, 'ЧМЦ, средняя, $'),
            p('injuries.heavyClinicUsd', B.injuries.heavyClinicUsd, 'ЧМЦ, тяжёлая, $'),
            p('injuries.loserLight', B.injuries.loserLight, 'проигравший: лёгкая, %'),
            p('injuries.loserMedium', B.injuries.loserMedium, 'проигравший: средняя, %'),
            p('injuries.loserHeavy', B.injuries.loserHeavy, 'проигравший: тяжёлая, %'),
            p('injuries.loserCritical', B.injuries.loserCritical, 'проигравший: реанимация (критическое), %'),
          ],
          source: 'modules/battles/injuries.formulas.ts',
        },
        {
          id: 'battle.ambush',
          title: 'Засада, реанимация и общак',
          formula: 'шанс засады = середина + (ловкость нападающего − ловкость цели) × шаг, травмы сторон двигают шанс, в пределах; успех — цель в критическом, провал — нападающий; второе критическое за сутки — кома',
          what: 'Документ Димы v8, разделы 7–9 и 12. Бинокль из подпольной лавки, цель должна быть в сети и в том же месте. На тяжело травмированных и новичков не нападают.',
          affects: 'Из реанимации нельзя драться, работать, торговать и ходить. Отлёжку сокращают сам пациент (₽), ЧМЦ ($) и общак бригады по авторитету; ниже минимума от начала состояния — нельзя. «Пассажиру» помощь в долг.',
          inputs: ['ловкость сторон', 'травмы сторон', 'авторитет', 'долг перед общаком'],
          params: [
            p('injuries.binocularsRub', B.injuries.binocularsRub, 'бинокль в подпольной лавке, ₽'),
            p('injuries.binocularsMax', B.injuries.binocularsMax, 'биноклей в карманах, не больше'),
            p('injuries.ambushBase', B.injuries.ambushBase, 'шанс засады в середине'),
            p('injuries.ambushAgiStep', B.injuries.ambushAgiStep, 'шанс за единицу разницы ловкости'),
            p('injuries.ambushMin', B.injuries.ambushMin, 'шанс засады не ниже'),
            p('injuries.ambushMax', B.injuries.ambushMax, 'шанс засады не выше'),
            p('injuries.ambushOnlineMinutes', B.injuries.ambushOnlineMinutes, 'цель в сети: была не позже, мин'),
            p('injuries.ambushMinLevel', B.injuries.ambushMinLevel, 'засады с боевого уровня (и на цель тоже)'),
            p('injuries.criticalMinutes', B.injuries.criticalMinutes, 'критическое держится, мин'),
            p('injuries.criticalFloorMinutes', B.injuries.criticalFloorMinutes, 'критическое: минимум отлёжки, мин'),
            p('injuries.comaMinutes', B.injuries.comaMinutes, 'кома держится, мин'),
            p('injuries.comaFloorMinutes', B.injuries.comaFloorMinutes, 'кома: минимум отлёжки, мин'),
            p('injuries.comaWindowHours', B.injuries.comaWindowHours, 'второе критическое за столько часов — кома'),
            p('injuries.criticalSelfRub', B.injuries.criticalSelfRub, 'реанимация, критическое: заявка пациента, ₽'),
            p('injuries.criticalSelfMinutes', B.injuries.criticalSelfMinutes, 'реанимация, критическое: минус мин'),
            p('injuries.comaSelfRub', B.injuries.comaSelfRub, 'реанимация, кома: заявка пациента, ₽'),
            p('injuries.comaSelfMinutes', B.injuries.comaSelfMinutes, 'реанимация, кома: минус мин'),
            p('injuries.criticalClinicUsd', B.injuries.criticalClinicUsd, 'ЧМЦ, критическое, $'),
            p('injuries.criticalClinicMinutes', B.injuries.criticalClinicMinutes, 'ЧМЦ, критическое: минус мин'),
            p('injuries.comaClinicUsd', B.injuries.comaClinicUsd, 'ЧМЦ, кома, $'),
            p('injuries.comaClinicMinutes', B.injuries.comaClinicMinutes, 'ЧМЦ, кома: минус мин'),
            p('injuries.clinicMaxPerState', B.injuries.clinicMaxPerState, 'ЧМЦ: заявок на одно состояние'),
            p('injuries.criticalAidRub', B.injuries.criticalAidRub, 'общак, критическое: заявка, ₽'),
            p('injuries.criticalAidMinutes', B.injuries.criticalAidMinutes, 'общак, критическое: минус мин'),
            p('injuries.comaAidRub', B.injuries.comaAidRub, 'общак, кома: заявка, ₽'),
            p('injuries.comaAidMinutes', B.injuries.comaAidMinutes, 'общак, кома: минус мин'),
            p('injuries.aidCooldownMinutes', B.injuries.aidCooldownMinutes, 'общак: одна заявка в столько минут'),
            p('injuries.authorityOwn', B.injuries.authorityOwn, 'авторитет «Свой» с очков'),
            p('injuries.authorityFighter', B.injuries.authorityFighter, 'авторитет «Боец» с очков'),
            p('injuries.authorityTrusted', B.injuries.authorityTrusted, 'авторитет «Проверенный» с очков'),
            p('injuries.criticalAidPassenger', B.injuries.criticalAidPassenger, 'критическое: заявок «Пассажиру» (в долг)'),
            p('injuries.criticalAidOwn', B.injuries.criticalAidOwn, 'критическое: заявок «Своему»'),
            p('injuries.criticalAidFighter', B.injuries.criticalAidFighter, 'критическое: заявок «Бойцу»'),
            p('injuries.criticalAidTrusted', B.injuries.criticalAidTrusted, 'критическое: заявок «Проверенному»'),
            p('injuries.comaAidPassenger', B.injuries.comaAidPassenger, 'кома: заявок «Пассажиру» (в долг)'),
            p('injuries.comaAidOwn', B.injuries.comaAidOwn, 'кома: заявок «Своему»'),
            p('injuries.comaAidFighter', B.injuries.comaAidFighter, 'кома: заявок «Бойцу»'),
            p('injuries.comaAidTrusted', B.injuries.comaAidTrusted, 'кома: заявок «Проверенному»'),
            p('injuries.authorityDefend', B.injuries.authorityDefend, 'авторитет: участие в защите дома'),
            p('injuries.authorityDefendWin', B.injuries.authorityDefendWin, 'авторитет: успешная защита дома'),
            p('injuries.authorityAttack', B.injuries.authorityAttack, 'авторитет: участие в осаде чужого дома'),
            p('injuries.authorityAttackWin', B.injuries.authorityAttackWin, 'авторитет: взятый дом'),
            p('injuries.authorityPer1000', B.injuries.authorityPer1000, 'авторитет за каждую 1000 ₽ взноса'),
          ],
          source: 'modules/battles/ambush.service.ts, hospital.service.ts',
        },
      ],
    },

    {
      id: 'exp',
      title: 'Опыт и уровни',
      intro: 'Независимые ветки: боевая, экономическая, производственная и владение оружием. Ни одна не заменяет другую — вкладываться приходится отдельно.',
      formulas: [
        {
          id: 'rating.points',
          title: 'Рейтинг персонажа',
          formula: 'рейтинг = очки × цена очка',
          what: 'Одно число силы бойца: в профиле, в досье боя, при делении хаотичного боя на стороны и в опыте за бой.',
          affects: 'Очко = 1 стат (кроме меткости), 5% оберега или мастерства, очко урона оружия или брони, бафы собаки, еды и выпивки.',
          inputs: ['статы', 'надетое с улучшениями и камнями', 'собака', 'действующие эффекты'],
          params: [
            p('rating.perPoint', B.rating.perPoint, 'рейтинг за одно очко'),
          ],
          source: 'modules/battles/exp-rating.ts',
        },
        {
          id: 'exp.battle',
          title: 'Опыт за бой',
          formula: 'опыт × коэффициент_результата × коэффициент_разницы_уровней × антифарм_ботов',
          what: 'Сколько боевого опыта даёт схватка.',
          affects: 'Победа в PvP даёт полный опыт, поражение — пятую часть, PvE вдвое меньше победы. Разница уровней от 15 обнуляет опыт совсем: бить слабых бессмысленно.',
          inputs: ['результат боя', 'разница уровней', 'сколько раз этого бота уже били сегодня'],
          params: [
            p('battleExp.resultCoeff', B.battleExp.resultCoeff, 'цена победы, поражения и ничьей'),
            p('battleExp.levelDiffCoeff', B.battleExp.levelDiffCoeff, 'таблица «разница уровней → доля опыта»'),
            p('battleExp.pveDailyPenaltyPerKill', B.battleExp.pveDailyPenaltyPerKill, 'каждое повторное убийство бота дешевле'),
            p('battleExp.pveDailyMin', B.battleExp.pveDailyMin, 'ниже этой доли не падает'),
            p('antiAbuse.repeatBattleShare', B.antiAbuse.repeatBattleShare, 'повторный бой той же пары за сутки'),
          ],
          source: 'config/balance.config.ts → battleExp',
        },
        {
          id: 'exp.levels',
          title: 'Пороги уровней',
          formula: 'таблица порогов: боевой 0, 5, 15, 37, 76… до 30 000; экономический 0, 1250, 3864… до 8.5 млн',
          what: 'Сколько опыта нужно на следующий уровень.',
          affects: 'Задаёт темп всей игры. Боевой уровень открывает бригаду (с 5-го) и заявки на районы (с 3-го), экономический — торговлю и производство.',
          inputs: ['накопленный опыт'],
          params: [
            p('battleExp.levelThresholds', B.battleExp.levelThresholds, 'боевые уровни'),
            p('economicExp.levelThresholds', B.economicExp.levelThresholds, 'экономические уровни'),
            p('weaponSkill.expThresholds', B.weaponSkill.expThresholds, 'владение оружием'),
            p('battleExp.statPointsPerLevel', B.battleExp.statPointsPerLevel, 'очки характеристик за уровень'),
          ],
          source: 'config/balance.config.ts → battleExp / economicExp / weaponSkill',
        },
        {
          id: 'exp.economic',
          title: 'Экономический опыт',
          formula: `опыт = полученная сумма × ${B.economicExp.turnoverRate} (вещь или сырьё государству, продажа на рынке); новый уровень: сила +${B.economicExp.strPerLevel}, премия ${B.economicExp.levelMoney.toLocaleString('ru-RU')} ₽`,
          what: 'Опыт за торговые операции (книга «Ревизия 2», с 28.10).',
          affects: 'Растёт от оборота, а не от прибыли: возить дёшево и много выгоднее для уровня, чем продать одну дорогую вещь.',
          inputs: ['сумма сделки'],
          params: [
            p('economicExp.turnoverRate', B.economicExp.turnoverRate, 'доля оборота в опыт'),
            p('economicExp.levelMoney', B.economicExp.levelMoney, 'премия деньгами за каждый уровень'),
            p('economicExp.strPerLevel', B.economicExp.strPerLevel, 'сила за уровень'),
          ],
          source: 'modules/market/market.formulas.ts',
        },
        {
          id: 'exp.production',
          title: 'Производственный уровень',
          formula: `опыт = весь опыт профессий (смены, крафт в цехах, урожай); порог уровня L = 3000 × e^(0,3 × (L − 1)) × L^0,9; за уровень выносливость +${B.productionLevel.endPerLevel} и ${B.productionLevel.levelMoney.toLocaleString('ru-RU')} ₽, каждые ${B.productionLevel.shiftEveryLevels} уровней смена в день сверху`,
          what: 'Третья линия прокачки рядом с боевой и экономической (№128).',
          affects: 'Дима 16.11: опыт в 10 раз медленнее, чем при запуске уровня, темп как у экономического. Уровень не падает. Выносливость поднимает здоровье и броню.',
          inputs: ['опыт профессий'],
          params: [
            p('productionLevel.levelThresholds', B.productionLevel.levelThresholds, 'пороги уровней'),
            p('productionLevel.levelMoney', B.productionLevel.levelMoney, 'премия за уровень'),
            p('productionLevel.endPerLevel', B.productionLevel.endPerLevel, 'выносливость за уровень'),
            p('productionLevel.shiftEveryLevels', B.productionLevel.shiftEveryLevels, 'раз в сколько уровней смена в день сверху'),
          ],
          source: 'modules/professions/production-level.ts',
        },
      ],
    },

    {
      id: 'work',
      title: 'Работа и зарплата',
      intro: 'Главный законный источник денег в игре. Здесь же стоит основной ограничитель фарма — усталость и суточный бюджет смен.',
      formulas: [
        {
          id: 'work.salary',
          title: 'Зарплата за смену',
          formula: 'оклад × уровень_объекта × эффективность_рабочего × случайно(0.9…1.1) × усталость, но не больше оклад × 3',
          what: 'Сколько платят за одну отработанную смену.',
          affects: 'Основной кран денег в экономике. Потолок в три оклада не даёт связке «высокий объект + высокая профессия» разогнать выплату бесконечно.',
          inputs: ['базовый оклад объекта', 'уровень объекта', 'уровень профессии', 'номер смены за сутки'],
          params: [
            p('economy.work.objectLevelStep', B.economy.work.objectLevelStep, 'прибавка за каждый уровень объекта'),
            p('economy.work.efficiencyPerProfessionLevel', B.economy.work.efficiencyPerProfessionLevel, 'за уровень профессии'),
            p('economy.work.salaryRandomMin', B.economy.work.salaryRandomMin, 'нижняя граница разброса'),
            p('economy.work.salaryRandomMax', B.economy.work.salaryRandomMax, 'верхняя граница разброса'),
            p('economy.work.salaryCapMultiplier', B.economy.work.salaryCapMultiplier, 'жёсткий потолок в окладах'),
          ],
          source: 'modules/work/work.formulas.ts:31',
        },
        {
          id: 'work.fatigue',
          title: 'Усталость за сутки',
          formula: 'коэффициент = максимум(0.20, 1 − (номер_смены − 1) × 0.20)',
          what: 'Насколько дешевеет каждая следующая смена за сутки.',
          affects: 'Вторая смена даёт 80% ставки, третья 60%, пятая и дальше — 20%. Осознанное отклонение от ТЗ: без него восемь смен подряд превращают работу в ровный кран денег.',
          inputs: ['номер смены за сутки'],
          params: [
            p('economy.work.salaryFatigueStep', B.economy.work.salaryFatigueStep, 'на сколько дешевеет каждая следующая'),
            p('economy.work.salaryFatigueFloor', B.economy.work.salaryFatigueFloor, 'ниже этой доли не падает'),
            p('economy.work.minHpShare', B.economy.work.minHpShare, 'доля здоровья для выхода на смену, 0 — без проверки'),
            p('economy.work.restMinutesAfterShift', B.economy.work.restMinutesAfterShift, 'минут отдыха после закрытой смены до следующей'),
          ],
          source: 'modules/work/work.formulas.ts:26',
        },
        {
          id: 'work.budget',
          title: 'Суточный бюджет смен',
          formula: `пускать, пока смен_сегодня < ${B.economy.work.dailyShiftLimit} (+ подписка, + смена за каждые ${B.productionLevel.shiftEveryLevels} производственных уровней) И минут_сегодня + смена ≤ ${B.economy.work.dailyShiftMinutes}`,
          what: 'Сколько всего можно отработать за UTC-сутки.',
          affects: 'Потолок двойной намеренно: только по числу смен нельзя — на объекте с полуторачасовой сменой выходило бы вдвое больше времени, чем на получасовом.',
          inputs: ['смены за сегодня', 'минуты за сегодня', 'длительность следующей'],
          params: [
            p('economy.work.dailyShiftLimit', B.economy.work.dailyShiftLimit, 'смен в сутки'),
            p('economy.work.dailyShiftMinutes', B.economy.work.dailyShiftMinutes, 'минут в сутки'),
            p('economy.work.realShiftMinutes', B.economy.work.realShiftMinutes, 'смена длится на деле, минут (0 — как у объекта)'),
            p('strategy.premium.dailyShiftCap', B.strategy.premium.dailyShiftCap, 'потолок для подписчика'),
            p('strategy.helper.dailyShiftCap', B.strategy.helper.dailyShiftCap, 'сколько смен закрывает помощник'),
            p('strategy.helper.rentFirstRub', B.strategy.helper.rentFirstRub, 'аренда первого помощника, рублей'),
            p('strategy.helper.rentDays', B.strategy.helper.rentDays, 'срок аренды первого помощника, дней'),
            p('strategy.helper.priceSecondUsd', B.strategy.helper.priceSecondUsd, 'второй помощник разово, долларов'),
          ],
          source: 'modules/work/work.formulas.ts:77',
        },
        {
          id: 'payments.price',
          title: 'Цена доллара на сайте',
          formula: 'к оплате = доллары × цена в копейках × (1 − скидка)',
          what: 'Сколько рублей игрок платит картой или СБП за пакет долларов.',
          affects: 'Меняется сразу для новых покупок; оплаченные по старой цене не пересчитываются.',
          inputs: ['пакет долларов'],
          params: [
            p('payments.dollarPriceKopecks', B.payments.dollarPriceKopecks, 'цена 1 $ в копейках (650 = 6,5 ₽)'),
            p('payments.discounts', B.payments.discounts, 'скидки: [от скольки $, процент]'),
            p('payments.minDollars', B.payments.minDollars, 'меньше этого за раз купить нельзя'),
            p('payments.maxDollars', B.payments.maxDollars, 'больше этого за раз — через поддержку'),
          ],
          source: 'modules/payments/payments.service.ts',
        },
      ],
    },

    {
      id: 'production',
      title: 'Производство',
      intro: 'Цепочка переделов: сбор → переработка → сборка. Труд со смен закрывает циклы, циклы дают продукцию по рецепту.',
      formulas: [
        {
          id: 'production.cycle',
          title: 'Труд и циклы',
          formula: 'труд = минуты_смены × эффективность; цикл закрывается, когда труда набралось на рецепт',
          what: 'Как отработанное время превращается в продукцию.',
          affects: 'Связывает работу с производством: объект не производит сам по себе, за него работают люди. Инструмент высшего разряда ускоряет цикл на 15%.',
          inputs: ['минуты смены', 'уровень профессии', 'разряд инструмента'],
          params: [
            p('economy.production.cycleTickSeconds', B.economy.production.cycleTickSeconds, 'как часто воркер двигает циклы'),
            p('economy.production.equipmentTierSpeedBonus', B.economy.production.equipmentTierSpeedBonus, 'ускорение от разряда оснастки'),
            p('economy.production.equipmentWearPerCycle', B.economy.production.equipmentWearPerCycle, 'износ оснастки за цикл'),
            p('economy.production.laborTimeoutHours', B.economy.production.laborTimeoutHours, 'через сколько сгорает незакрытый труд'),
          ],
          source: 'modules/production/cycle.formulas.ts',
        },
        {
          id: 'production.owner',
          title: 'Владение объектом',
          formula: 'у государства объект покупается за $; вывод прибыли облагается 5%; перепродажа возвращает половину цены в той валюте, в которой объект куплен',
          what: 'Правила владения производственным объектом.',
          affects: 'Объектов на персонажа не больше двух — иначе один игрок скупает передел целиком. Смена профиля объекта стоит денег и трёх часов простоя, чтобы под каждый заказ не переключались туда-сюда.',
          inputs: ['баланс объекта', 'цена объекта'],
          params: [
            p('economy.production.maxObjectsPerCharacter', B.economy.production.maxObjectsPerCharacter, 'объектов в одни руки'),
            p('economy.production.objectWithdrawTaxRate', B.economy.production.objectWithdrawTaxRate, 'налог на вывод прибыли'),
            p('economy.production.objectResaleRate', B.economy.production.objectResaleRate, 'сколько вернут при продаже'),
            p('economy.production.objectPriceUsd', B.economy.production.objectPriceUsd, 'цена объекта у государства, долларов'),
            p('economy.production.objectLevel2PriceUsd', B.economy.production.objectLevel2PriceUsd, 'улучшение цеха до 2 уровня, долларов'),
            p('economy.production.cyclesAtLevel2', B.economy.production.cyclesAtLevel2, 'сколько рецептов сразу у цеха 2 уровня'),
            p('economy.production.profileSwitchCost', B.economy.production.profileSwitchCost, 'смена профиля объекта'),
            p('economy.production.profileSwitchMinutes', B.economy.production.profileSwitchMinutes, 'простой при смене профиля'),
            p('strategy.clanObjects.base', B.strategy.clanObjects.base, 'объектов у бригады без районов'),
            p('strategy.clanObjects.perTerritory', B.strategy.clanObjects.perTerritory, 'плюс за каждый район'),
          ],
          source: 'modules/production/ownership.formulas.ts',
        },
      ],
    },

    {
      id: 'money',
      title: 'Рынок, ремонт, улучшения',
      intro: 'Стоки денежной массы: всё, что уходит из экономики. Их доля от эмиссии — главный показатель здоровья: цель не ниже 40%.',
      formulas: [
        {
          id: 'money.market',
          title: 'Рынок игроков',
          formula: `выставление ${B.economy.market.listingFeeRate > 0 ? `= максимум(${B.economy.market.listingFeeMin}, цена × ${B.economy.market.listingFeeRate * 100}%)` : 'бесплатно'}; при продаже налог ${B.economy.market.saleTaxRate * 100}%; цена сырья за штуку от затрат × ${B.economy.market.craftPriceMin} до затрат × ${B.economy.market.craftPriceMax} (затраты — госцены входов рецепта, у добываемого — госцена)`,
          what: 'Комиссии барахолки.',
          affects: 'Дима 16.11: выставлять бесплатно, с продажи 10%. Сток только со сделки. Вилка цены (Дима 15–16.11) не даёт продавать сырьё в убыток себе и задирать цену.',
          inputs: ['цена лота'],
          params: [
            p('economy.market.listingFeeRate', B.economy.market.listingFeeRate, 'комиссия за выставление'),
            p('economy.market.listingFeeMin', B.economy.market.listingFeeMin, 'минимальная комиссия'),
            p('economy.market.saleTaxRate', B.economy.market.saleTaxRate, 'налог с продажи'),
            p('economy.market.clanDiscountFromSeller', B.economy.market.clanDiscountFromSeller, 'скидку своей бригаде и союзнику платит продавец (иначе игра)'),
            p('economy.market.listingDurationHours', B.economy.market.listingDurationHours, 'сколько живёт лот'),
            p('economy.exchange.buyRate', B.economy.exchange.buyRate, 'обменник: рублей за покупку 1 $'),
            p('economy.exchange.sellRate', B.economy.exchange.sellRate, 'обменник: рублей за продажу 1 $'),
            p('economy.exchange.dailyBuyLimit', B.economy.exchange.dailyBuyLimit, 'обменник: сколько $ можно купить за сутки'),
            p('economy.market.maxActiveListings', B.economy.market.maxActiveListings, 'активных лотов на игрока, 0 — без ограничения'),
            p('economy.market.craftPriceMin', B.economy.market.craftPriceMin, 'крафтовое сырьё: не дешевле затрат × это (1.2 = +20%)'),
            p('economy.market.craftPriceMax', B.economy.market.craftPriceMax, 'крафтовое сырьё: не дороже затрат × это (2 = +100%)'),
          ],
          source: 'modules/market/market.formulas.ts',
        },
        {
          id: 'money.repair',
          title: 'Ремонт',
          formula: `ремонтная база / ${B.repair.baseCostDivider} × потерянная прочность × качество × улучшение × скидка, с округлением вверх`,
          what: 'Во сколько обходится починка вещи.',
          affects: 'Постоянный сток у всех, кто воюет. Дорогие и редкие вещи чинить дороже вдвое — качество умножает цену ремонта.',
          inputs: ['ремонтная база или базовая цена предмета', 'качество', 'потерянная прочность', 'уровень улучшения', 'скидка района'],
          params: [
            p('repair.baseCostDivider', B.repair.baseCostDivider, 'делитель цены за единицу прочности'),
            p('repair.qualityCoeff', B.repair.qualityCoeff, 'надбавка по качеству'),
            p('economy.production.repairDurabilityPerKit', B.economy.production.repairDurabilityPerKit, 'прочности за один ремкомплект'),
            p('repair.partsFractionInRub', B.repair.partsFractionInRub, 'неполный ремкомплект брать рублями по цене лавки (иначе целый комплект)'),
            p('durability.weaponLossPerBattle', B.durability.weaponLossPerBattle, 'износ оружия за атаку'),
            p('durability.armorLossPerHit', B.durability.armorLossPerHit, 'износ брони за попадание'),
          ],
          source: 'modules/repair/repair.formulas.ts',
        },
        {
          id: 'money.upgrades',
          title: 'Улучшения вещей',
          formula: 'цена = базовая × 0.15 × уровень^1.4 × качество; шанс = 0.90 − уровень × 0.12 + профессия × 0.01, в пределах 0.15…0.95',
          what: 'Сколько стоит и с какой вероятностью удаётся улучшение.',
          affects: 'Главный добровольный сток: цена растёт степенью, а шанс падает линейно. Профессия немного страхует. Пятый уровень — это уже 42% успеха при цене в семь раз выше первой.',
          inputs: ['базовая цена вещи', 'текущий уровень улучшений', 'уровень профессии'],
          params: [
            p('economy.namedItems.pointsPerLevel', B.economy.namedItems.pointsPerLevel, 'очков за уровень именной вещи'),
            p('economy.namedItems.levelPriceUsd', B.economy.namedItems.levelPriceUsd, 'цена уровня именной вещи, долларов'),
            p('economy.namedItems.percentPerPoint', B.economy.namedItems.percentPerPoint, 'процентов мастерства или оберега за очко'),
            p('economy.namedItems.damagePerPoint', B.economy.namedItems.damagePerPoint, 'единиц урона оружия за очко (мин. или макс.)'),
            p('economy.namedItems.maxLevel', B.economy.namedItems.maxLevel, 'потолок уровня именной вещи'),
            p('economy.upgrades.costRate', B.economy.upgrades.costRate, 'доля цены за первый уровень'),
            p('economy.upgrades.costPower', B.economy.upgrades.costPower, 'степень роста цены'),
            p('economy.upgrades.baseChance', B.economy.upgrades.baseChance, 'шанс на первом уровне'),
            p('economy.upgrades.chanceLossPerLevel', B.economy.upgrades.chanceLossPerLevel, 'сколько отнимает каждый уровень'),
            p('economy.upgrades.professionBonusPerLevel', B.economy.upgrades.professionBonusPerLevel, 'страховка от профессии'),
            p('economy.upgrades.minChance', B.economy.upgrades.minChance, 'ниже не опускается'),
          ],
          source: 'modules/upgrades/upgrades.formulas.ts',
        },
        {
          id: 'money.government',
          title: 'Государство',
          formula: `скупка сырья по ${B.economy.resources.governmentPayoutRate * 100}% базовой цены; выкуп вещей по ${B.shop.sellBackMultiplier * 100}%`,
          what: 'Цены государственной торговли.',
          affects: 'Пол цены для всей экономики: ниже государственной ставки продавать бессмысленно, поэтому рынок игроков держится выше. Госскупка — безлимитный кран денег, её ставка задаёт нижнюю границу инфляции.',
          inputs: ['базовая цена ресурса или вещи'],
          params: [
            p('economy.resources.governmentPayoutRate', B.economy.resources.governmentPayoutRate, 'доля цены при сдаче сырья'),
            p('shop.sellBackMultiplier', B.shop.sellBackMultiplier, 'доля цены при продаже вещи государству'),
            p('economy.tools.tiers', B.economy.tools.tiers, 'цены и ресурс оснастки по разрядам'),
          ],
          source: 'config/balance.config.ts → economy.resources / shop',
        },
      ],
    },

    {
      id: 'strategy',
      title: 'Бригады и районы',
      intro: 'Этап 4: клан как владелец районов. Содержание районов — крупнейший организованный сток денег, а авторитет не даёт брать город одними победами.',
      formulas: [
        {
          id: 'strategy.upkeep',
          title: 'Содержание районов',
          formula: 'первый район 2000 ₽/сутки, второй 5000 ₽/сутки; долг 10 000 гасит бонус, 25 000 отдаёт район',
          what: 'Во что бригаде обходится владение городом.',
          affects: 'Второй район дороже первого в 2.5 раза — расширение упирается в содержание, а не в силу. Бонус гаснет раньше, чем район теряется: у клана есть окно, чтобы увидеть проблему.',
          inputs: ['число районов', 'накопленный долг'],
          params: [
            p('strategy.territory.limit', B.strategy.territory.limit, 'районов на бригаду'),
            p('strategy.territory.upkeepTier1', B.strategy.territory.upkeepTier1, 'первый район'),
            p('strategy.territory.upkeepTier2', B.strategy.territory.upkeepTier2, 'второй район'),
            p('strategy.territory.upkeepDebtBonusOff', B.strategy.territory.upkeepDebtBonusOff, 'долг, при котором гаснет бонус'),
            p('strategy.territory.upkeepDebtRelease', B.strategy.territory.upkeepDebtRelease, 'долг, при котором район уходит'),
          ],
          source: 'modules/territories/territories.formulas.ts:46',
        },
        {
          id: 'strategy.claim',
          title: 'Заявка на район',
          formula: 'взнос 10 000 ₽ безвозвратно + 20 авторитета; состав от 5 бойцов не ниже 3-го боевого уровня',
          what: 'Что нужно, чтобы напасть на район.',
          affects: 'Взнос не возвращается намеренно: иначе заявка была бы бесплатной разведкой чужой обороны. Захват даёт 15 авторитета, а стоит 20 — одними победами город не удержать, нужна ещё и работа.',
          inputs: ['казна бригады', 'авторитет', 'состав'],
          params: [
            p('strategy.territory.claimFee', B.strategy.territory.claimFee, 'взнос за заявку'),
            p('strategy.authority.claimCost', B.strategy.authority.claimCost, 'авторитета за заявку'),
            p('strategy.authority.territoryWon', B.strategy.authority.territoryWon, 'за победу'),
            p('strategy.authority.territoryDefended', B.strategy.authority.territoryDefended, 'за оборону — больше: время выбирал не он'),
            p('strategy.territory.claimMinRoster', B.strategy.territory.claimMinRoster, 'минимум бойцов'),
            p('strategy.territory.protectionHours', B.strategy.territory.protectionHours, 'защита после захвата'),
            p('strategy.territory.claimClanCooldownHours', B.strategy.territory.claimClanCooldownHours, 'пауза между заявками бригады'),
          ],
          source: 'modules/territories/claims.service.ts',
        },
        {
          id: 'strategy.raid',
          title: 'Налёт на объект',
          formula: 'диверсия снимает 40 прочности; грабёж берёт 20% баланса, но не больше 8000 ₽; повтор не чаще раза в 72 часа',
          what: 'Что можно сделать с чужим производством.',
          affects: 'Потолок грабежа и пауза в трое суток не дают превратить чужой объект в постоянную кормушку. Объект игрока вне бригады не атакуется вовсе.',
          inputs: ['баланс объекта', 'прочность'],
          params: [
            p('strategy.objectAttack.sabotageDurabilityLoss', B.strategy.objectAttack.sabotageDurabilityLoss, 'урон прочности от диверсии'),
            p('strategy.objectAttack.robberyShare', B.strategy.objectAttack.robberyShare, 'доля баланса при грабеже'),
            p('strategy.objectAttack.robberyCap', B.strategy.objectAttack.robberyCap, 'потолок добычи'),
            p('strategy.objectAttack.cooldownHours', B.strategy.objectAttack.cooldownHours, 'пауза между налётами'),
            p('strategy.authority.robberyCost', B.strategy.authority.robberyCost, 'авторитета за грабёж'),
          ],
          source: 'modules/territories/object-attacks.service.ts',
        },
        {
          id: 'strategy.houseSiege',
          title: 'Осада дома бригады',
          formula: 'заявку подают главарь или зам; бой ровно через 72 часа; до 10 на сторону; взятие: −5% прочности и разгром на 7 суток; отбитая осада: травма нападавшим на сутки; повтор раз в неделю (бригаде и дому)',
          what: 'Как бригады нападают на дома друг друга — по образцу захвата замков в «Королях».',
          affects: 'Разгромленный дом и дом с прочностью 50% и ниже не дают бригаде бонусов района. Для проверки осады можно временно уменьшить срок до начала (leadHours).',
          inputs: ['время начала', 'кто в игре к началу', 'исход боя'],
          params: [
            p('strategy.houseSiege.leadHours', B.strategy.houseSiege.leadHours, 'бой через, часов после заявки'),
            p('strategy.houseSiege.maxPerSide', B.strategy.houseSiege.maxPerSide, 'бойцов на сторону'),
            p('strategy.houseSiege.durabilityLoss', B.strategy.houseSiege.durabilityLoss, 'потеря прочности при взятии, %'),
            p('strategy.houseSiege.razedDays', B.strategy.houseSiege.razedDays, 'разгром, суток'),
            p('strategy.houseSiege.traumaHours', B.strategy.houseSiege.traumaHours, 'травма нападавшим, часов'),
            p('strategy.houseSiege.cooldownDays', B.strategy.houseSiege.cooldownDays, 'пауза до следующей осады (бригаде и дому), суток'),
            p('strategy.houseSiege.repairCostPer10', B.strategy.houseSiege.repairCostPer10, 'ремонт за 10% прочности, ₽'),
          ],
          source: 'modules/clans/house-siege.service.ts',
        },
        {
          id: 'strategy.premium',
          title: 'Премиум и помощники',
          formula: 'подписка: ×1.5 к росту навыков, 16 смен вместо 12, 2 помощника; помощник работает с эффективностью 0.6',
          what: 'Что даёт платная подписка.',
          affects: 'Проверяется приёмкой: подписчик с двумя помощниками не должен превышать 130% дохода активного игрока — фактически 118%. Помощник работает только на объектах владельца и его бригады.',
          inputs: ['наличие подписки', 'число помощников'],
          params: [
            p('strategy.premium.skillMultiplier', B.strategy.premium.skillMultiplier, 'ускорение роста навыков'),
            p('strategy.premium.helperSlots', B.strategy.premium.helperSlots, 'слотов под помощников'),
            p('strategy.premium.renewDiscount', B.strategy.premium.renewDiscount, 'скидка на продление действующей подписки (0.05 = 5%)'),
            p('strategy.helper.efficiency', B.strategy.helper.efficiency, 'эффективность помощника'),
            p('strategy.helper.skillCap', B.strategy.helper.skillCap, 'потолок навыка помощника'),
            p('strategy.helper.dailyShiftCap', B.strategy.helper.dailyShiftCap, 'суточная норма помощника'),
          ],
          source: 'modules/premium/helpers.service.ts',
        },
        {
          id: 'dump',
          title: 'Свалка',
          formula: 'раскопка: сырьё по весам кучи или (шанс вещи) сломанная вещь из Госмагазина; норма в сутки, пауза между раскопками',
          what: 'Сколько можно рыться на Свалке и что там находят.',
          affects: 'Доход новичка сырьём. Мусорщик получает больше раскопок и шанс вещи за каждый уровень.',
          inputs: ['куча', 'профессия «Мусорщик» и её уровень'],
          params: [
            p('dump.cooldownSec', B.dump.cooldownSec, 'пауза между раскопками, сек'),
            p('dump.digsPerDay', B.dump.digsPerDay, 'раскопок в сутки'),
            p('dump.digsBonusScavenger', B.dump.digsBonusScavenger, 'раскопок сверху у Мусорщика'),
            p('dump.professionExpPerDig', B.dump.professionExpPerDig, 'опыт Мусорщика за раскопку'),
            p('dump.brokenChance', B.dump.brokenChance, 'шанс сломанной вещи (0.03 = 3%)'),
            p('dump.brokenChancePerLevel', B.dump.brokenChancePerLevel, 'прибавка к шансу вещи за уровень Мусорщика'),
            p('dump.brokenMaxPrice', B.dump.brokenMaxPrice, 'вещь не дороже, ₽'),
            ...B.dump.streakRewards.flatMap((row, i) => [
              p(`dump.streakRewards.${i}.days`, row.days, `серия, ступень ${i + 1}: дней подряд со всей нормой`),
              p(`dump.streakRewards.${i}.rub`, row.rub, `серия, ступень ${i + 1}: премия, ₽`),
            ]),
            p('dump.streakCycle', B.dump.streakCycle, 'серия по кругу после последней ступени'),
          ],
          source: 'modules/dump/dump.service.ts',
        },
        {
          id: 'outskirts',
          title: 'Пригород',
          formula: 'находки и боты появляются в случайных местах карты и возвращаются через случайное время; находка — сырьё по весам вида в мешок, на склад — у ворот; проигравший в нападении отдаёт мешок победителю; бот Б — по уровню игрока, бандит В — ступенью сильнее',
          what: 'Сколько всего лежит и бродит в Пригороде, как быстро возвращается и сколько можно поднять за сутки.',
          affects: 'Доход сырьём, бои с ботами за город и нападения игроков друг на друга.',
          inputs: ['боевой уровень игрока', 'вид находки', 'вид бота'],
          params: [
            p('outskirts.minLevel', B.outskirts.minLevel, 'с какого боевого уровня пускают'),
            p('outskirts.speed', B.outskirts.speed, 'скорость ходьбы, px в секунду'),
            p('outskirts.reach', B.outskirts.reach, 'с какого расстояния поднять / ударить / напасть, px'),
            p('outskirts.awayMin', B.outskirts.awayMin, 'свернул игру: столько минут стоит на карте «отошёл»'),
            p('outskirts.pickupsPerDay', B.outskirts.pickupsPerDay, 'находок в сутки (0 — без лимита)'),
            p('outskirts.nodes', B.outskirts.nodes, 'находок на карте разом'),
            p('outskirts.nodeRespawnMinSec', B.outskirts.nodeRespawnMinSec, 'находка вернётся не раньше, сек'),
            p('outskirts.nodeRespawnMaxSec', B.outskirts.nodeRespawnMaxSec, 'находка вернётся не позже, сек'),
            p('outskirts.bots', B.outskirts.bots, 'ботов на карте разом'),
            p('outskirts.ambushChance', B.outskirts.ambushChance, 'шанс, что на добытчика нападёт бот (0,05 = 5%)'),
            p('outskirts.botRespawnMinSec', B.outskirts.botRespawnMinSec, 'бот вернётся не раньше, сек'),
            p('outskirts.botRespawnMaxSec', B.outskirts.botRespawnMaxSec, 'бот вернётся не позже, сек'),
            p('outskirts.attackMaxLevelGap', B.outskirts.attackMaxLevelGap, 'на сколько уровней младше себя можно напасть'),
            p('outskirts.safeRadius', B.outskirts.safeRadius, 'у ворот не нападают: радиус от въезда, px'),
            p('outskirts.gateRadius', B.outskirts.gateRadius, 'у ворот можно уйти в город и сдать мешок: радиус, px'),
            p('outskirts.mineSec', B.outskirts.mineSec, 'сколько секунд добывать одну находку'),
            ...Object.entries(B.outskirts.finds).flatMap(([key, find]) => [
              p(`outskirts.finds.${key}.weight`, find.weight, `${find.name}: как часто появляется (вес)`),
              ...find.loot.flatMap((row, i) => [
                p(`outskirts.finds.${key}.loot.${i}.min`, row.min, `${find.name}: ${row.code}, от`),
                p(`outskirts.finds.${key}.loot.${i}.max`, row.max, `${find.name}: ${row.code}, до`),
                p(`outskirts.finds.${key}.loot.${i}.weight`, row.weight, `${find.name}: ${row.code}, вес`),
              ]),
            ]),
            ...Object.entries(B.outskirts.mobs).map(([key, mob]) => p(`outskirts.mobs.${key}.weight`, mob.weight, `${mob.name}: как часто появляется (вес)`)),
          ],
          source: 'modules/outskirts/outskirts.service.ts',
        },
      ],
    },

    {
      id: 'health',
      title: 'Пороги здоровья экономики',
      intro: 'Не механика игры, а её датчики. По этим числам ежедневный воркер решает, поднимать ли тревогу — они же показаны на дашборде.',
      formulas: [
        {
          id: 'health.alerts',
          title: 'Когда бить тревогу',
          formula: 'доля стоков < 40%, или рост M2 > 5% в сутки, или Джини > 0.75, или успех улучшений вне 45…85%',
          what: 'Условия, при которых экономика считается больной.',
          affects: 'Считается ежедневно в 03:00 UTC и складывается в снимок. Доля стоков ниже 40% означает, что денег печатается больше, чем сгорает, — это инфляция.',
          inputs: ['снимок метрик за сутки'],
          params: [
            p('economy.alerts.minSinkShare', B.economy.alerts.minSinkShare, 'минимальная доля стоков'),
            p('economy.alerts.maxDailyM2Growth', B.economy.alerts.maxDailyM2Growth, 'предел роста денежной массы'),
            p('economy.alerts.maxGini', B.economy.alerts.maxGini, 'предел расслоения игроков'),
            p('economy.alerts.minUpgradeSuccessRate', B.economy.alerts.minUpgradeSuccessRate, 'нижняя граница успеха улучшений'),
            p('economy.alerts.maxUpgradeSuccessRate', B.economy.alerts.maxUpgradeSuccessRate, 'верхняя граница'),
          ],
          source: 'workers/economy-metrics-daily.worker.ts',
        },
        {
          id: 'health.abuse',
          title: 'Жёсткие лимиты антиабуза',
          formula: 'между парой аккаунтов не больше 50 000 ₽ и 5 предметов в сутки; повторный бой той же пары — четверть опыта',
          what: 'Правила, которые работают молча и всегда.',
          affects: 'Это не наказание, а правила игры: они описаны игроку в ограничениях версии. Прямых передач денег в игре нет, единственный канал — рынок, поэтому лимит стоит там.',
          inputs: ['пара аккаунтов', 'сутки'],
          params: [
            p('antiAbuse.pairMoneyDailyCap', B.antiAbuse.pairMoneyDailyCap, 'денег между парой за сутки'),
            p('antiAbuse.pairItemsDailyCap', B.antiAbuse.pairItemsDailyCap, 'предметов между парой за сутки'),
            p('antiAbuse.repeatBattleShare', B.antiAbuse.repeatBattleShare, 'доля опыта за повторный бой'),
            p('economy.suspicious.priceRatioMin', B.economy.suspicious.priceRatioMin, 'подозрительно низкая цена лота'),
            p('economy.suspicious.priceRatioMax', B.economy.suspicious.priceRatioMax, 'подозрительно высокая'),
          ],
          source: 'modules/antiabuse/',
        },
      ],
    },
  ])
}

/** Подставляет разборы к тем формулам, для которых они описаны. */
function withExamples(groups: BalanceGroup[]): BalanceGroup[] {
  return groups.map(group => ({
    ...group,
    formulas: group.formulas.map(formula => {
      const build = BALANCE_EXAMPLES[formula.id]
      return build ? { ...formula, example: build() } : formula
    }),
  }))
}
