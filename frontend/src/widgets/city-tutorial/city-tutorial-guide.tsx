// Обучение в городе (переделка 25.11 по образцу RomeWar, просьба Димы):
// одна подсказка — одно действие, подсказка стоит у нужной кнопки со
// стрелкой, остальное затемнено. Уроки: купить оружие, надеть, вложить очки
// в урон, свободные очки характеристик (если есть), первый бой с ботом
// (Дима 26.11); потом профессия в Училище и первая смена по ней (02.12,
// предложение Caesar №215 — «новичку без живого общения не разобраться»);
// потом письмо Бывалого.
//
// Нужную кнопку страница помечает data-tutorial-focus="<шаг>". Если на
// странице такой нет, игрок не там: подсвечиваем кнопку места на площади
// (data-stage-nav) или «Центр», чтобы вернуться на площадь.
import { useEffect, useState } from 'react'
import { useLocation, useNavigate } from 'react-router-dom'
import { useMutation, useQueryClient } from '@tanstack/react-query'
import { useAuth } from '../../app/providers/auth-provider'
import { battlesApi } from '../../shared/api/battles.api'
import { reachGoal } from '../../shared/lib/attribution'
import { NewcomerLetterModal } from '../welcome/newcomer-letter'
import { MODAL, TourSpotlight } from './tour-spotlight'
import { tutorialKey, updateTutorial, useCityTutorial, type TutorialProgress } from './use-city-tutorial'
import './city-tutorial.css'

type Lesson = NonNullable<TutorialProgress['lesson']>

const scenes = new Set(['/', '/shop', '/inventory', '/stats', '/district/market', '/pvp', '/school', '/work', '/district/industrial'])
// Характеристики и инструмент не в счёте шагов: очки и набор есть не у всех.
const LESSONS: Lesson[] = ['buy', 'equip', 'allocate', 'fight', 'armor-buy', 'armor-equip', 'armor-allocate', 'fight2', 'level', 'profession', 'work', 'claim']
/** После боя: подсказки ждут действий на других страницах — опрашиваем чаще. */
const AFTER_FIGHT = new Set<Lesson>(['fight', 'fight2', 'level', 'profession', 'tool', 'work', 'claim'])
const TITLES: Record<Lesson, string> = {
  buy: 'Купи оружие',
  equip: 'Надень оружие',
  allocate: 'Вложи очки в урон',
  stats: 'Характеристики',
  fight: 'Первый бой',
  'armor-buy': 'Купи броню',
  'armor-equip': 'Надень броню',
  'armor-allocate': 'Вложи очки в броню',
  fight2: 'Второй бой',
  level: 'Второй уровень',
  profession: 'Профессия',
  tool: 'Инструмент',
  work: 'Первая смена',
  claim: 'Первая смена',
  finish: 'Готово',
  unavailable: 'Стартовое оружие',
}
/** Куда идти за уроком: адрес и кнопка места на площади. Стрелки не на
 *  площади, туда ведёт кнопка в самой подсказке. */
const PLACE: Record<Exclude<Lesson, 'unavailable' | 'finish'>, { path: string; nav: string | null }> = {
  buy: { path: '/shop', nav: 'shop' },
  equip: { path: '/inventory', nav: 'inventory' },
  allocate: { path: '/inventory', nav: 'inventory' },
  stats: { path: '/stats', nav: 'skills' },
  fight: { path: '/pvp', nav: null },
  'armor-buy': { path: '/shop', nav: 'shop' },
  'armor-equip': { path: '/inventory', nav: 'inventory' },
  'armor-allocate': { path: '/inventory', nav: 'inventory' },
  fight2: { path: '/pvp', nav: null },
  level: { path: '/pvp', nav: null },
  profession: { path: '/school', nav: null },
  tool: { path: '/shop', nav: null },
  work: { path: '/work', nav: null },
  claim: { path: '/work', nav: null },
}

interface Step { key: string; el: HTMLElement }

const visible = (el: Element | null): el is HTMLElement => {
  if (!(el instanceof HTMLElement)) return false
  const r = el.getBoundingClientRect()
  return r.width > 0 && r.height > 0 && getComputedStyle(el).visibility !== 'hidden'
}

