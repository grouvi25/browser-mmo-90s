import { MobileChat } from '../../widgets/city-feed/mobile-chat'
import { useParams, useNavigate } from 'react-router-dom'
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query'
import { cityApi } from '../../shared/api/city.api'
import { locationLabel } from '../../shared/lib/city-locations'
import { useState, useEffect, useRef, type CSSProperties } from 'react'
import {
  Sword, Heart, Skull,
  CircleDot, Handshake, Trophy, AlertTriangle, Backpack, Flag,
} from 'lucide-react'
import { battlesApi, type AttackHand, type BodyZone, type Stance, type SubmitActionOpts, type BattleScene } from '../../shared/api/battles.api'
import { inventoryApi } from '../../shared/api/inventory.api'
import { type BattleAction, type ItemInstance, type LiveParticipant } from '../../shared/types/api.types'
import { ApiError } from '../../shared/api/client'
import { charactersApi } from '../../shared/api/characters.api'
import { hexDistance, isNeighbour, GRID_COLS, GRID_ROWS } from '../../shared/lib/hex'
import { DESIGNER_BATTLE_CELLS } from '../../shared/lib/designer-battle-grid'
import battleField from '../../shared/assets/battle/battle-field.webp'
import battleField2x from '../../shared/assets/battle/battle-field@2x.webp'
import siegeField from '../../shared/assets/battle/siege-field.webp'
import siegeField2x from '../../shared/assets/battle/siege-field@2x.webp'
import fighterBlue from '../../shared/assets/battle/fighter-blue.webp'
import fighterBlue2x from '../../shared/assets/battle/fighter-blue@2x.webp'
import fighterRed from '../../shared/assets/battle/fighter-red.webp'
import fighterRed2x from '../../shared/assets/battle/fighter-red@2x.webp'
import helperBlue from '../../shared/assets/battle/helper-blue.webp'
import helperBlue2x from '../../shared/assets/battle/helper-blue@2x.webp'
import helperRed from '../../shared/assets/battle/helper-red.webp'
import helperRed2x from '../../shared/assets/battle/helper-red@2x.webp'
import dogBlue from '../../shared/assets/battle/dog-blue.webp'
import dogBlue2x from '../../shared/assets/battle/dog-blue@2x.webp'
import dogRed from '../../shared/assets/battle/dog-red.webp'
import dogRed2x from '../../shared/assets/battle/dog-red@2x.webp'
import { EventIcon, getEvent, type TurnEvent } from './components/battle-events'
import { BattlePockets } from './components/battle-pockets'
import { BattleJournal } from '../../widgets/battle-journal/battle-journal'
import { BattleSwap, type SwapPlan } from './components/battle-swap'
import { battleDisplayState, battleOutcome, canSelectBattleMove, submitWithRetry, noviceHint, noviceTurn, type BattleActionSnapshot, selectAutomaticAttack, toggleAutomaticBlockSlot } from './battle-view-model'
import { BattleDesk } from './battle-desk'
import { CardCutout } from '../../widgets/character-card/card-cutout'
import type { CardProfile } from '../../widgets/character-card/character-card'
import { BattleZoneList } from './components/battle-zone-list'
import { BattleHelperBadge } from './components/battle-helper-badge'
import { PersistedBattleChronicle } from './components/battle-chronicle'
import { getActionBudget, validateTurnPlan } from './battle-view-model'
import { useIsMobile } from '../../shared/lib/use-media-query'
import { SPRITES } from '../../shared/ui/sprite'
import './battle-phase-a.css'
import { TourSpotlight } from '../../widgets/city-tutorial/tour-spotlight'
import '../../widgets/city-tutorial/city-tutorial.css'
import './battle-mobile.css'

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

interface RoundResult {
  roundNumber?: number; playerHp?: number; botHp?: number; battleOver?: boolean
  result?: string; expGain?: number; weaponExpGain?: number; moneyReward?: number
  /** PvP отдаёт победителя, командный бой — победившую сторону, без result. */
  winnerId?: string | null; winnerSide?: number | null
  newLevel?: number; waiting?: boolean; turns?: TurnEvent[]
  /** Сколько уровней прибавил этот бой: плашка «НОВЫЙ УРОВЕНЬ» — только когда реально вырос. */
  levelsGained?: number
  /** Первые бои (задача 235): здоровье уже полное, сколько опыта до следующего уровня. */
  novice?: { botCode: string; expLeft: number }
  botStance?: Stance; botAttackZones?: BodyZone[]; botBlockZones?: BodyZone[]
  distance?: number; playerRange?: number
  /** PvP: шаг применён сервером сразу, не дожидаясь хода противника. */
  moved?: boolean; position?: { x: number; y: number }
}

const MOVE_LOST = 'Ход не сделан: клетка уже занята или недоступна. Выберите другую.'

// Tactical field
const PLAYER_COL = 1

/**
 * Вызванные помощники и собаки — фигуры на поле (правка заказчика 28.10).
 * Для поля, расстояния и выбора цели они — участники со своим адресом
 * «helper:<хозяин>» / «dog:<хозяин>»: так их видно, по ним можно бить, и
 * дальность считается теми же правилами.
 */
export function companionFigures(parts: readonly LiveParticipant[]): LiveParticipant[] {
  return parts.flatMap(owner => (['helper', 'dog'] as const).flatMap(kind => {
    const body = kind === 'helper' ? owner.helper : owner.dog
    if (!body?.summoned || !body.alive || !body.position) return []
    return [{
      participantId: `${kind}:${owner.participantId}`, companion: kind, side: owner.side,
      isAlive: true, isSurrendered: false, hasActedThisRound: true,
      hpCurrent: body.hp, hpMax: body.hpMax, damageDealt: body.damageDealt ?? 0, damageReceived: 0,
      position: body.position,
    } as LiveParticipant]
  }))
}

