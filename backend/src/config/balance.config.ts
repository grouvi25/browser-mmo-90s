// =============================================================
// BALANCE CONFIG — все игровые коэффициенты в одном месте
// Из мастер-ТЗ раздел 17 (математическая модель)
// =============================================================

export const BalanceConfig = {
  // ── Этап 4: стратегический слой ──────────────────────────────
  // Числа и их вывод — docs/specs/stage-4/STAGE4_BALANCE.md.
  // Здесь только значения: ни одна константа не живёт в коде формул.
  strategy: {
    territory: {
      limit: 1,                    // территорий на клан
      upkeepTier1: 2000,           // ₽/сутки за первую
      upkeepTier2: 5000,           // ₽/сутки за вторую — в 2.5 раза дороже
      upkeepDebtBonusOff: 10000,   // долг: бонус района отключается
      upkeepDebtRelease: 25000,    // долг: район уходит в NEUTRAL
      protectionHours: 48,
      claimWindowHours: 6,
      claimClanCooldownHours: 24,
      defenceLockMinutes: 10,
      neutralClaimHours: 6,
      claimFee: 10000,             // безвозвратно
      // Подаёт главарь или зам, остальные встают кнопкой «Присоединиться» (правка 22.10).
      claimMinRoster: 1,
      claimMinBattleLevel: 3,
    },
    objectAttack: {
      sabotageDurabilityLoss: 40,
      robberyShare: 0.20,
      robberyCap: 8000,
      robberyMinBalance: 5000,
      cooldownHours: 72,
    },
    authority: {
      territoryWon: 15,
      territoryDefended: 20,       // оборона дороже атаки: время выбирал не он
      cycleCompleted: 1,
      shiftCompleted: 0.2,         // дробное намеренно: целое округлило бы в ноль
      territoryHeldDay: 2,
      claimCost: 0,                // Дима 04.12: «выключите авторитет для захвата территорий»; вернуть — 20 в админке
      sabotageCost: 12,
      robberyCost: 25,
    },
    // Осада дома бригады. Правка заказчика 22.10: «нападения на дома раз в
    // неделю; заявка, а бой ровно через 72 часа; до 10 человек в нападение
    // и до 10 в защиту». Взятие роняет прочность и громит дом на 7 суток,
    // отбитая осада даёт нападавшим травму.
    houseSiege: {
      leadHours: 72,          // бой ровно через столько после заявки
      maxPerSide: 10,
      durabilityLoss: 5,
      razedDays: 7,
      bonusesOffAtOrBelow: 50,
      traumaHours: 24,
      cooldownDays: 7,        // раз в неделю: и для нападающей бригады, и для дома
      repairCostPer10: 2000,  // ₽ из общака за 10% прочности
      wallNoteMaxLength: 200,
      wallNotesPerPlayer: 5,
    },
    clanObjects: { base: 2, perTerritory: 2 },
    // renewDiscount (Caesar №215, 03.12): продление действующей подписки дешевле на эту долю.
    premium: { skillMultiplier: 1.5, dailyShiftCap: 16, helperSlots: 2, loadoutSlots: 4, renewDiscount: 0.05 },
    helper: { efficiency: 0.6, maxCount: 2, skillCap: 3, skillRate: 0.5, dailyShiftCap: 6, rentFirstRub: 2000, rentDays: 30, priceSecondUsd: 100 },
    battleSwap: { weaponCostPoints: 1, armorCostTurn: true },
  },

  // ── Этап 5: антиабуз ────────────────────────────────────────
  //
  // Жёсткие лимиты работают молча, всегда и для всех. Это не наказание, а
  // правила игры, и они описываются игроку в разделе ограничений первой
  // версии. Обоснование чисел — docs/specs/stage-5/STAGE5_ANTIABUSE.md.
  //
  // Чего здесь НЕТ намеренно: коэффициента разницы уровней и лимита опыта с
  // ботов. И то и другое уже действует с Этапов 1–2
  // (`battleExp.levelDiffCoeff` и `pveDailyPenaltyPerKill` ниже), и заводить
  // второе правило поверх принятого баланса значило бы менять боёвку под
  // видом антиабуза.
  antiAbuse: {
    /// Второй и последующие бои той же пары за сутки дают эту долю опыта.
    repeatBattleShare: 0.25,
    /// Сколько денег один аккаунт может получить от другого за сутки.
    /// Прямых передач в игре нет — единственный канал это рынок.
    pairMoneyDailyCap: 50_000,
    /// И сколько предметов.
    pairItemsDailyCap: 5,
  },

  // ── Травмы после честных боёв (документ Димы v8, 24.11, этап 1) ──
  // Источник — только бои на Стрелках (дуэль и групповая заявка). Осады,
  // налёты и бои с ботами травм не дают. Критическое и кома — этап засад.
  injuries: {
    lightMinutes: 30,
    mediumMinutes: 60,
    heavyMinutes: 120,
    /// Минус к урону и увороту, доля.
    lightPenalty: 0.05,
    mediumPenalty: 0.10,
    /// Множитель опыта за любой бой, пока травма держится.
    lightExp: 0.2,
    mediumExp: 0.1,
    /// Травмпункт городской больницы: цена в ₽ и ожидание после оплаты.
    lightHospitalRub: 100,
    mediumHospitalRub: 250,
    heavyHospitalRub: 500,
    lightHospitalWaitMinutes: 5,
    mediumHospitalWaitMinutes: 10,
    heavyHospitalWaitMinutes: 10,
    /// ЧМЦ: в долларах, сразу готов. Лёгкую не принимает.
    mediumClinicUsd: 1,
    heavyClinicUsd: 2,
    /// Дима 25.11: победитель травм не получает. Проигравший — шансы ступеней, %;
    /// на остаток уходит без травмы. Реанимация — критическое состояние.
    loserLight: 20, loserMedium: 10, loserHeavy: 5, loserCritical: 2,

    // ── Этап 2: засада, критическое, кома, реанимация (разделы 7–9, 12) ──
    criticalMinutes: 240,
    /// Отлёжка не короче: от начала состояния.
    criticalFloorMinutes: 60,
    comaMinutes: 720,
    comaFloorMinutes: 240,
    /// Второе критическое за столько часов — кома.
    comaWindowHours: 24,
    /// Реанимация, платит сам пациент: ₽ за заявку и минус минут.
    criticalSelfRub: 2000, criticalSelfMinutes: 60,
    comaSelfRub: 3000, comaSelfMinutes: 120,
    /// ЧМЦ из реанимации: $ и минус минут, заявок на одно состояние.
    criticalClinicUsd: 30, criticalClinicMinutes: 180,
    comaClinicUsd: 50, comaClinicMinutes: 180,
    clinicMaxPerState: 1,
    /// Общак бригады: ₽ за заявку и минус минут, одна заявка в столько минут.
    criticalAidRub: 1000, criticalAidMinutes: 60,
    comaAidRub: 4000, comaAidMinutes: 120,
    aidCooldownMinutes: 30,
    /// Авторитет: пороги уровней «Свой», «Боец», «Проверенный».
    authorityOwn: 100, authorityFighter: 300, authorityTrusted: 600,
    /// Заявок из общака по уровням (Пассажир, Свой, Боец, Проверенный).
    criticalAidPassenger: 1, criticalAidOwn: 2, criticalAidFighter: 3, criticalAidTrusted: 3,
    comaAidPassenger: 1, comaAidOwn: 2, comaAidFighter: 3, comaAidTrusted: 4,
    /// Очки авторитета.
    authorityDefend: 10, authorityDefendWin: 15, authorityAttack: 5, authorityAttackWin: 10,
    authorityPer1000: 2,
    /// Засада: бинокль в подпольной лавке, сколько можно держать в карманах.
    binocularsRub: 800, binocularsMax: 1,
    /// Шанс засады: середина, сдвиг за единицу разницы ловкости, пределы.
    ambushBase: 0.5, ambushAgiStep: 0.02, ambushMin: 0.2, ambushMax: 0.8,
    /// Цель в сети: заходила не позже стольких минут назад.
    ambushOnlineMinutes: 10,
    /// На новичков ниже этого боевого уровня нападать нельзя (как с налётами на жильё).
    ambushMinLevel: 3,
  },

  economy: {
    work: { efficiencyPerProfessionLevel: 0.03, objectLevelStep: 0.25, salaryRandomMin: 0.9, salaryRandomMax: 1.1, salaryCapMultiplier: 3, dailyShiftLimit: 12, dailyShiftMinutes: 360,
      // Заказчик 06.11 (обращение №42): «время работ 5 минут, отдых не увеличивать».
      // Реальная длительность смены, не больше указанной у объекта; 0 — как у объекта.
      // Труд в цикл цеха и зарплата считаются по длительности объекта: экономика цехов та же.
      realShiftMinutes: 5, salaryFatigueStep: 0.20, salaryFatigueFloor: 0.20, restMinutesAfterShift: 30,
      /** Обращение №61, Дима 09.11: «давайте 90% сделаем» — на смену не меньше этой доли здоровья. 0 — без проверки. */
      minHpShare: 0.9 },
    resources: { governmentPayoutRate: 0.25 },
    /** Обменник Чёрного рынка. Дима 13.11: купить 1 $ — 700 ₽, продать — 500 ₽ (было 1500 и 1000). */
    exchange: { buyRate: 700, sellRate: 500, dailyBuyLimit: 20 },
    // Дима 16.11: выставлять на рынок бесплатно, с продажи 10% (было 2% за лот и 5% с продажи).
    market: { listingFeeRate: 0, listingFeeMin: 0, saleTaxRate: 0.1,
      /** Скидку своей бригаде и союзникам платит продавец (true) или игра (false). Mayday 03.12: «двойной налог». */
      clanDiscountFromSeller: false,
      listingDurationHours: 72, maxActiveListings: 0 /* 0 — без ограничения (решение 10.11) */,
      // Дима 15.11: крафтовое сырьё не дешевле затрат +20% и не дороже затрат +100%.
      craftPriceMin: 1.2, craftPriceMax: 2 },
    tools: { tiers: { 1: { price: 500, uses: 50 }, 2: { price: 1250, uses: 50 }, 3: { price: 1800, uses: 50 } } },
    production: {
      cycleTickSeconds: 60,
      equipmentWearPerCycle: 2,
      equipmentTierSpeedBonus: 0.15,
      laborTimeoutHours: 48,
      objectWithdrawTaxRate: 0.05,
      salaryRangeMin: 0.5,
      salaryRangeMax: 2.0,
      maxObjectsPerCharacter: 2,
      objectResaleRate: 0.5,
      /** Заказчик 28.10: «Заводы продаются ТОЛЬКО за доллары»; 30.10: «Стоимость заводов 15000$». */
      objectPriceUsd: 15000,
      /**
       * Заказчик 04.11 (#4226–4228): «завод 1 лвл делает 1 рецепт, 2 лвл делает
       * 3 рецепта». Цену второго уровня он не называл: 7 500 $ — половина цены
       * завода, меняется в админке.
       */
      objectLevel2PriceUsd: 7500,
      cyclesAtLevel2: 3,
      profileSwitchCost: 1500,
      profileSwitchMinutes: 180,
      repairCostPerDurability: 20,
      repairDurabilityPerKit: 20,
      repairResourceCode: 'comp_repair_kit',
    },
    /** Именные вещи ЦУМа (заказчик 30.10): «улучшения на 1лвл каждую вещь, +50 статов за каждый лвл». */
    // Заказчик 31.10: очко на именной вещи — 5% мастерства или оберега, в плюс и в минус.
    // Предела на поле нет: хоть все очки в один стат, считается только бюджет вещи.
    namedItems: { pointsPerLevel: 50, levelPriceUsd: 1000, maxLevel: 10, percentPerPoint: 5, damagePerPoint: 4 },
    // Крафт (Дима 17.11): вещь из крафта даёт 40 очков на раскладку (в 2 раза больше госовской),
    // улучшение в Кузнице +10 очков (Дима 30.11, было +20) за ресурсы из рецепта этой же вещи, ресурсов нужно ×уровень.
    // Дима 30.11: улучшение крафта +10 очков за уровень (было +20).
    crafting: { itemPoints: 40, upgradePoints: 10 },
    upgrades: { costRate: 0.15, costPower: 1.4, baseChance: 0.9, chanceLossPerLevel: 0.12, professionBonusPerLevel: 0.01, minChance: 0.15, maxChance: 0.95 },
    simulation: {
      profiles: {
        fighter: { battles: 15, shifts: 0, marketEveryDays: 4 },
        worker: { battles: 1, shifts: 8, marketEveryDays: 3 },
        mixed: { battles: 6, shifts: 4, marketEveryDays: 3 },
      },
      battleWinRate: 0.60,
      battleRewardMin: 35,
      battleRewardMax: 75,
      weaponDurabilityLossPerFight: 3,
      repairTriggerDurability: 30,
      repairedDurability: 60,
      repairCost: 200,
      governmentMaintenanceCost: 150,
      privateShopLifecycleCost: 900,
      upgradeCosts: [360, 950, 1676, 2507, 3427],
      upgradeChances: [0.90, 0.78, 0.66, 0.54, 0.42],
    },
    alerts: {
      minSinkShare: 0.40,
      maxDailyM2Growth: 0.05,
      maxGini: 0.75,
      minUpgradeSample: 20,
      minUpgradeSuccessRate: 0.45,
      maxUpgradeSuccessRate: 0.85,
    },
    suspicious: {
      priceRatioMin: 0.20,
      priceRatioMax: 5.0,
      pairTradesPerDayMax: 5,
      cancelsPerDayMax: 10,
      idempotencyReplaysPerHourMax: 10,
    },
  },

  // --- Character base values ---
  character: {
    /** Дима 11.11: «при регистрации подписка на 2 недели». 0 — без подарка. */
    newbiePremiumDays:  14,
    startMoney:         5000,  // стартовые деньги 5 000 ₽ (чат Дмитрия 29.10; решение владельца 30.10)
    baseHp:             60,
    hpPerEnd:           6,     // HP за 1 END
    hpPerGearEnd:       5,     // HP за 1 END с вещи (заказчик 31.10)
    hpPerBattleLevel:   2,
    baseCarryWeight:    20,
    carryWeightPerStr:  6,

    // Archetype bonuses: { stat: amount }
    archetypeBonuses: {
      ATHLETE:  { str: 1, end: 1 },
      WORKER:   { str: 1, end: 1 },
      SHUTTLE:  { acc: 1, luck: 1 },
      VETERAN:  { rea: 1, acc: 1 },
      STREET:   { agi: 1, agr: 1 },
      MERCHANT: { luck: 1, auth: 1 },
      STUDENT:  {},                    // нет бонуса, зато больше points
      RESOLVER: { auth: 2 },
    } as Record<string, Partial<Record<string, number>>>,

    baseStats: {
      str: 3, agi: 3, rea: 2, acc: 3,
      end: 3, luck: 1, agr: 1, auth: 1, aluck: 0,
    },

    // Очки для распределения при создании
    startingPoints: {
      ATHLETE:  0,
      WORKER:   0,
      SHUTTLE:  0,
      VETERAN:  0,
      STREET:   0,
      MERCHANT: 0,
      STUDENT:  2,   // студент получает 2 доп. очка
      RESOLVER: 0,
    } as Record<string, number>,

    // Свиток перераспределения: два выдаются бесплатно (поле в базе),
    // следующие — за рубли. Цена стартовая, заказчик её не задавал.
    respecScrollPrice: 5000,
    // Потолок одной характеристики при раскидке очков; 0 — без потолка
    // (обращение №235, 09.12: «статы можно вкладывать без ограничений»).
    maxStat: 0,
  },

  // --- Initiative ---
  initiative: {
    reaMultiplier:    1.2,
    agiMultiplier:    0.6,
    wskMultiplier:    0.3,
    weightPenalty:    0.25,
    randomRange:      5,    // rand(-5, +5)
    min:              1,
  },

  // --- Block chance ---
  blockChance: {
    base:             0.10,
    reactionRatioMult: 0.40,
    blockReduction:   0.35,  // успешный блок пропускает 35% урона
    max:              0.80,
    luckPierceMult:   0.003,
  },

  counter: { baseChance: 0.05, reactionRatioMult: 0.30, maxChance: 0.40, minReaction: 5, incomingBase: 0.25, reactionDamageBonus: 0.01, incomingDamageCap: 0.60,
    /** Обращение №90 и Дима 12.11: ответка только вплотную и только рукопашным оружием,
     *  от пистолета ответа нет. 0 — по дальности оружия защитника, как раньше. */
    maxDistance: 1,
    /** Дима 05.12: «пробил, и ответа нет». true — удачный, пробивший одиночный
     *  блок, тоже даёт защитнику шанс ответить (удар при этом проходит). */
    onPiercedBlock: false,
    /** Дима 09.12: «на промахи нет ответов, так как не попал. Ответ есть всегда, когда
     *  есть попадание» — в блок или нет. true — удар, прошедший по защитнику, тоже даёт
     *  ему шанс ответить (шанс тот же, по реакции). Уворот и промах ответа не дают. */
    onHit: true },

  // --- Удар по книге заказчика («Ревизия 2», «Урон одного удара», перенесено 30.10) ---
  //   База = 1,5 × сила + оружие × владение;
  //   Броня = броня зоны + 0,5 × выносливость; Kброни = 40 × 1,3^(уровень − 1);
  //   урон = INT(База × K/(K + Броня) × (1 ± 0,1) × крит);
  //   крит = CLAMP(0,1 + 0,2 × (Aгра − Aгрз)/(Aгра + Aгрз + 20); 0,02; 0,4);
  //   уворот = CLAMP(0,05 + 0,25 × (Лвкз − Мткa)/(Лвкз + Мткa + 20); 0,01; 0,35).
  strike: {
    strCoeff:       1.5,
    // Дима 08.12: «броня только в шмоте», выносливость брони не даёт (было 0,5).
    endArmor:       0,
    armorK:         40,
    armorKGrowth:   1.3,
    statSoftener:   20,
    critBase:       0.10,
    critSpread:     0.20,
    critMin:        0.02,
    critMax:        0.40,
    dodgeBase:      0.05,
    dodgeSpread:    0.25,
    dodgeMin:       0.01,
    dodgeMax:       0.35,
    spread:         0.10,
    // Точность оружия сверх этой — антиуворот, ниже (хмель) — помощь защитнику.
    baseWeaponAccuracy: 0.7,
    // Броня срабатывает не в каждом ударе (Дима 24.12): без мастерства защиты с шансом
    // armorChanceBase, при перевесе defenseFullAt (2.5 = 250%) и выше armorChanceFull,
    // между ними ровно. Само число брони не растёт и не падает, без брони мастерство
    // не защищает.
    defenseFullAt: 2.5,
    armorChanceBase: 0.5,
    armorChanceFull: 0.9,
    // Очко брони на вещи даёт столько единиц брони (Дима 15.11: броня единицами, как урон).
    armorPerPoint: 5,
  },

  // --- Перевес статов и оберегов (обращение №76, схема Димы и Nobody 10.11) ---
  // Попадание (ловкость), крит (агрессия), пробитие блока (фарт) и ответка
  // (реакция) решаются разницей стата и оберегов. При равенстве — mid (50%),
  // каждый стат разницы сдвигает шанс на 1/(2·statGap), каждый процент оберега —
  // на 1/(2·charmGap). Разница statGap статов или charmGap оберегов — рандома нет:
  // у кого больше, тот всегда берёт верх. Обереги решают раньше статов.
  // enabled: false — прежние формулы книги.
  edge: {
    enabled:    true,
    statGap:    50,
    charmGap:   2.5,   // доли: 2.5 = 250%
    hitMid:     0.5,
    critMid:    0.5,
    pierceMid:  0.5,
    counterMid: 0.5,
    // Антифарт блокера (Nobody 14.11): без перевесов, просто шанс удержать
    // блок — удар в открытую зону или удачный, пробивший блок. Очко = 1%.
    antiFartPerPoint: 0.01,
    // Пробить ловкача сквозь уворот (Дима 17.11): всегда рандом, при любом перевесе.
    dodgePierceCrit: 0.33,
    dodgePierceLuck: 0.25,
    antiFartCap:      0.2,
  },

  // --- Сила и мастерство (Дима 11.11, обращение №87) ---
  // Сила работает целиком только при мастерстве fullAt и выше (кулачный бой
  // голыми руками и рукопашкой, исп. оружия — любым другим оружием). Ниже —
  // рандом: шанс, что сила сработает целиком, равен мастерство/fullAt, иначе
  // сила считается как floorMin…floorMax. Без мастерства — всегда 5…10.
  // Только у игроков: у ботов мастерства нет. enabled: false — сила всегда целиком.
  strengthMastery: {
    enabled:  true,
    fullAt:   2.5,   // доли: 2.5 = 250%
    floorMin: 5,
    floorMax: 10,
  },

  // --- Crit: сила крита (шанс — в strike) ---
  crit: {
    multiplierBase:   1.5,
    multiplierMin:    1.2,
    multiplierMax:    3.0,
  },

  // --- Damage ---
  damage: {
    // wskBase=1.0: новичок с WSK=1 наносит 100% урона оружия (не 35%).
    // Мастерство — БОНУС сверху, а не наказание новичков.
    // При WSK=20: 1.0 + 20×0.025 = 1.5× (50% бонус к топу)
    wskBase:          1.0,
    wskPerLevel:      0.025,  // за каждый уровень до 20
    wskPerLevelOver20: 0.01,  // за каждый уровень после 20
    wskCap:           1.5,
    wskMin:           0.5,    // минимум 50% даже без навыка
    minFinalDamage:   1,
  },

  // --- Бои с ботами (27.11) ---
  // «Резку 0,35» сняли ради боёв между игроками, а боты настроены под неё.
  // HP ботов подняты в сиде в 100/35 раза, а их удар по игроку режется по-старому.
  pve: {
    botDamageToHp: 0.35,
    // Новичок против бота на улице (задача 235, 23.12). Уровни до maxLevel включительно:
    // бот ждёт хода idleTurnsLimit минут и не бьёт стоящего, после боя здоровье полное,
    // за победу опыт × winExpCoeff. Первые closeStartBattles боёв начинаются вплотную.
    novice: { maxLevel: 1, closeStartBattles: 3, idleTurnsLimit: 10, winExpCoeff: 2 },
  },

  // --- Weapon skills ---
  weaponSkill: {
    // Порог опыта для каждого уровня (таблица из ТЗ)
    expThresholds: [
      0, 4, 8, 13, 23, 36, 56, 84, 123, 176, 248,
      344, 471, 637, 852, 1128, 1480, 1926, 2489, 3193, 4070,
      5500, 7140, 9270, 12050, 15600, 20000, 26300, 34200, 45000, 58000,
    ],
    antiSkillReductionPerLevel: 0.5,   // effectiveWSK = WSK - antiSkill × 0.5
  },

  // --- Билетик дня (Caesar №215, 03.12) ---
  // За заход: perDay в сутки (Москва), с подпиской perDayPremium. Приз — честный
  // случайный выбор по весам: шанс = вес / сумма весов. RUB — рубли, USD —
  // доллары, SUB_DAYS — дни подписки (прибавляются к остатку).
  dailyTicket: {
    perDay: 1,
    perDayPremium: 2,
    prizes: [
      { kind: 'RUB', amount: 200, weight: 40 },
      { kind: 'RUB', amount: 500, weight: 25 },
      { kind: 'RUB', amount: 1000, weight: 12 },
      { kind: 'RUB', amount: 3000, weight: 3 },
      { kind: 'USD', amount: 5, weight: 10 },
      { kind: 'USD', amount: 20, weight: 3 },
      { kind: 'USD', amount: 50, weight: 1 },
      { kind: 'SUB_DAYS', amount: 1, weight: 5 },
      { kind: 'SUB_DAYS', amount: 3, weight: 1 },
    ] as Array<{ kind: 'RUB' | 'USD' | 'SUB_DAYS'; amount: number; weight: number }>,
    /** Дима 03.12: выигрыш долларов или подписки — строкой в общий чат от имени победителя. */
    announceKinds: ['USD', 'SUB_DAYS'] as Array<'RUB' | 'USD' | 'SUB_DAYS'>,
  },

  // --- Лимит раундов (Дима 03.12: «лимит с осад снимем на замесы и осады,
  // на дуэлях будет 30 раундов»). Бой с ботом и дуэль кончаются ничьей на
  // duel-м раунде; групповой бой и осада идут, пока жива хоть одна сторона.
  // team — только страховка от вечного боя (раунд не дольше минуты).
  battleRounds: {
    duel: 30,
    team: 300,
  },

  // --- Свалка (Caesar №215, 03.12): «порыться, найти что-то годное, профессия
  // мусорщик; выпадают случайные ресурсы или изредка поломанные вещи» ---
  // Копать может любой; профессия «Мусорщик» (Училище) добавляет раскопок
  // в сутки и шанс на вещь за каждый свой уровень. Сутки московские.
  dump: {
    cooldownSec: 1800,           // пауза между раскопками (Дима 05.12: 5 минут мало, 30)
    digsPerDay: 8,               // раскопок в сутки
    digsBonusScavenger: 4,       // + с профессией «Мусорщик»
    professionExpPerDig: 25,     // опыт профессии за раскопку
    brokenChance: 0.03,          // шанс найти сломанную вещь вместо сырья
    brokenChancePerLevel: 0.01,  // + за уровень «Мусорщика»
    brokenMaxPrice: 3000,        // вещь берётся из Госмагазина не дороже, ₽
    brokenDurability: [0.1, 0.3] as [number, number], // остаток прочности найденной вещи
    // Серия (Дима 05.12): за N дней подряд со всеми раскопками дня — премия, ₽.
    // День засчитывается, когда выкопана вся суточная норма.
    streakRewards: [
      { days: 7, rub: 3000 },
      { days: 14, rub: 5000 },
      { days: 30, rub: 7000 },
    ],
    streakCycle: true,           // после последней ступени серия идёт по кругу (31-й день = 1-й)
    // Что лежит в куче: код сырья, сколько штук и вес (шанс = вес / сумма весов).
    heaps: {
      bag: { name: 'Авоська и ведро', loot: [
        { code: 'tb_glass', min: 1, max: 1, weight: 15 },
        { code: 'res_leather', min: 1, max: 2, weight: 25 },
        { code: 'res_fabric', min: 2, max: 5, weight: 25 },
        { code: 'comp_bandage_cloth', min: 1, max: 3, weight: 20 },
        { code: 'res_scrap_metal', min: 1, max: 1, weight: 15 },
      ] },
      junk: { name: 'Старьё', loot: [
        { code: 'res_wood', min: 1, max: 1, weight: 25 },
        { code: 'tb_wood', min: 1, max: 2, weight: 20 },
        { code: 'res_plastic', min: 1, max: 1, weight: 25 },
        { code: 'res_spare_parts', min: 1, max: 1, weight: 22 },
        { code: 'comp_repair_kit', min: 1, max: 1, weight: 8 },
      ] },
      build: { name: 'Стройка', loot: [
        { code: 'tb_sand', min: 1, max: 3, weight: 30 },
        { code: 'comp_fastener', min: 2, max: 5, weight: 25 },
        { code: 'tb_coal', min: 1, max: 2, weight: 20 },
        { code: 'res_wood', min: 1, max: 1, weight: 15 },
        { code: 'res_scrap_metal', min: 1, max: 1, weight: 10 },
      ] },
      metal: { name: 'Металлолом', loot: [
        { code: 'res_scrap_metal', min: 1, max: 1, weight: 35 },
        { code: 'tb_scrap', min: 1, max: 3, weight: 25 },
        { code: 'comp_fastener', min: 2, max: 4, weight: 15 },
        { code: 'comp_spring', min: 1, max: 2, weight: 15 },
        { code: 'comp_metal_plate', min: 1, max: 2, weight: 10 },
      ] },
    } as Record<string, { name: string; loot: Array<{ code: string; min: number; max: number; weight: number }> }>,
  },

  // --- Пригород (Дима 02.12, 08.12) ---
  // «Бегать будет по локации персонаж, собирать ресы, нападать друг на друга.
  // Ресурсы и боты появляются случайно». Карта и проходимость — из комплекта
  // художника (tools/art/outskirts-build.py), здесь только правила.
  outskirts: {
    minLevel: 2,                 // с какого боевого уровня пускают
    speed: 70,                   // скорость ходьбы, px карты в секунду (Дима 08.12: вдвое медленнее)
    reach: 72,                   // с какого расстояния можно поднять, ударить, напасть, px
    pickupsPerDay: 0,            // находок в сутки (по Москве); 0 — без лимита (Дима 09.12: «ограничение в лесу на 40 ресов можно убирать»)
    nodes: 290,                  // сколько находок лежит на карте разом (мир 27.12 больше прежнего в 14,5 раза: на одном экране их столько же, сколько было)
    nodeRespawnMinSec: 180,      // подобранная находка появится снова через…
    nodeRespawnMaxSec: 420,
    bots: 200,                   // сколько ботов бродит разом (плотность та же, что на карте 09.12)
    botRespawnMinSec: 90,        // побитый бот вернётся через…
    botRespawnMaxSec: 240,
    attackMaxLevelGap: 3,        // на игрока младше себя больше чем на столько уровней не напасть
    // Задача 203 (Дима 13.12): «боты сильнее, под уровень и рейтинг игрока». Бот
    // из базы растягивается до доли рейтинга напавшего: статы, броня, урон и HP
    // умножаются на одно число. Слабее своего шаблона бот не становится.
    // Задача 218 (Дима 15.12): «статы как у игрока, с рандомом ±10%, и хп входило».
    // Доля рейтинга игрока случайна в этих краях: работяга до −10%, бандит до +10%.
    botRatingShare: { regular: [0.9, 1] as [number, number], stronger: [1, 1.1] as [number, number] },
    botMaxScale: 20,             // во сколько раз бот может стать сильнее шаблона, не больше
    // Задача 202 (Дима 13.12): «примерно на 1 из 3–4 добыч нападает бот».
    // Дима 15.12: «нападения при добыче ресурсов 5%» (было 0,3).
    ambushChance: 0.05,          // шанс, что на добытчика нападут, когда добыча готова
    // Дима 13.12: свернул игру — персонаж стоит на карте («отошёл»), уходит через столько минут.
    awayMin: 30,
    // Дима 08.12: «ресы на склад попадают, когда игрок вернулся в город возле ворот,
    // иначе их можно отобрать; возле ворот нападать нельзя на небольшом участке».
    safeRadius: 220,             // у ворот не нападают: столько px от въезда
    gateRadius: 120,             // кнопка «В город» и сдача мешка: столько px от ворот
    // Дима 09.12: «подойти и 3 минуты добывать каждый, а не просто подбирать.
    // И инструмент нужен: кирка для камней, топор для дерева, перчатки для металлолома».
    mineSec: 180,                // сколько секунд добывать одну находку
    // Что лежит на земле: вид находки (вес — как часто появляется), картинки из
    // декора художника и что из неё выпадает (вес — шанс внутри вида).
    finds: {
      wood: { name: 'Доски', tool: 'tool_outskirts_axe', weight: 40, sprites: [42, 43, 44, 46, 47, 52], loot: [
        { code: 'res_wood', min: 1, max: 2, weight: 60 },
        { code: 'tb_wood', min: 1, max: 1, weight: 40 },
      ] },
      scrap: { name: 'Железо', tool: 'tool_outskirts_gloves', weight: 30, sprites: [18, 19, 20], loot: [
        { code: 'res_scrap_metal', min: 1, max: 1, weight: 40 },
        { code: 'tb_scrap', min: 1, max: 2, weight: 35 },
        { code: 'res_spare_parts', min: 1, max: 1, weight: 25 },
      ] },
      stone: { name: 'Камни', tool: 'tool_outskirts_pickaxe', weight: 30, sprites: [71, 74, 75, 78, 80, 81, 30, 31], loot: [
        { code: 'tb_iron_ore', min: 1, max: 1, weight: 30 },
        { code: 'tb_copper_ore', min: 1, max: 1, weight: 20 },
        { code: 'tb_coal', min: 1, max: 2, weight: 30 },
        { code: 'tb_sand', min: 1, max: 3, weight: 20 },
      ] },
    } as Record<string, { name: string; tool: string; weight: number; sprites: number[]; loot: Array<{ code: string; min: number; max: number; weight: number }> }>,
    // Боты (Дима 08.12: «сильные, аналогичные по рейту»). Рисунки Б — работяги,
    // бьются на уровне игрока; В — бандиты, на уровень (ступень ботов) сильнее.
    mobs: {
      b1: { name: 'Рабочий в спецовке', stronger: false, weight: 20 },
      b2: { name: 'Сторож в ватнике', stronger: false, weight: 20 },
      b3: { name: 'Сборщик с рюкзаком', stronger: false, weight: 20 },
      v1: { name: 'Дворовый гопник', stronger: true, weight: 14 },
      v2: { name: 'Бандит в кожанке', stronger: true, weight: 13 },
      v3: { name: 'Налётчик в кепке', stronger: true, weight: 13 },
    } as Record<string, { name: string; stronger: boolean; weight: number }>,
  },

  // --- Рейтинг (Дима 29.11: «1 стат (5 оберега) это 0.3 рейта. И сюда всё
  // считаться должно. Упивы, шмот, улучшение шмота») ---
  // Очко = 1 стат, 5% оберега или мастерства, очко урона или брони вещи.
  rating: {
    perPoint: 0.3,
  },

  // --- Battle exp ---
  battleExp: {
    // Формула «Ревизия 2» (книга заказчика 23.10, принятая как основа):
    //   зачёт по цели = MIN(урон; HP цели + её лечение; HP × q)
    //   XP = зачёт × (мощность цели / её HP) × K × m × доля исхода,
    //   где K = MIN(L; Lцели) / MAX(L; Lцели), потолок за бой — capPerBattle.
    resultCoeff: {
      PVP_WIN:    1.0,
      PVP_LOSS:   0.1,   // «проигравшему 10%» (Дмитрий 23.10)
      PVE_WIN:    0.5,
      PVE_LOSS:   0.1,
      DRAW:       0.2,   // «ничья 20%» (Дмитрий 23.10)
    } as Record<string, number>,

    // Зачёт урона: цель не «кормит» опыт лечением сверх трёх своих HP.
    creditOverhealQ: 3,
    // Калибровочный множитель формулы (лист «Опыт», m = 2,759375).
    multiplierM: 2.759375,
    // Общий потолок XP за бой. Дмитрий: «не снимаем, сложно набить на любом lvl».
    capPerBattle: 50_000,
    // №114 (Amadeus 14.11): опыт от рейтинга. Рейтинг цели / свой рейтинг,
    // в этих пределах: сильнее цели — меньше опыта, слабее — больше.
    // С ботами сравнение со средним игроком своего уровня (у ботов нет шмота).
    ratingCoeffMin: 0.5,
    ratingCoeffMax: 1.5,

    levelDiffCoeff: [
      // [maxDiff, coeff]
      [3, 1.0], [4, 0.9], [5, 0.8], [6, 0.7], [7, 0.6],
      [8, 0.5], [9, 0.4], [10, 0.3], [14, 0.15], [Infinity, 0],
    ] as [number, number][],

    // PvE anti-farm: снижается при повторных боях с ботом
    pveDailyPenaltyPerKill: 0.05,
    pveDailyMin: 0.1,

    // Таблица боевых уровней «Ревизия 2» (книга, 23.10): 15 уровней,
    // T(L) = ROUND(883 × EXP(0,6848 × (L − 2)) × (L − 1)^0,5841).
    // Порог — накопленный опыт на УРОВНЕ; 15-й — максимальный.
    // Прежняя GanjaWars-кривая (31 уровень до 30 000) заменена миграцией.
    levelThresholds: [
      0, 883, 2_625, 6_599, 15_482, 34_982, 77_180, 167_499, 359_161, 763_085,
      1_609_550, 3_375_101, 7_043_101, 14_637_717, 30_316_376,
    ],

    // Денежная премия за достижение уровня L (индекс = уровень − 1),
    // выдаётся по одному разу за уровень. Решение заказчика 28.10: старт
    // 1 250 ₽, за каждый следующий уровень — ровно 650 ₽. Прежняя таблица
    // книги «Ревизия 2» (650 × L^1,9: 2 426 за 2-й, 13 834 за 5-й…) отменена.
    levelMoneyBonus: [
      650, 650, 650, 650, 650, 650, 650, 650, 650, 650,
      650, 650, 650, 650, 650,
    ],

    // Очки характеристик за новый боевой уровень. Документ заказчика:
    // «при регистрации 18 статов, за каждый лвл дается +3 стата». 18 при
    // регистрации уже так: 16 базовых боевых + 2 от архетипа (у студента —
    // 2 свободных очка); авторитет — не боевой стат и в счёт не входит.
    statPointsPerLevel: 3,

    // Максимальное значение одной характеристики
    maxStatValue: 20,
  },

  // --- Экономический опыт (книга «Ревизия 2», перевод по решению заказчика 28.10) ---
  // Опыт = оборот продаж и торговли × 2%: продажа вещи и сырья государству,
  // продажа на рынке. Раньше ставки были разные по видам (4,7 / 6,7 / 3 / 1%).
  economicExp: {
    turnoverRate: 0.02,
    // За новый экономический уровень: сила +1 и премия 10 000 ₽ ровно
    // (документ Дмитрия 30.10; раньше — десятая доля порога уровня).
    strPerLevel: 1,
    levelMoney: 10_000,
    // Порог уровня L: E(0) = 0, E(L) = ROUND(1450 × e^(0,30 × (L − 1)) × L^0,9), L = 1..30.
    levelThresholds: [0, ...Array.from({ length: 30 }, (_, i) => Math.round(1450 * Math.exp(0.30 * i) * Math.pow(i + 1, 0.9)))],
  },

  // --- Производственный уровень (№128, Дима 15.11 «делаем») ---
  // Третья линия прокачки рядом с боевой и экономической. Опыт — весь опыт
  // профессий: смены на объектах, крафт в цехах, урожай (как в ГаньжаВарс:
  // производственный уровень растёт от работы). Кривая той же формы, что у
  // экономического, но под темп смен: смена даёт 20–30 опыта.
  // За уровень: +1 к выносливости (как в ГаньжаВарс) и премия; каждые 5
  // уровней — смена в день сверху (там с уровнем растёт длительность работы).
  // Дима 16.11: «опыт занизить в 10 раз, очень быстро получается» — пороги ×10
  // (первый уровень 3 000 вместо 300), темп как у экономического. Премия за
  // уровень поднята до 10 000 ₽, как у экономического: уровень стал в 10 раз дороже.
  productionLevel: {
    endPerLevel: 1,
    levelMoney: 10_000,
    shiftEveryLevels: 5,
    // Порог уровня L: P(0) = 0, P(L) = ROUND(3000 × e^(0,30 × (L − 1)) × L^0,9), L = 1..30.
    levelThresholds: [0, ...Array.from({ length: 30 }, (_, i) => Math.round(3000 * Math.exp(0.30 * i) * Math.pow(i + 1, 0.9)))],
  },

  // --- Durability ---
  durability: {
    // Дима 13.11 (обращение №102): износ вдвое меньше. Дробная часть
    // списывается с этой вероятностью: 0.5 = единица прочности через раз.
    weaponLossPerBattle: 0.5,  // износ оружия за ход боя
    armorLossPerHit: 0.5,      // износ брони в зоне за каждое попадание
  },

  // --- Repair ---
  repair: {
    baseCostDivider: 240,      // basePrice / 240 за единицу прочности (было 120, Дима 13.11 №102: ремонт вдвое дешевле)
    // Обращение №222: неполный ремкомплект оплачивается рублями по цене комплекта в лавке, целые берутся комплектами.
    partsFractionInRub: true,
    qualityCoeff: {
      JUNK:   0.8,
      COMMON: 1.0,
      GOOD:   1.15,
      RARE:   1.35,
      NAMED:  1.5,
      UNIQUE: 2.0,
    } as Record<string, number>,
  },

  // --- Government shop ---
  shop: {
    // Доля базовой цены при продаже вещи государству. Код платил 50% и настройку
    // не читал (в админке стояло 30%); 16.11 код читает её, значение — как платили.
    sellBackMultiplier: 0.5,
  },

  // --- Реферальная система (обещание игрокам 23.10, процент на наше усмотрение 28.10) ---
  // Покупка долларов за рубли через эквайринг. Цена меняется в админке; пакеты —
  // что видит игрок. Дима 29.11: «курс 6.5₽ за 1 $; от 3000$ скидка 4%, от 10т
  // скидка 7, от 25т скидка 10%, 50т+ обсуждается индивидуально».
  payments: {
    dollarPriceKopecks: 650,                    // 6,5 ₽ за доллар
    packs: [100, 500, 1_000, 3_000, 5_000, 10_000, 15_000, 25_000],
    // Дима 29.11: «можно через цифру, чтобы вводил игрок сам нужное количество».
    // От 50 000 $ — индивидуально, мимо сайта.
    minDollars: 100,
    maxDollars: 49_999,
    // [от скольки долларов, скидка в процентах], от большей к меньшей.
    discounts: [[25_000, 10], [10_000, 7], [3_000, 4]] as [number, number][],
  },
  referral: {
    topUpShare: 0.10,     // пригласившему — 10% долларов с каждой покупки у дилера
    minPayoutUsd: 50,     // меньше этого заявку на вывод не принимаем
    // Вывод на карту (Дима 02.12): ВРЕМЕННО ВЫКЛЮЧЕН — банковские карты игроков
    // мы нигде не собираем. Включить: true; форма во вкладке «Рефералы» вернётся сама.
    payoutEnabled: false,
    maxPendingPayouts: 1, // одна заявка в работе за раз
  },
} as const