function findStep(lesson: Lesson, pathname: string): Step | null {
  // Открытое окно (настройка вещи) важнее страницы под ним: берём верхнее.
  const modals = document.querySelectorAll(MODAL)
  const scope = modals[modals.length - 1] ?? document
  const focus = [...scope.querySelectorAll('[data-tutorial-focus]')].find(visible)
  if (focus) return { key: (focus as HTMLElement).dataset.tutorialFocus || lesson, el: focus as HTMLElement }
  if (lesson === 'unavailable' || lesson === 'finish' || pathname === PLACE[lesson].path || !PLACE[lesson].nav) return null
  const nav = document.querySelector(`[data-stage-nav="${PLACE[lesson].nav}"]`)
  if (visible(nav)) return { key: `nav-${PLACE[lesson].nav}`, el: nav }
  const center = document.querySelector('[data-stage-nav="center"]')
  return visible(center) ? { key: 'nav-center', el: center } : null
}

/** Шаг пересчитывается сам: страница перестраивается после каждого действия. */
function useStep(lesson: Lesson | undefined, pathname: string, enabled: boolean): Step | null {
  const [step, setStep] = useState<Step | null>(null)
  useEffect(() => {
    if (!enabled || !lesson) { setStep(null); return }
    const read = () => setStep(prev => {
      const next = findStep(lesson, pathname)
      return prev?.el === next?.el && prev?.key === next?.key ? prev : next
    })
    read()
    const timer = window.setInterval(read, 200)
    return () => window.clearInterval(timer)
  }, [lesson, pathname, enabled])
  return step
}

const reached = new Set<string>()
const goal = (id: string) => {
  if (reached.has(id)) return
  reached.add(id)
  reachGoal(`tutorial_${id}`)
}

const introKey = (userId: string | null) => `mmo_tour_intro_${userId ?? ''}`
/** «×» скрывает подсказки до конца сеанса вкладки; вернуть — Библиотека → «Обучение для новичков». */
const PAUSED_KEY = 'mmo_tour_paused'
function pausedNow(): boolean {
  try { return sessionStorage.getItem(PAUSED_KEY) === '1' } catch { return false }
}
function savePaused(value: boolean) {
  try { if (value) sessionStorage.setItem(PAUSED_KEY, '1'); else sessionStorage.removeItem(PAUSED_KEY) } catch { /* приватный режим */ }
}
function introSeen(userId: string | null): boolean {
  try { return localStorage.getItem(introKey(userId)) === '1' } catch { return true }
}