export function BattleGrid({
  playerName, enemyName,
  playerHit, enemyHit, playerAttack, enemyAttack, lastEvent,
  playerPosition, selectedMove, onSelectMove,
  participants, playerParticipantId, playerSide, selectedTargetId, onSelectTarget, range, arena, obstacles,
  playerHp, enemyHp, names, readOnly, scene,
}: {
  /** Зритель: клетки и фигуры не нажимаются. */
  readOnly?: boolean
  playerName: string
  enemyName: string
  playerDefeated: boolean; enemyDefeated: boolean
  playerHit: boolean; enemyHit: boolean
  // Выпад атакующего: своя фигура делает рывок к цели и возвращается.
  playerAttack: boolean; enemyAttack: boolean
  lastEvent: TurnEvent | null
  distance?: number
  playerPosition?: { x: number; y: number }
  enemyPosition?: { x: number; y: number }
  selectedMove?: { x: number; y: number } | null
  onSelectMove?: (position: { x: number; y: number }) => void
  participants?: LiveParticipant[]
  playerParticipantId?: string
  playerSide?: number
  selectedTargetId?: string | null
  onSelectTarget?: (participantId: string) => void
  /** Дальность оружия в клетках: до каких клеток оно достаёт отсюда. */
  range?: number
  arena?: { x0: number; x1: number; y0: number; y1: number } | null
  obstacles?: { x: number; y: number }[]
  /** Своё ХП и ХП цели — те же, что в шапке: после хода они свежее,
   *  чем живое состояние до следующего опроса. */
  playerHp?: number
  enemyHp?: number
  /** Имена бойцов по участнику — для подсказки при наведении на фигуру. */
  names?: Record<string, string>
  /** Осада Дома бригад идёт на своём поле «ПБ 3»; сетка та же. */
  scene?: BattleScene
}) {
  const field = scene === 'HOUSE_SIEGE' ? [siegeField, siegeField2x] : [battleField, battleField2x]
  const midRow = Math.floor(GRID_ROWS / 2)
  return (
    <div className="grid-arena">

      {/* Поле: соты «остриём вверх», нечётные ряды смещены вправо */}
      <div className="hex-board">
        <div className="hex-field designer-battle-field" style={{ backgroundImage: `image-set(url("${field[1]}") 2x, url("${field[0]}") 1x)` }}>
        {DESIGNER_BATTLE_CELLS.map(designerCell => {
            const col = designerCell.x
            const row = designerCell.y
            const cell = { x: col, y: row }
            const fighterDepth = 0.58 + designerCell.centerY / 100 * 0.72
            const fighterStyle = { '--fighter-depth': fighterDepth } as CSSProperties
            const playerCell = playerPosition ?? { x: PLAYER_COL, y: midRow }
            const occupant = participants?.find(p => p.isAlive && p.position.x === col && p.position.y === row)
            // Пустая клетка не должна считаться своей: пока участник боя
            // не загружен, undefined === undefined давало true и всё поле
            // подсвечивалось как занятое игроком.
            const isPlayer = !!occupant && occupant.participantId === playerParticipantId
            const isAlly = !!occupant && !isPlayer && occupant.side === playerSide
            const isEnemy = !!occupant && occupant.side !== playerSide
            const isCenter = col === Math.floor(GRID_COLS / 2) && row === midRow
            // Дуэль идёт в полосе 3×8, на поле — бочки (их не пройти).
            const outside = !!arena && (col < arena.x0 || col > arena.x1 || row < arena.y0 || row > arena.y1)
            const barrel = !!obstacles?.some(o => o.x === col && o.y === row)
            // На осаде занятые клетки — забор, он уже нарисован на поле: бочку не ставим.
            const drawBarrel = barrel && scene !== 'HOUSE_SIEGE'
            // подсветка хода — по тем же правилам соседства, что у сервера
            const canMove = !readOnly && isNeighbour(playerCell, cell) && !occupant && !outside && !barrel
            const inRange = !!range && range > 1 && !occupant && !outside && !barrel && hexDistance(playerCell, cell) <= range
            const isSelected = selectedMove?.x === col && selectedMove?.y === row
            const isTarget = isEnemy && occupant?.participantId === selectedTargetId
            const clickable = !readOnly && (canMove || (isEnemy && !!occupant))
            // Полоска здоровья над фигурой: в групповом бою видно, кто
            // сколько держит, и она падает сразу после удара.
            const hpNow = !occupant ? 0
              : isPlayer ? (playerHp ?? occupant.hpCurrent)
                : isTarget ? (enemyHp ?? occupant.hpCurrent)
                  : occupant.hpCurrent
            const hpBar = occupant && occupant.hpMax > 0 && (
              <span className="token-hp">
                <i style={{ transform: `scaleX(${Math.max(0, Math.min(1, hpNow / occupant.hpMax))})` }} />
              </span>
            )
            // Точное здоровье — при наведении ровно на фигуру (заказчик 27.10:
            // «главное, чтобы при наведении считалось ровно на самой иконке
            // персонажа»; полоска остаётся, цифры над ней в толпе — каша).
            const who = occupant ? (isPlayer ? playerName : names?.[occupant.participantId] ?? (isEnemy ? 'Противник' : 'Союзник')) : ''
            const tip = occupant && <span className="token-tip" role="tooltip">{who} · {hpNow} / {occupant.hpMax} HP</span>
            return (
              <div
                key={`${row}-${col}`}
                className={'hex-cell'
                  + ((isPlayer || isAlly) ? ' is-player' : '')
                  + (isEnemy ? ' is-enemy' : '')
                  + (isCenter ? ' is-center' : '')
                  + (outside ? ' is-outside' : '')
                  + (barrel ? ' is-barrel' : '')
                  + (canMove ? ' is-movable' : '')
                  + (inRange ? ' is-in-range' : '')
                  + (isSelected ? ' is-selected' : '')
                  + (isTarget ? ' is-target' : '')
                  + (clickable ? ' is-clickable' : '')}
                style={{ left: `${designerCell.left}%`, top: `${designerCell.top}%`, width: `${designerCell.width}%`, height: `${designerCell.height}%` }}
                role={clickable ? 'button' : undefined}
                tabIndex={clickable ? 0 : undefined}
                aria-label={canMove ? `Перейти в клетку ${col}:${row}`
                  : clickable ? `Выбрать противника в клетке ${col}:${row}` : undefined}
                onClick={() => canMove
                  ? onSelectMove?.(cell)
                  : clickable && occupant ? onSelectTarget?.(occupant.participantId) : undefined}
                onKeyDown={event => {
                  if (!clickable || (event.key !== 'Enter' && event.key !== ' ')) return
                  event.preventDefault()
                  if (canMove) onSelectMove?.(cell)
                  else if (isEnemy && occupant) onSelectTarget?.(occupant.participantId)
                }}
              >
                <span className="designer-cell-hit" style={{ clipPath: designerCell.polygon }} />
                {drawBarrel && <span className="hex-barrel" style={fighterStyle} title="Бочка: не пройти и не прострелить" role="img" aria-label="Бочка" />}
                {occupant?.companion === 'helper' && (
                  <div style={fighterStyle} className={`fighter-token token-helper ${isEnemy ? 'is-enemy' : 'is-ally'}`}>
                    {/* Картинки помощников от Димы 26.11: свой синий, чужой красный. */}
                    <img className="token-figure" src={isEnemy ? helperRed : helperBlue}
                      srcSet={`${isEnemy ? helperRed2x : helperBlue2x} 2x`} alt={who} />
                    {tip}
                    {hpBar}
                    {isTarget && <span className="token-target-label">ЦЕЛЬ</span>}
                  </div>
                )}
                {occupant?.companion === 'dog' && (
                  <div style={fighterStyle} className={`fighter-token token-dog ${isEnemy ? 'is-enemy' : 'is-ally'}`}>
                    <img className="token-figure" src={isEnemy ? dogRed : dogBlue}
                      srcSet={`${isEnemy ? dogRed2x : dogBlue2x} 2x`} alt={who} />
                    {tip}
                    {hpBar}
                    {isTarget && <span className="token-target-label">ЦЕЛЬ</span>}
                  </div>
                )}
                {(isPlayer || isAlly) && occupant && !occupant.companion && (
                  <div style={fighterStyle} className={`fighter-token token-player ${isPlayer ? 'token-self' : 'token-ally'} ${isPlayer && playerHit ? 'token-hit' : ''} ${isPlayer && playerAttack ? 'token-attacking' : ''} ${!occupant.isAlive ? 'token-dead' : ''} ${occupant.isAlive && occupant.hasActedThisRound ? 'token-acted' : ''}`}>
                    {!occupant.isAlive ? <Skull size={16} /> : <img className="token-figure" src={fighterBlue} srcSet={`${fighterBlue2x} 2x`} alt={who} />}
                    {tip}
                    {hpBar}
                  </div>
                )}
                {isEnemy && occupant && !occupant.companion && (
                  <div style={fighterStyle} className={`fighter-token token-enemy ${isTarget && enemyHit ? 'token-hit' : ''} ${isTarget && enemyAttack ? 'token-attacking' : ''} ${!occupant.isAlive ? 'token-dead' : ''} ${occupant.isAlive && occupant.hasActedThisRound ? 'token-acted' : ''}`}>
                    {!occupant.isAlive ? <Skull size={16} /> : <img className="token-figure" src={fighterRed} srcSet={`${fighterRed2x} 2x`} alt={who} />}
                    {tip}
                    {hpBar}
                    {isTarget && <span className="token-target-label">ЦЕЛЬ</span>}
                  </div>
                )}
                {isCenter && lastEvent && (
                  <div className={`grid-event-flash event-${getEvent(lastEvent).type}`}>
                    <EventIcon type={getEvent(lastEvent).type} />
                  </div>
                )}
              </div>
            )
          })}
        </div>
      </div>

      {/* Последнее событие */}
      {lastEvent && (() => {
        const e = getEvent(lastEvent)
        return (
          <div className="grid-last-event" style={{ borderColor: e.color }}>
            <span style={{ color: e.color }}><EventIcon type={e.type} /></span>
            <span style={{ color: lastEvent.actor === 'player' ? 'var(--accent-light)' : 'var(--danger)', fontWeight: 'bold', fontSize: 12.75 }}>
              {lastEvent.actor === 'player' ? playerName : enemyName}
            </span>
            <span style={{ color: e.color, fontWeight: 'bold', fontSize: 12.75 }}>{e.label}</span>
            {(lastEvent.finalDamage > 0 || (lastEvent.hit && !lastEvent.block && !lastEvent.dodge)) && (
              <span style={{ color: 'var(--text-dim)', fontFamily: 'var(--font-mono)', fontSize: 12.75 }}>
                -{lastEvent.finalDamage} HP
              </span>
            )}
          </div>
        )
      })()}
    </div>
  )
}

// ══ ГЛАВНЫЙ КОМПОНЕНТ ═════════════════════════════════════════
/** Новый бой открывается с итога прошлого: состояние экрана начинается заново. */
export function BattlePage() {
  const { id } = useParams<{ id: string }>()
  return <BattleScreen key={id} battleId={id} />
}

function BattleScreen({ battleId }: { battleId?: string }) {
  const navigate = useNavigate()
  const qc = useQueryClient()

  const [actionSnapshot, setActionSnapshot] = useState<BattleActionSnapshot | null>(null)
  const [battleOver, setBattleOver]     = useState(false)
  const [finishResult, setFinishResult] = useState<RoundResult | null>(null)
  // Итог не выскакивает мгновенно: полторы секунды игрок ещё видит поле
  // и последний удар в логе, потом итог мягко проявляется (правка
  // заказчика 23.10: экран конца боя «пугает» резкой подменой).
  const [showResult, setShowResult]     = useState(false)
  const cameFrom = useQuery({ queryKey: ['city', 'location', 'before-battle'], queryFn: cityApi.location, staleTime: 60_000, retry: false })
  const [actionError, setActionError]   = useState('')
  // №299: отказ хода гас через 4 секунды, и игрок ждал, думая, что сходил. Такое
  // сообщение (sticky) стоит, пока он не соберёт ход заново; остальные гаснут сами.
  const errorTimer = useRef<number>()
  const showError = (text: string, sticky = false) => {
    window.clearTimeout(errorTimer.current)
    setActionError(text)
    if (text && !sticky) errorTimer.current = window.setTimeout(() => setActionError(''), 4000)
  }
  useEffect(() => () => window.clearTimeout(errorTimer.current), [])
  const [showLog, setShowLog]           = useState(false)
  const [pocketsOpen, setPocketsOpen]   = useState(false)
  // Фигуры бойцов на телефоне (обращение №15): по умолчанию видны, выбор помнит браузер.
  // В первых боях, пока выбора нет, фигуры свёрнуты: иначе кнопка удара уходит за край экрана.
  const [figuresPref, setFiguresPref] = useState<string | null>(() => {
    try { return localStorage.getItem('mmo_battle_figures') } catch { return null }
  })
  // План переодевания на текущий ход; после отправки сбрасывается.
  const [swapPlan, setSwapPlan]         = useState<SwapPlan>({})
  // Чат закрыт по умолчанию: так сцена короче и всё на экране крупнее.
  // ── Раскладка экрана ───────────────────────────────────
  // Экран боя собран из трёх частей: шапка города сверху, карточки
  // бойцов по краям и сцена макета посередине. Каждой нужен свой
  // расчёт от габаритов окна, поэтому берём сами габариты, а не
  // готовый коэффициент.
  const actionPendingRef = useRef(false)
  const [playerHit, setPlayerHit]       = useState(false)
  const [enemyHit, setEnemyHit]         = useState(false)
  // Выпад атакующего: рывок к цели и назад. Флаг на 460 мс — длину
  // ставим чуть больше кадра анимации, чтобы она успела доиграть.
  const [playerAttack, setPlayerAttack] = useState(false)
  const [enemyAttack, setEnemyAttack]   = useState(false)
  const [lastEvent, setLastEvent]       = useState<TurnEvent | null>(null)
  // Первые бои (задача 235): чем кончился свой удар и показана ли уже подсказка у кнопки.
  const [lastStrike, setLastStrike]     = useState<TurnEvent | null>(null)
  const [spotlightOff, setSpotlightOff] = useState(false)
  const [submitButton, setSubmitButton] = useState<HTMLButtonElement | null>(null)
  const plannedRound = useRef(0)

  // ── Зональный ход ──────────────────────────────────────
  const [stance, setStance]             = useState<Stance>('defense4')
  const [attackZones, setAttackZones]   = useState<BodyZone[]>([])
  const [attackHands, setAttackHands]   = useState<AttackHand[]>([])
  const [blockZones, setBlockZones]     = useState<BodyZone[]>([])
  const [selectedMove, setSelectedMove] = useState<{ x: number; y: number } | null>(null)
  const [selectedTargetId, setSelectedTargetId] = useState<string | null>(null)

  const isValid = !!battleId && UUID_RE.test(battleId)
  useEffect(() => { if (!isValid) navigate('/profile', { replace: true }) }, [isValid, navigate])

  const { data: char } = useQuery({
    queryKey: ['character', 'me'], queryFn: () => charactersApi.getMe(), enabled: isValid,
  })
  const { data: items = [] } = useQuery({
    queryKey: ['inventory'], queryFn: () => inventoryApi.getItems(), enabled: isValid && !!char,
    // Переодевание в дуэли и групповом бою срабатывает в конце раунда: сумка
    // подтягивается сама, чтобы в списке было то, что сейчас в руках.
    refetchInterval: battleOver ? false : 10_000,
  })
  const { data: battleData, dataUpdatedAt } = useQuery({
    queryKey: ['battle', battleId],
    queryFn: () => battlesApi.getBattle(battleId!),
    enabled: isValid && !battleOver,
    refetchInterval: q => q.state.data?.battle?.status === 'FINISHED' || battleOver ? false : 3000,
  })

  // Тактика боевого помощника меняется по ходу боя.
  const helperTacticMut = useMutation({
    mutationFn: (tactic: 'ATTACK' | 'STANDARD' | 'DEFENSIVE') => battlesApi.setHelperTactic(battleId!, tactic),
    onSuccess: () => { void qc.invalidateQueries({ queryKey: ['battle', battleId] }) },
    onError: (err) => { showError(err instanceof ApiError ? err.message : 'Ошибка') },
  })

  // Вызов помощника или собаки на поле (правка 28.10).
  const summonMut = useMutation({
    mutationFn: (kind: 'helper' | 'dog') => battlesApi.summon(battleId!, kind),
    onSuccess: () => { void qc.invalidateQueries({ queryKey: ['battle', battleId] }) },
    onError: (err) => { showError(err instanceof ApiError ? err.message : 'Ошибка') },
  })

  // ── Данные из liveState (Redis) и БД ──────────────────────
  const live      = battleData?.liveState
  const dbParts   = (battleData?.battle?.participants ?? []) as Array<{ characterId?: string | null; botId?: string | null; hpMax?: number; hpCurrent?: number }>
  const pPart     = live?.participants?.find((p: { characterId?: string }) => p.characterId === char?.id)
  const figuresOpen = figuresPref ? figuresPref !== 'off' : !live?.novice
  const toggleFigures = () => {
    const next = figuresOpen ? 'off' : 'on'
    try { localStorage.setItem('mmo_battle_figures', next) } catch { /* приватный режим */ }
    setFiguresPref(next)
  }
  const loadoutIds: string[] = pPart?.pocketItemIds ?? []
  const figures = companionFigures(live?.participants ?? [])
  const boardParts: LiveParticipant[] = [...(live?.participants ?? []), ...figures]
  const enemyParts = pPart ? boardParts.filter((p: LiveParticipant) => p.isAlive && p.side !== pPart.side) : []
  const ePart     = enemyParts.find((p: LiveParticipant) => p.participantId === selectedTargetId) ?? enemyParts[0]
  // Fallback на DB participants для hpMax (важно: Redis может ещё не загрузиться)
  const dbEPart   = dbParts.find(p => !!p.botId || (p.characterId && p.characterId !== char?.id))
  const pHpMax    = pPart?.hpMax ?? char?.hpMax ?? 1
  const profiles = battleData?.participantProfiles ?? []
  const playerProfile = profiles.find(profile => profile.participantId === pPart?.participantId)
  const display = battleDisplayState({ live, player: pPart, enemy: ePart, profile: playerProfile, dataUpdatedAt, action: actionSnapshot })
  const currentRound = display.round
  const currentDistance = display.distance
  const playerRange = display.range
  const pHp       = display.playerHp ?? char?.hpCurrent ?? 0
  const eHp       = display.enemyHp ?? dbEPart?.hpCurrent ?? 0
  const eHpMax    = ePart?.hpMax ?? dbEPart?.hpMax ?? 0  // 0 показывает полный бар до загрузки
  const enemyProfile = profiles.find(profile => profile.participantId === ePart?.participantId)
  const enemyName = enemyProfile?.name ?? 'Противник'
  const isBotBattle = (live?.type ?? battleData?.battle?.type) === 'PVE_BOT'
  const enemyWeapons = enemyProfile ? [
    `${enemyProfile.primaryHand ?? 'Кулаки'} · ${enemyProfile.primaryRange} кл.`,
    ...(!isBotBattle ? [`${enemyProfile.secondaryHand ?? 'Кулаки'} · ${enemyProfile.secondaryRange} кл.`] : []),
  ] : []
  // Собака или помощник целью: оружия у них нет, пишем, кто это.
  const targetCompanion = (ePart as { companion?: 'helper' | 'dog' } | undefined)?.companion
  const companionOwner = targetCompanion
    ? live?.participants.find((p: LiveParticipant) => `${targetCompanion}:${p.participantId}` === ePart?.participantId)
    : undefined
  const companionName = targetCompanion === 'dog' ? companionOwner?.dog?.name : companionOwner?.helper?.name
  // Первые бои (задача 235): бот ждёт, поэтому таймера в шапке нет, под полем одна строка о том, что нажать.
  const novice = !!live?.novice && !battleOver
  const novicePlan = validateTurnPlan({ stance, attackZones, attackHands, blockZones, targetParticipantId: ePart?.participantId, targetInRange: playerRange == null || currentDistance <= playerRange, selectedMove })
  const noviceLine = noviceHint({ strike: lastStrike, moving: !!selectedMove, ready: novicePlan.valid, attacking: attackZones.length > 0, reason: novicePlan.reason })
  const submitLabel = selectedMove ? (novice ? 'Подойти' : 'Перейти') : !novice ? 'Применить' : attackZones.length > 0 ? 'Ударить' : blockZones.length > 0 ? 'Закрыться' : 'Применить'
  // Строка под полем стоит всегда и в одну строку (Дима 25.11): когда она
  // пропадала при выборе собаки или переносилась на длинном оружии, поле
  // занимало её место и меняло масштаб.
  const opponentInfo = <div className="battle-field-v3__opponent">
    {enemyWeapons.length > 0
      ? <span className="battle-field-v3__target"><b>Оружие цели</b> {Array.from(new Set(enemyWeapons)).join(' / ')}</span>
      : targetCompanion && <span className="battle-field-v3__target"><b>Цель</b> {companionName ? `${companionName} · ` : ''}{targetCompanion === 'dog' ? 'собака' : 'помощник'}</span>}
    {novice && pPart && <span className="battle-field-v3__hint" role="status">{noviceLine}</span>}
    {isBotBattle && !novice && <span>Бот ходит автоматически при расчёте раунда. Порядок выбора удара и блока не важен. Итог в хронике.</span>}
  </div>
  // Обращение №121: рейтинг виден прямо в бою, как в досье («123,4»). У ботов его нет.
  const ratingText = (rating?: number | null) => rating != null ? ` · рейт. ${String(rating).replace('.', ',')}` : ''

  // Победой считался только PVE_WIN: PvP и командный бой возвращают победителя
  // иначе, и победитель дуэли видел «ПОРАЖЕНИЕ».
  // Сторона — из живого состояния, а после боя из записи в базе: Redis к
  // этому моменту уже может быть очищен.
  const mySide = pPart?.side ?? battleData?.battle?.participants.find(p => p.characterId === char?.id)?.side
  const outcomeOf = (r: RoundResult) => battleOutcome(r, { characterId: char?.id, side: mySide, isBotBattle })

  // Итог с сервера приходит тому, чей ход закрыл бой. Сопернику остаётся
  // опрос: без этого его экран застывал на последнем раунде.
  useEffect(() => {
    const battle = battleData?.battle
    if (battleOver || battle?.status !== 'FINISHED' || !char) return
    const mine = battle.participants.find(p => p.characterId === char.id)
    const winner = battle.participants.find(p => p.id === battle.winnerParticipantId)
    setBattleOver(true)
    setFinishResult({
      battleOver: true,
      winnerId: battle.winnerId ?? winner?.characterId ?? null,
      winnerSide: winner?.side ?? null,
      expGain: mine?.expGained,
    })
    localStorage.removeItem('mmo_current_battle')
    qc.removeQueries({ queryKey: ['battle', 'current'] })
    void qc.invalidateQueries({ queryKey: ['character', 'me'] })
    void qc.invalidateQueries({ queryKey: ['inventory'] })
  }, [battleData, battleOver, char, qc])

  // Только расходники из loadout (взятые до боя)
  const pocketSlots: (ItemInstance | null)[] = [0, 1, 2, 3].map(idx => {
    const id = loadoutIds[idx]
    if (!id) return null
    return items.find(i => i.id === id && i.status !== 'DELETED' && i.status !== 'CONSUMED') ?? null
  })

  // A selected destination can become occupied while the other fighter moves.
  useEffect(() => {
    if (!selectedMove || !live || canSelectBattleMove(pPart, selectedMove, live.participants)) return
    setSelectedMove(null)
    // №299: шаг снимался молча, игрок считал ход сделанным и пропускал его по таймеру.
    if (!pPart?.hasActedThisRound && !actionPendingRef.current) showError(MOVE_LOST, true)
  }, [live, pPart, selectedMove])

  // №299: о пропуске говорим сразу, второй замораживает до конца боя. Новичка бот ждёт.
  const missedTurns = live?.novice ? 0 : pPart?.missedTurns ?? 0
  useEffect(() => {
    if (missedTurns === 1) showError('Вы пропустили ход. Пропустите ещё один — замёрзнете до конца боя.', true)
  }, [missedTurns])

  const actionMut = useMutation({
    onMutate: async () => {
      showError('')
      await qc.cancelQueries({ queryKey: ['battle', battleId], exact: true })
    },
    mutationFn: ({ action, opts }: { action: BattleAction; opts?: SubmitActionOpts }) =>
      submitWithRetry(() => battlesApi.submitAction(battleId!, action, opts)) as unknown as Promise<RoundResult>,
    onSuccess: (data, variables) => {
      if (variables.action === 'attack' || variables.action === 'block' || variables.action === 'move') {
        setStance('defense4'); setAttackZones([]); setAttackHands([]); setBlockZones([]); setSelectedMove(null)
      }
      setActionSnapshot({ ...data, receivedAt: Date.now(), targetId: variables.opts?.targetParticipantId ?? ePart?.participantId })

      // После замены в руке и в списке «Переодеться» должна быть новая вещь.
      if (variables.opts?.swapWeapon || variables.opts?.swapArmor) {
        void qc.invalidateQueries({ queryKey: ['inventory'] })
        void qc.invalidateQueries({ queryKey: ['battle', battleId], exact: true })
      }

      // Fix 1.1: аптечка пропадает сразу после использования
      if (variables.action === 'use_item') {
        qc.invalidateQueries({ queryKey: ['inventory'] })
        // №51: съеденный предмет выпадает из кармана и на Складе.
        void qc.invalidateQueries({ queryKey: ['battle-loadout'] })
      }

      const events: TurnEvent[] = data.turns?.map(t => ({
        actor: t.actor === 'player' ? 'player' : t.actor === 'helper' ? 'helper' : 'enemy',
        intercepted: (t as { intercepted?: boolean }).intercepted ?? false,
        onCompanion: (t as { onCompanion?: 'helper' | 'dog' }).onCompanion,
        action: t.action, hit: t.hit, dodge: t.dodge, block: t.block,
        crit: t.crit, lucky: t.lucky, counterDamage: t.counterDamage, sourceHand: t.sourceHand, zone: t.zone,
        rawDamage: t.rawDamage, finalDamage: t.finalDamage, logParts: t.logParts,
      })) ?? []
      events.forEach(t => {
        // Атакующий делает выпад на любом ударе — попал или промахнулся,
        // замах есть всегда. Защищающийся вздрагивает только по попаданию.
        // Помощник не стоит на поле: его удар виден только по вздрагиванию
        // противника, а принятый им удар не ранит хозяина.
        if (t.action === 'attack' && t.actor !== 'helper') {
          if (t.actor === 'player') { setPlayerAttack(true); setTimeout(() => setPlayerAttack(false), 460) }
          else                      { setEnemyAttack(true); setTimeout(() => setEnemyAttack(false), 460) }
        }
        if (t.hit && !t.dodge && !t.intercepted && !t.onCompanion) {
          if (t.actor === 'player' || t.actor === 'helper') { setEnemyHit(true); setTimeout(() => setEnemyHit(false), 500) }
          else                      { setPlayerHit(true); setTimeout(() => setPlayerHit(false), 500) }
        }
      })
      if (events.length > 0) setLastEvent(events[events.length - 1])
      setLastStrike(events.find(t => t.actor === 'player' && t.action === 'attack') ?? null)


      if (data.battleOver) {
        setBattleOver(true); setFinishResult(data)
        localStorage.removeItem('mmo_current_battle')
        qc.removeQueries({ queryKey: ['battle', 'current'] })
        qc.invalidateQueries({ queryKey: ['character', 'me'] })
        qc.invalidateQueries({ queryKey: ['inventory'] })
        void qc.invalidateQueries({ queryKey: ['battle-loadout'] })
      }
    },
    onError: (err, variables) => {
      if (variables.action === 'move') setSelectedMove(null)
      const reason = err instanceof ApiError ? err.message : 'нет связи с сервером'
      const isTurn = variables.action !== 'use_item' && variables.action !== 'surrender'
      showError(isTurn ? `Ход не принят: ${reason}` : reason, isTurn)
    },
    onSettled: () => {
      actionPendingRef.current = false
      // Every action (including a rejected move) must refresh the board and journal.
      void qc.invalidateQueries({ queryKey: ['battle', battleId] })
    },
  })

  // Свой ход сделан — до конца раунда кнопки хода неактивны (Дима, №56):
  // сервер всё равно отклонит второй ход, а нажатая впустую кнопка путает.
  const turnDone = !!pPart?.hasActedThisRound
  // Caesar 03.12: погибший в групповом бою видел активные кнопки хода. Выбыл — только смотрит.
  const fallen = !!pPart && (!pPart.isAlive || !!pPart.isSurrendered)
  const canAct = !battleOver && !actionMut.isPending && !turnDone && !pPart?.frozen && !fallen
  const targetInRange = playerRange == null || currentDistance <= playerRange
  const outOfRangeHands = ([['LEFT_HAND', playerProfile?.primaryRange ?? playerRange ?? 1], ['RIGHT_HAND', playerProfile?.secondaryRange ?? 1]] as const)
    .filter(([, range]) => currentDistance > range).map(([hand]) => hand)
  const incompatibleHands: AttackHand[] = blockZones.length >= 3
    ? ['LEFT_HAND', 'RIGHT_HAND']
    : blockZones.length > 0 && attackHands.length === 1
      ? (['LEFT_HAND', 'RIGHT_HAND'] as AttackHand[]).filter(hand => hand !== attackHands[0])
      : []
  const disabledAttackHands = [...new Set<AttackHand>([...outOfRangeHands, ...incompatibleHands])]
  const act = (action: BattleAction, opts?: SubmitActionOpts) => {
    if (actionPendingRef.current) return
    actionPendingRef.current = true
    setTimeLeft(60)
    actionMut.mutate({ action, opts })
  }
  // Новичку ход собран заранее, один раз за раунд: сбросил или поменял — не навязываем.
  // Позиции берём из свежего состояния, а не из ответа на ход: там их нет.
  useEffect(() => {
    const round = live?.roundNumber ?? 0
    if (!live?.novice || !canAct || !pPart?.position || !ePart?.position || plannedRound.current === round) return
    plannedRound.current = round
    if (attackZones.length > 0 || blockZones.length > 0 || selectedMove) return
    const turn = noviceTurn({
      player: pPart, enemy: ePart, participants: live.participants,
      hands: [
        { hand: 'LEFT_HAND', range: playerProfile?.primaryRange ?? 1, armed: !!playerProfile?.primaryHand },
        { hand: 'RIGHT_HAND', range: playerProfile?.secondaryRange ?? 1, armed: !!playerProfile?.secondaryHand },
      ],
    })
    if (turn?.kind === 'strike') applyAutomaticPlan(turn.plan)
    else if (turn) selectMove(turn.to)
  })
  const rematchMut = useMutation({
    mutationFn: (botCode: string) => battlesApi.startPve(botCode),
    onSuccess: data => {
      void qc.invalidateQueries({ queryKey: ['character'] })
      localStorage.setItem('mmo_current_battle', data.battleId)
      navigate(`/battle/${data.battleId}`, { replace: true })
    },
    onError: err => setActionError(err instanceof ApiError ? err.message : 'Не удалось начать бой'),
  })
  const playerName = char?.nickname ?? 'Игрок'
  const isMobile = useIsMobile()

  // ── Зональный ход: стойки и выбор зон ──────────────────
  const applyAutomaticPlan = (plan: { stance: Stance; attackZones: BodyZone[]; attackHands: AttackHand[]; blockZones: BodyZone[] }) => {
    setStance(plan.stance); setAttackZones(plan.attackZones); setAttackHands(plan.attackHands); setBlockZones(plan.blockZones); setSelectedMove(null)
  }
  const currentPlan = () => ({ stance, attackZones, attackHands, blockZones })
  // Игрок собирает ход заново: сообщение о прошлом отказе своё отработало.
  const toggleAttackHand = (hand: AttackHand, zone: BodyZone) => { showError(''); applyAutomaticPlan(selectAutomaticAttack(currentPlan(), hand, zone)) }
  const toggleBlock = (zone: BodyZone, slot = 0) => { showError(''); applyAutomaticPlan(toggleAutomaticBlockSlot(currentPlan(), zone, slot)) }
  const selectMove = (position: { x: number; y: number }) => {
    setSelectedMove(position); setAttackZones([]); setAttackHands([]); setBlockZones([])
  }
  const resetPlan = () => { setStance('defense4'); setAttackZones([]); setAttackHands([]); setBlockZones([]); setSelectedMove(null) }
  const submitTurn = () => {
    const action: BattleAction = stance === 'defense4' ? 'block' : 'attack'
    act(action, {
      stance, attackZones, attackHands, blockZones,
      targetParticipantId: ePart?.participantId,
      // Переодевание уходит частью обычного хода: цену с бюджета снимает
      // сервер там же, где считает зоны. Поля называются иначе, чем в
      // SwapPlan: раньше здесь был ...swapPlan, и weapon/armor молча
      // терялись, замена до сервера не доходила (Дима 05.12).
      swapWeapon: swapPlan.weapon,
      swapArmor: swapPlan.armor,
    })
    setSwapPlan({})
  }
  const submitMove = () => {
    if (!selectedMove || !canSelectBattleMove(pPart, selectedMove, live?.participants ?? [])) {
      setSelectedMove(null)
      showError(MOVE_LOST, true)
      void qc.invalidateQueries({ queryKey: ['battle', battleId], exact: true })
      return
    }
    act('move', { moveTo: selectedMove })
  }

  // Сервер хранит минутный deadline и сам применяет auto-defense по таймауту.
  // Клиент только показывает авторитетное время, не отправляя конкурирующий ход.
  const [timeLeft, setTimeLeft] = useState(60)
  // Таймер хода показывается в шапке: под зонами по макету стоят только
  // две кнопки, и места под подсказку колодки там нет.
  const timerText = `${String(Math.floor(Math.max(0, timeLeft) / 60)).padStart(2, '0')}:${String(Math.max(0, timeLeft) % 60).padStart(2, '0')}`

  useEffect(() => {
    if (battleOver) return
    const fallbackDeadline = Date.now() + 60_000
    const update = () => {
      const deadline = live?.roundDeadline ?? fallbackDeadline
      setTimeLeft(Math.max(0, Math.ceil((deadline - Date.now()) / 1000)))
    }
    update()
    const interval = setInterval(update, 250)
    return () => clearInterval(interval)
  }, [currentRound, battleOver, live?.roundDeadline])

  // Пауза перед итогом: досмотреть последний раунд.
  useEffect(() => {
    if (!battleOver) return
    const t = setTimeout(() => setShowResult(true), 1500)
    return () => clearTimeout(t)
  }, [battleOver])

  // Телефон: карта шире экрана и листается вбок. Своя фигура встаёт по
  // центру при открытии и после каждого своего шага; между шагами
  // прокрутку игрока не трогаем.
  const mobileFieldRef = useRef<HTMLDivElement>(null)
  const myX = pPart?.position?.x
  const myY = pPart?.position?.y
  useEffect(() => {
    if (!isMobile || myX == null) return
    const board = mobileFieldRef.current?.querySelector<HTMLElement>('.hex-board')
    const self = board?.querySelector<HTMLElement>('.token-self')
    if (!board || !self) return
    const boardBox = board.getBoundingClientRect()
    const selfBox = self.getBoundingClientRect()
    board.scrollLeft += selfBox.left + selfBox.width / 2 - (boardBox.left + boardBox.width / 2)
  }, [isMobile, myX, myY])

  if (!isValid) return null

  // ── Финальный экран ───────────────────────────────────────
  if (battleOver && finishResult && showResult) {
    const outcome = outcomeOf(finishResult)
    const won = outcome === 'win'
    const hasWeapon = items.some(item => item.isEquipped && item.template.type === 'WEAPON')
    // Откуда пришли в бой: адрес боя в места не записывается, поэтому
    // последняя сохранённая локация — та, с которой игрок зашёл в бой
    // (правка заказчика: «после боя кнопка перехода на локацию, с которой
    // игрок в бой зашёл»).
    const origin = cameFrom.data?.path ?? '/'
    return (
      <div className="battle-page-v2">
        <div className="battle-main-col">
          <div className={`battle-result-v2 ${outcome}`}>
            <div className="brv2-icon">{won ? <Trophy size={48} /> : outcome === 'draw' ? <Handshake size={48} /> : <Skull size={48} />}</div>
            <div className="brv2-title">{won ? 'ПОБЕДА' : outcome === 'draw' ? 'НИЧЬЯ' : 'ПОРАЖЕНИЕ'}</div>
            {won && (
              <div className="brv2-rewards">
                {(finishResult.expGain ?? 0) > 0 && (
                  <div className="brv2-reward"><Heart size={16} /><span>+{finishResult.expGain}</span><small>опыт</small></div>
                )}
                {(finishResult.weaponExpGain ?? 0) > 0 && (
                  <div className="brv2-reward"><Sword size={16} /><span>+{Number(finishResult.weaponExpGain).toFixed(1)}</span><small>навык</small></div>
                )}
                {(finishResult.moneyReward ?? 0) > 0 && (
                  <div className="brv2-reward"><CircleDot size={16} /><span>+{finishResult.moneyReward}₽</span><small>деньги</small></div>
                )}
              </div>
            )}
            {finishResult.novice && <p className="brv2-novice">
              {won ? '' : 'Бывает. '}Здоровье снова полное.
              {finishResult.novice.expLeft > 0 && ` До следующего уровня ${finishResult.novice.expLeft.toLocaleString('ru-RU')} опыта.`}
              {!won && (hasWeapon ? ' Если удар попадает в блок, меняй зону.' : ' Кулаками тяжело: купи оружие в Гос магазине и возьми его в руку.')}
            </p>}
            {(finishResult.levelsGained ?? 0) > 0 && (finishResult.newLevel ?? 0) > 1 && (
              <div className="brv2-levelup">НОВЫЙ УРОВЕНЬ {finishResult.newLevel}</div>
            )}
            {/* Новичку две кнопки: драться дальше или в город, где ждёт следующий урок. */}
            {finishResult.novice && <div className="brv2-actions">
              <button className="btn btn-primary" autoFocus disabled={rematchMut.isPending}
                onClick={() => rematchMut.mutate(finishResult.novice!.botCode)}>
                {rematchMut.isPending ? 'Начинаем…' : won ? 'Следующий бой' : 'Ещё раз'}
              </button>
              <button className="btn" onClick={() => navigate('/')}>В город</button>
            </div>}
            {actionError && <div className="alert alert-error" role="alert">{actionError}</div>}
            {!finishResult.novice && <div className="brv2-actions">
              <button className="btn btn-primary" onClick={() => navigate(origin)}>
                Вернуться: {origin === '/' ? 'Центр' : locationLabel(origin)}
              </button>
              <button className="btn" onClick={() => navigate('/profile')}>Профиль</button>
              <button className="btn btn-gold"    onClick={() => navigate('/repair')}>Ремонт</button>
              <button className="btn btn-danger"  onClick={() => navigate('/pvp')}>Ещё раз</button>
            </div>}
          </div>

          {/* Журнал боя на экране итога — с сервера: сохраняется и листается
              по 10 строк (правка заказчика 20.10). */}
          {battleId && (
            <div className="battle-log-v2" style={{ marginTop: 8 }}>
              <div className="log-toggle-v2" style={{ cursor: 'default' }}>
                <span>Журнал боя</span>
              </div>
              <div className="log-body-v2"><BattleJournal battleId={battleId} refreshKey={currentRound} /></div>
            </div>
          )}
        </div>
      </div>
    )
  }

  // ── Общие части обоих экранов: план хода и поле с клетками ──
  const budget = getActionBudget(stance)
  const validation = validateTurnPlan({ stance, attackZones, attackHands, blockZones, targetParticipantId: ePart?.participantId, targetInRange, selectedMove })
  // Смена брони забирает весь ход: зоны не нужны, ход готов и так.
  const ready = !!selectedMove || validation.valid || !!swapPlan.armor
  const planEmpty = attackZones.length === 0 && blockZones.length === 0 && !selectedMove
  // Помощник и собака: вызов на поле, здоровье, тактика помощника.
  // С 02.01 (Дима) есть и в дуэли; в засаде сервер их не даёт, и кнопок нет.
  // Вызов помощника и собаки — отдельное действие, не ход: доступен и после хода.
  const canSummon = !battleOver && !actionMut.isPending && !!pPart?.isAlive
  const companionsBlock = <>
    {pPart?.helper && <div className="battle-companion">
      <BattleHelperBadge helper={pPart.helper} pending={helperTacticMut.isPending}
        onTactic={tactic => helperTacticMut.mutate(tactic)} />
      {!pPart.helper.summoned && pPart.helper.alive && (
        <button type="button" className="battle-summon" disabled={!canSummon || summonMut.isPending}
          onClick={() => summonMut.mutate('helper')}>Вызвать помощника</button>
      )}
    </div>}
    {pPart?.dog && <div className={'battle-dog' + (pPart.dog.alive ? '' : ' is-down')} aria-label="Собака в бою">
      <span><b>{pPart.dog.name}</b> ур. {pPart.dog.level}</span>
      <span>{pPart.dog.alive ? `${pPart.dog.hp}/${pPart.dog.hpMax} HP` : 'выбита'}{pPart.dog.damageDealt > 0 ? ` · укусила на ${pPart.dog.damageDealt}` : ''}</span>
      {!pPart.dog.summoned && pPart.dog.alive && (
        <button type="button" className="battle-summon" disabled={!canSummon || summonMut.isPending}
          onClick={() => summonMut.mutate('dog')}>Вызвать собаку</button>
      )}
    </div>}
  </>

  const grid = <BattleGrid playerName={playerName} enemyName={enemyName}
    playerDefeated={false} enemyDefeated={false}
    playerHit={playerHit} enemyHit={enemyHit}
    playerAttack={playerAttack} enemyAttack={enemyAttack} lastEvent={lastEvent}
    distance={currentDistance} playerPosition={pPart?.position}
    enemyPosition={ePart?.position} selectedMove={selectedMove} onSelectMove={position => { showError(''); selectMove(position) }}
    participants={boardParts} playerParticipantId={pPart?.participantId} arena={live?.arena} obstacles={live?.obstacles} scene={battleData?.scene}
    playerSide={pPart?.side} selectedTargetId={ePart?.participantId}
    onSelectTarget={setSelectedTargetId} range={playerRange ?? undefined}
    playerHp={pHp} enemyHp={ePart ? eHp : undefined}
    names={Object.fromEntries([
      ...profiles.map(profile => [profile.participantId, profile.name]),
      ...(live?.participants ?? []).flatMap((p: LiveParticipant) => [
        ...(p.helper ? [[`helper:${p.participantId}`, `${p.helper.name} (помощник)`]] : []),
        ...(p.dog ? [[`dog:${p.participantId}`, `${p.dog.name} (собака)`]] : []),
      ]),
    ])} />

  // ── Телефон: тот же новый бой потоковой композицией (правка 23.10:
  //    «на моб версии бой старый»). Блоки те же, что на сцене у
  //    компьютера, — поле, списки зон, кнопки-плашки и хроника, — но
  //    колонкой, в бумажной палитре городской оболочки. ──
  // Противник той же карточкой, что и в городе: фигура, раны по зонам, оружие в руках.
  const enemyCard: CardProfile = {
    nickname: enemyName, level: enemyProfile?.level ?? 0, rating: enemyProfile?.rating ?? null,
    hp: eHp, hpMax: eHpMax,
    avatar: enemyProfile?.avatar,
    gender: enemyProfile?.gender,
    weaponName: enemyProfile?.primaryHand,
    weaponCode: enemyProfile?.primaryWeaponCode,
    weaponType: enemyProfile?.primaryWeaponType,
    offhandName: enemyProfile?.secondaryHand,
    offhandCode: enemyProfile?.secondaryWeaponCode,
    offhandType: enemyProfile?.secondaryWeaponType,
    zoneArmor: enemyProfile?.zoneArmor,
  }

  // Самый первый ход в игре: рамка у кнопки, остальное затемнено. Одно действие, один раз.
  const spotlight = novice && char?.battlesTotal === 0 && live?.roundNumber === 1 && ready && canAct && !spotlightOff && submitButton
    ? <TourSpotlight target={submitButton} title="Твой первый бой" onClose={() => setSpotlightOff(true)}
        text={selectedMove ? 'Противник далеко, шаг к нему уже выбран. Нажми «Подойти».' : 'Удар в голову и два блока уже выбраны. Нажми «Ударить», бот подождёт.'} />
    : null

  if (isMobile) {
    // Две карточки в ряд: половина экрана без полей и зазора.
    const figureWidth = Math.max(120, Math.floor((window.innerWidth - 18) / 2))
    return (
      <div className="m-battle">
        {spotlight}
        <header className="m-battle__head">
          <span className="m-battle__title"><Sword size={13} /><b>Бой</b></span>
          {!live?.novice && <span className="battle-desk__timer">{timerText}</span>}
          <b className="m-battle__round">Раунд {currentRound} / 30</b>
          <span className={'m-battle__status' + (actionMut.isPending ? ' is-pending' : '')}>
            {actionMut.isPending ? 'Ход отправляется…' : fallen ? 'Вы выбыли, бой идёт без вас' : pPart?.frozen ? 'Вы замёрзли до конца боя' : pPart?.hasActedThisRound ? 'Ждём противника' : 'Ваш ход'}
          </span>
          <span className="m-battle__tools">
            <button type="button" aria-label="Боевой карман" title="Боевой карман" aria-expanded={pocketsOpen}
              onClick={() => { setShowLog(false); setPocketsOpen(value => !value) }}>
              <Backpack size={13} />{pocketSlots.filter(Boolean).length > 0 && <i>{pocketSlots.filter(Boolean).length}</i>}
            </button>
            <button type="button" className="is-surrender" aria-label="Сдаться" title="Сдаться" disabled={!canAct} onClick={() => act('surrender')}>
              <Flag size={13} />
            </button>
          </span>
        </header>

        {/* Свои и чужие жизни — одной строкой: на телефоне места под
            карточки-вырезы нет, а здоровье в бою главное. */}
        <div className="m-battle__fighters">
          <div className="m-battle__fighter">
            <img className="m-battle__avatar" alt="" draggable={false}
              src={char?.avatar ?? SPRITES[char?.gender === 'FEMALE' ? 'portrait-female' : 'portrait']} />
            <div className="m-battle__fighter-text">
              <span className="m-battle__name"><span className="m-battle__who">{playerName} · {char?.battleLevel ?? 0} ур.{ratingText(playerProfile?.rating)}</span><b className="m-battle__hpnum">{pHp}/{pHpMax}</b></span>
              <span className="m-battle__hp"><i style={{ transform: `scaleX(${pHpMax ? pHp / pHpMax : 0})` }} /></span>
            </div>
          </div>
          <div className={'m-battle__fighter is-enemy' + (ePart?.isAlive && ePart.hasActedThisRound ? ' is-acted' : '')} title={ePart?.hasActedThisRound ? 'Противник уже сходил' : undefined}>
            <img className="m-battle__avatar" alt={`Портрет: ${enemyName}`} draggable={false}
              src={enemyProfile?.avatar ?? SPRITES[enemyProfile?.gender === 'FEMALE' ? 'portrait-female' : 'portrait']} />
            <div className="m-battle__fighter-text">
              <span className="m-battle__name"><span className="m-battle__who">{enemyName} · {enemyProfile?.level ?? 0} ур.{ratingText(enemyProfile?.rating)}</span><b className="m-battle__hpnum">{eHp}/{eHpMax}</b></span>
              <span className="m-battle__hp is-enemy"><i style={{ transform: `scaleX(${eHpMax ? eHp / eHpMax : 0})` }} /></span>
            </div>
          </div>
        </div>

        <div className="m-battle__figures-bar">
          <button type="button" aria-expanded={figuresOpen} onClick={toggleFigures}>
            {figuresOpen ? 'Скрыть фигуры' : 'Показать фигуры'}
          </button>
        </div>
        {figuresOpen && (
          <div className="m-battle__figures" aria-label="Фигуры бойцов">
            <CardCutout width={figureWidth} wounds={pPart?.wounds ?? {}} liveHp={pPart ? { hp: pHp, hpMax: pHpMax } : undefined} />
            <CardCutout width={figureWidth} profile={enemyCard} wounds={ePart?.wounds ?? {}} className="is-enemy" />
          </div>
        )}

        <div className="m-battle__field" ref={mobileFieldRef}>
          <div className="battle-field-v3">
            {grid}
            {opponentInfo}
            <div className="battle-field-v3__meta battle-desk__meta">
              <span>Дистанция: <b>{currentDistance}</b></span>
              <span>Дальность: <b>{playerRange ?? '—'}</b></span>
              <span className={'battle-desk__plan' + (ready ? ' is-ready' : '')}>
                {selectedMove ? 'Шаг: в этот ход без удара и блока' : validation.valid ? 'Ход готов' : validation.reason}
              </span>
              <span className="m-battle__buttons">
                <button type="button" disabled={planEmpty} onClick={resetPlan}>Сбросить</button>
                <button type="button" ref={setSubmitButton} className="is-apply battle-submit-turn" disabled={!canAct || !ready || actionMut.isPending}
                  onClick={selectedMove ? submitMove : submitTurn}>
                  {actionMut.isPending ? 'Отправляем…' : submitLabel}
                </button>
              </span>
            </div>
          </div>
        </div>

        <div className="m-battle__zones">
          <BattleZoneList mode="block" title="Блок" selected={blockZones}
            limit={attackHands.length > 0 ? 2 : 4} disabled={!canAct || attackHands.length === 2}
            wounds={pPart?.wounds} onZone={toggleBlock} />
          <BattleZoneList mode="attack" title="Удар" selected={attackZones}
            selectedHands={attackHands} limit={blockZones.length > 0 ? 1 : 2}
            disabled={!canAct || !ePart?.participantId} disabledHands={disabledAttackHands}
            note={disabledAttackHands.length === 2 && outOfRangeHands.length > 0 ? 'Цель дальше, чем бьёт оружие' : undefined}
            wounds={ePart?.wounds} onHandZone={toggleAttackHand} />
        </div>

        <div className="m-battle__companions">
          {companionsBlock}
        </div>

        {battleId && <div className="m-battle__log">
          <PersistedBattleChronicle battleId={battleId} refreshKey={currentRound}
            playerSide={pPart?.side} onOpenLog={() => { setPocketsOpen(false); setShowLog(true) }} />
        </div>}

        <div className="m-battle__chat"><MobileChat /></div>

        {actionError && <div className="battle-error-v3" role="alert"><AlertTriangle size={13} /> {actionError}</div>}
        {(showLog || pocketsOpen) && <aside className="battle-drawer" aria-label={showLog ? 'Лог боя' : 'Боевой карман'}>
          <button type="button" className="battle-drawer__scrim" aria-label="Закрыть" onClick={() => { setShowLog(false); setPocketsOpen(false) }} />
          <section>
            <header><b>{showLog ? 'Лог боя' : 'Боевой карман'}</b><button type="button" onClick={() => { setShowLog(false); setPocketsOpen(false) }}>Закрыть</button></header>
            {showLog ? <div className="log-body-v2">
              {battleId && <BattleJournal battleId={battleId} refreshKey={currentRound} />}
            </div> : <>
              <BattlePockets slots={pocketSlots} canAct={canAct} open
                onOpenChange={setPocketsOpen} onUse={(id) => { setPocketsOpen(false); act('use_item', { itemInstanceId: id }) }} />
              <BattleSwap inventory={items} plan={swapPlan} canAct={canAct} open onChange={setSwapPlan}
                onSubmit={submitTurn} submitting={actionMut.isPending} />
            </>}
          </section>
        </aside>}
      </div>
    )
  }

  // ── Компьютер: бой на сцене города (правка заказчика 22.10) ──
  return (
      <BattleDesk
        playerWounds={pPart?.wounds ?? {}}
        playerHp={pPart ? { hp: pHp, hpMax: pHpMax } : undefined}
        enemyWounds={ePart?.wounds ?? {}}
        enemyTag={enemyParts.length > 1 ? 'Цель' : undefined}
        enemy={enemyCard}
        header={<header className="battle-desk__head">
          <Sword size={15} /><b>Бой</b>
          {!live?.novice && <span className="battle-desk__timer" title="Время на ход">{timerText}</span>}
          <b>Раунд {currentRound} / 30</b>
          <span>{playerName} {pHp}/{pHpMax} · {enemyName} {eHp}/{eHpMax}</span>
          <span className={'battle-desk__status' + (actionMut.isPending ? ' is-pending' : '')}>
            {actionMut.isPending ? 'Ход отправляется…' : fallen ? 'Вы выбыли, бой идёт без вас' : pPart?.frozen ? 'Вы замёрзли до конца боя' : pPart?.hasActedThisRound ? 'Ждём противника' : 'Ваш ход'}
          </span>
          <span className="battle-desk__tools">
            <button type="button" onClick={() => { setShowLog(false); setPocketsOpen(value => !value) }}>
              <Backpack size={13} /> Карман {pocketSlots.filter(Boolean).length}
            </button>
            <button type="button" onClick={() => { setPocketsOpen(false); setShowLog(value => !value) }}>Весь лог</button>
            <button type="button" className="is-surrender" disabled={!canAct} onClick={() => act('surrender')}>
              <Flag size={13} /> Сдаться
            </button>
          </span>
        </header>}
        field={<div className="battle-field-v3">
          {grid}
          {opponentInfo}
          {/* Кнопки хода — в полосе под полем, прямо над зонами (правка
              заказчика 22.10: «кнопки Применить и Сбросить сюда перенести»). */}
          <div className="battle-field-v3__meta battle-desk__meta">
            <span>Дистанция: <b>{currentDistance}</b></span>
            <span title="Сколько клеток достаёт оружие; у дальнобойного они подсвечены голубым">Дальность: <b>{playerRange ?? '—'}</b></span>
            <span className={'battle-desk__plan' + (ready ? ' is-ready' : '')}>
              {selectedMove ? 'Шаг: в этот ход без удара и блока' : validation.valid ? 'Ход готов' : validation.reason} · {budget.attacks} уд. / {budget.blocks} бл.
            </span>
            <span className="battle-desk__buttons">
              <button type="button" disabled={planEmpty} onClick={resetPlan}>Сбросить</button>
              <button type="button" ref={setSubmitButton} className="is-apply battle-submit-turn" disabled={!canAct || !ready || actionMut.isPending}
                onClick={selectedMove ? submitMove : submitTurn}>
                {actionMut.isPending ? 'Отправляем…' : submitLabel}
              </button>
            </span>
          </div>
        </div>}
        blockZones={<BattleZoneList mode="block" title="Блок" selected={blockZones}
          limit={attackHands.length > 0 ? 2 : 4} disabled={!canAct || attackHands.length === 2}
          wounds={pPart?.wounds} onZone={toggleBlock} />}
        attackZones={<BattleZoneList mode="attack" title="Удар" selected={attackZones}
          selectedHands={attackHands} limit={blockZones.length > 0 ? 1 : 2}
          disabled={!canAct || !ePart?.participantId} disabledHands={disabledAttackHands}
          note={disabledAttackHands.length === 2 && outOfRangeHands.length > 0 ? 'Цель дальше, чем бьёт оружие' : undefined}
          wounds={ePart?.wounds} onHandZone={toggleAttackHand} />}
        log={battleId ? <PersistedBattleChronicle battleId={battleId} refreshKey={currentRound}
          playerSide={pPart?.side} onOpenLog={() => { setPocketsOpen(false); setShowLog(true) }} /> : null}
        actions={<>
          <div className="battle-desk__companions">
            {companionsBlock}
          </div>
        </>}
        overlay={<>
          {spotlight}
          {actionError && <div className="battle-error-v3" role="alert"><AlertTriangle size={13} /> {actionError}</div>}
          {(showLog || pocketsOpen) && <aside className="battle-drawer" aria-label={showLog ? 'Лог боя' : 'Боевой карман'}>
            <button type="button" className="battle-drawer__scrim" aria-label="Закрыть" onClick={() => { setShowLog(false); setPocketsOpen(false) }} />
            <section>
              <header><b>{showLog ? 'Лог боя' : 'Боевой карман'}</b><button type="button" onClick={() => { setShowLog(false); setPocketsOpen(false) }}>Закрыть</button></header>
              {showLog ? <div className="log-body-v2">
                {battleId && <BattleJournal battleId={battleId} refreshKey={currentRound} />}
              </div> : <>
                <BattlePockets slots={pocketSlots} canAct={canAct} open
                  onOpenChange={setPocketsOpen} onUse={(id) => { setPocketsOpen(false); act('use_item', { itemInstanceId: id }) }} />
                <BattleSwap inventory={items} plan={swapPlan} canAct={canAct} open onChange={setSwapPlan}
                onSubmit={submitTurn} submitting={actionMut.isPending} />
              </>}
            </section>
          </aside>}
        </>}
      />
    )
}