export function CityTutorialGuide() {
  const { userId } = useAuth()
  const location = useLocation()
  const navigate = useNavigate()
  const qc = useQueryClient()
  const { data, refetch } = useCityTutorial()
  const [paused, setPaused] = useState(pausedNow)
  const [intro, setIntro] = useState(() => !introSeen(userId))
  const finish = useMutation({
    mutationFn: () => updateTutorial('complete'),
    onSuccess: value => {
      goal('done')
      qc.setQueryData(tutorialKey(userId), value)
      void qc.invalidateQueries({ queryKey: ['character', 'me'] })
      void qc.invalidateQueries({ queryKey: ['character'], exact: true })
      void qc.invalidateQueries({ queryKey: ['dollars'] })
      void qc.invalidateQueries({ queryKey: ['chat', 'notices'] })
    },
  })
  // Первый бой начинается прямо из подсказки (задача 235): 23 из 353 новичков собрали
  // оружие, но до кнопки на Стрелках не дошли. Не вышло — ведём на Стрелки, как раньше.
  const firstFight = useMutation({
    mutationFn: () => battlesApi.startPve(),
    onSuccess: value => {
      goal('fight')
      void qc.invalidateQueries({ queryKey: ['character'] })
      localStorage.setItem('mmo_current_battle', value.battleId)
      navigate(`/battle/${value.battleId}`)
    },
    onError: () => navigate('/pvp?opponent=bot'),
  })

  useEffect(() => {
    if (!location.state?.resumeTutorial) return
    savePaused(false)
    setPaused(false)
  }, [location.key, location.state])
  useEffect(() => { setIntro(!introSeen(userId)) }, [userId])
  // Бой идёт на своей странице, без подсказок. Вернулся в город — спросим,
  // засчитан ли бой, иначе «Готово» ждало бы устаревания кэша. То же после
  // боя: профессию, набор и смену берут на других страницах.
  const afterFight = !!data?.lesson && AFTER_FIGHT.has(data.lesson)
  useEffect(() => { if (afterFight) void refetch() }, [location.pathname, afterFight, refetch])
  useEffect(() => {
    if (!afterFight) return
    const timer = window.setInterval(() => { void refetch() }, 4000)
    return () => window.clearInterval(timer)
  }, [afterFight, refetch])

  const lesson = data?.lesson
  const shown = !!data?.active && !!lesson && !paused && scenes.has(location.pathname)
  const step = useStep(lesson, location.pathname, shown && !intro)

  useEffect(() => {
    if (!step) return
    goal(step.key)
    step.el.scrollIntoView({ block: 'nearest', inline: 'nearest' })
  }, [step])

  if (data?.letterPending) return <NewcomerLetterModal />
  if (!shown || !lesson) return null

  const close = () => { savePaused(true); setPaused(true) }
  const weapon = data?.weapon
  const reward = data?.reward
  const number = LESSONS.indexOf(lesson)
  const counter = number >= 0 ? `${number + 1} из ${LESSONS.length}` : undefined

  if (intro && lesson === 'buy') {
    return <TourSpotlight target={null} title="Первые шаги" onClose={close}
      text={'Соберись и проведи первый бой: купи оружие, возьми его в руку, вложи очки в урон и выйди против бота. Потом выучи профессию и отработай первую смену.'
        + (reward ? ` Бывалый даст за это ${reward.rubles.toLocaleString('ru-RU')} ₽ и ${reward.dollars} $.` : '')}>
      <button type="button" className="btn tour__action" autoFocus onClick={() => {
        try { localStorage.setItem(introKey(userId), '1') } catch { /* приватный режим: покажем ещё раз */ }
        goal('start')
        setIntro(false)
      }}>Начать</button>
    </TourSpotlight>
  }

  const armorStep = lesson === 'armor-buy' || lesson === 'armor-equip' || lesson === 'armor-allocate'
  const thing = armorStep ? data?.armor : weapon
  const name = thing?.name ? `«${thing.name}»` : armorStep ? 'брони' : 'оружия'
  const TEXT: Record<string, string> = {
    'nav-shop': 'Открой Гос магазин.',
    'nav-inventory': 'Открой Склад.',
    'nav-skills': 'Открой Центр подготовки.',
    'nav-center': 'Вернись на площадь: нажми «Центр».',
    'shop-tab': armorStep ? 'Открой раздел с этой вещью.' : 'Открой раздел с этим оружием.',
    buy: `Нажми «Купить» у ${name}.`,
    'inventory-tab': armorStep ? 'Открой раздел с бронёй.' : 'Открой раздел с оружием.',
    equip: `Нажми «Надеть» у ${name}.`,
    setup: `Нажми «Настроить» у ${name}.`,
    'fill-damage': 'Нажми «Все очки в урон».',
    save: 'Нажми «Сохранить».',
    'fill-stats': 'Нажми «Все очки в выносливость»: здоровья станет больше.',
    'stat-plus': 'Вложи свободные очки: нажимай «+» у Силы.',
    'stat-confirm': 'Нажми «Подтвердить».',
    'bots-tab': 'Выбери «Боты».',
    fight: 'Первый бот самый слабый. Нажми «В бой».',
    'fight-back': 'Бой уже идёт: вернись в него.',
    learn: `Нажми «Купить профессию» у «${data?.profession?.name ?? 'профессии'}».`,
    'tools-tab': 'Открой раздел «Инструменты».',
    'buy-tool': `Купи ${data?.job?.toolName ? `«${data.job.toolName}»` : 'инструмент'}: без него на смену не пустят.`,
    'work-start': `Нажми «Выйти» у «${data?.job?.name ?? 'работы'}».`,
    'work-claim': 'Смена идёт несколько минут. Когда закончится, нажми «Забрать награду».',
  }

  if (lesson === 'unavailable') {
    return <TourSpotlight target={null} title={TITLES[lesson]} onClose={close}
      text="На витрине сейчас нет оружия для обучения. Продолжим, когда оно появится." />
  }
  if (lesson === 'armor-buy' && data?.armor?.canAfford === false) {
    return <TourSpotlight target={null} title={TITLES[lesson]} step={counter} onClose={close}
      text={`Не хватает рублей на ${name}. Сходи в бой и возвращайся.`} />
  }
  if (lesson === 'fight2') {
    if (location.pathname === PLACE.fight2.path) return null
    return <TourSpotlight target={null} title={TITLES[lesson]} step={counter} onClose={close}
      text="Броня надета. Проверь её во втором бою с ботом: здоровья стало больше.">
      <button type="button" className="btn tour__action" autoFocus
        onClick={() => navigate('/pvp?opponent=bot')}>К ботам</button>
    </TourSpotlight>
  }
  if (lesson === 'buy' && weapon?.canAfford === false) {
    return <TourSpotlight target={null} title={TITLES[lesson]} step={counter} onClose={close}
      text={`Не хватает рублей на ${name}. Вернись сюда, когда заработаешь.`} />
  }
  if (step) {
    return <TourSpotlight target={step.el} title={TITLES[lesson]} step={counter} onClose={close}
      text={TEXT[step.key] ?? TEXT[lesson] ?? ''} />
  }
  if (lesson === 'fight') {
    if (location.pathname === PLACE.fight.path) return null
    return <TourSpotlight target={null} title={TITLES[lesson]} step={counter} onClose={close}
      text="Оружие готово. Проверь его на слабом боте: он ждёт твоего хода, а здоровье после боя вернётся. Потом ищи бои на Стрелках.">
      <button type="button" className="btn tour__action" autoFocus disabled={firstFight.isPending}
        onClick={() => firstFight.mutate()}>{firstFight.isPending ? 'Начинаем…' : 'В бой'}</button>
    </TourSpotlight>
  }
  const job = data?.job
  if (lesson === 'level') {
    const level = data?.level
    if (location.pathname === PLACE.level.path) return null
    return <TourSpotlight target={null} title={TITLES[lesson]} step={counter} onClose={close}
      text={`Училище и Промзона открываются со ${level?.target ?? 2}-го боевого уровня: там профессия и работа за деньги.`
        + (level ? ` Опыт ${level.exp.toLocaleString('ru-RU')} из ${level.needExp.toLocaleString('ru-RU')}, ещё несколько боёв с ботами.` : '')}>
      <button type="button" className="btn tour__action" autoFocus onClick={() => navigate('/pvp?opponent=bot')}>К ботам</button>
    </TourSpotlight>
  }
  if (lesson === 'profession') {
    const profession = data?.profession
    if (location.pathname === PLACE.profession.path) return null
    return <TourSpotlight target={null} title={TITLES[lesson]} step={counter} onClose={close}
      text={profession && !profession.canAfford
        ? `Профессия стоит ${profession.price.toLocaleString('ru-RU')} ₽, пока не хватает. Продай лишнее на Складе или сходи в бой и возвращайся.`
        : `Теперь ремесло: в Училище выучи профессию${profession ? ` «${profession.name}» за ${profession.price.toLocaleString('ru-RU')} ₽` : ''}. С ней можно работать за деньги и опыт.`}>
      <button type="button" className="btn tour__action" autoFocus onClick={() => {
        // Уровень мог вырасти только что: Училище закрыто по свежему уровню, не по старому кэшу.
        void qc.invalidateQueries({ queryKey: ['character'] })
        navigate('/school')
      }}>В Училище</button>
    </TourSpotlight>
  }
  if (lesson === 'tool') {
    if (location.pathname === PLACE.tool.path) return null
    return <TourSpotlight target={null} title={TITLES[lesson]} step={counter} onClose={close}
      text={`Профессия есть. Для смены нужен инструмент${job?.toolName ? ` «${job.toolName}»` : ''}: он продаётся в Госмагазине.`}>
      <button type="button" className="btn tour__action" autoFocus
        onClick={() => navigate(`/shop?tab=tools${job ? `&profession=${job.profession.code}` : ''}`)}>В Госмагазин</button>
    </TourSpotlight>
  }
  if (lesson === 'work' || lesson === 'claim') {
    if (location.pathname === PLACE[lesson].path) return null
    return <TourSpotlight target={null} title={TITLES[lesson]} step={counter} onClose={close}
      text={lesson === 'claim' ? 'Смена идёт. Когда закончится, забери награду на экране работы.'
        : `Всё готово к работе. Выйди на смену${job ? ` «${job.name}», она идёт ${job.minutes} мин` : ''}.`}>
      <button type="button" className="btn tour__action" autoFocus onClick={() => {
        void qc.invalidateQueries({ queryKey: ['character'] })
        navigate('/work')
      }}>К работе</button>
    </TourSpotlight>
  }
  if (lesson === 'finish') {
    return <TourSpotlight target={null} title={TITLES[lesson]} onClose={close}
      text="Первая смена отработана. В расчётном листе видно, что она дала: деньги, опыт профессии и сырьё. Сырьё продают государству на Складе или игрокам на Рынке. Бывалый ждёт с письмом и наградой.">
      <button type="button" className="btn tour__action" autoFocus disabled={finish.isPending}
        onClick={() => finish.mutate()}>Завершить обучение</button>
      {finish.isError && <p role="alert">{finish.error.message}</p>}
    </TourSpotlight>
  }
  return null
}
