import { test, expect } from '@playwright/test'
import { appendAttackZone, battleOutcome, getActionBudget, getTurnPlanText, noviceHint, noviceTurn, removeAttackZone, selectAutomaticAttack, submitWithRetry, toggleAutomaticBlockSlot, toggleZone, validateTurnPlan } from '../../src/pages/battle/battle-view-model'

test.describe('battle phase A view model', () => {
  for (const [stance, attacks, blocks] of [
    ['attack2', 2, 0],
    ['mixed', 1, 2],
    ['defense4', 0, 4],
  ] as const) {
    test(`exposes ${stance} budget`, () => {
      expect(getActionBudget(stance)).toMatchObject({ attacks, blocks })
    })
  }

  test('toggles a zone without silently replacing a full selection', () => {
    expect(toggleZone([], 'HEAD', 1)).toEqual(['HEAD'])
    expect(toggleZone(['HEAD'], 'CHEST', 1)).toEqual(['HEAD'])
    expect(toggleZone(['HEAD'], 'HEAD', 1)).toEqual([])
  })

  test('keeps attacks ordered and allows duplicate target zones', () => {
    expect(appendAttackZone([], 'RIGHT_ARM', 2)).toEqual(['RIGHT_ARM'])
    expect(appendAttackZone(['RIGHT_ARM'], 'RIGHT_ARM', 2)).toEqual(['RIGHT_ARM', 'RIGHT_ARM'])
    expect(appendAttackZone(['RIGHT_ARM', 'RIGHT_ARM'], 'HEAD', 2)).toEqual(['RIGHT_ARM', 'RIGHT_ARM'])
    expect(removeAttackZone(['RIGHT_ARM', 'LEFT_ARM'], 0)).toEqual(['LEFT_ARM'])
  })

  test('derives attack2 only when no defence choice would be erased', () => {
    const first = selectAutomaticAttack({ stance: 'defense4', attackZones: [], attackHands: [], blockZones: [] }, 'RIGHT_HAND', 'HEAD')
    const attack2 = selectAutomaticAttack(first, 'LEFT_HAND', 'CHEST')
    expect(attack2).toEqual({ stance: 'attack2', attackHands: ['LEFT_HAND', 'RIGHT_HAND'], attackZones: ['CHEST', 'HEAD'], blockZones: [] })
    expect(toggleAutomaticBlockSlot(attack2, 'LEGS', 0)).toEqual(attack2)
  })

  test('locks the second attack after defence starts and never deletes prior choices', () => {
    let plan = toggleAutomaticBlockSlot({ stance: 'defense4', attackZones: [], attackHands: [], blockZones: [] }, 'HEAD', 0)
    plan = toggleAutomaticBlockSlot(plan, 'CHEST', 0)
    plan = selectAutomaticAttack(plan, 'LEFT_HAND', 'LEGS')
    expect(plan).toEqual({ stance: 'mixed', attackHands: ['LEFT_HAND'], attackZones: ['LEGS'], blockZones: ['HEAD', 'CHEST'] })
    expect(selectAutomaticAttack(plan, 'RIGHT_HAND', 'CHEST')).toEqual(plan)
    expect(toggleAutomaticBlockSlot(plan, 'LEGS', 0)).toEqual(plan)
  })

  test('allows four blocks when no attack is selected', () => {
    const plan = { stance: 'defense4', attackZones: [], attackHands: [], blockZones: [] } as const
    let next = toggleAutomaticBlockSlot(plan, 'HEAD', 0)
    next = toggleAutomaticBlockSlot(next, 'CHEST', 0)
    next = toggleAutomaticBlockSlot(next, 'LEFT_ARM', 0)
    next = toggleAutomaticBlockSlot(next, 'LEGS', 0)
    expect(next).toEqual({ stance: 'defense4', attackHands: [], attackZones: [], blockZones: ['HEAD', 'CHEST', 'LEFT_ARM', 'LEGS'] })
  })

  test('принимает два блока на одну зону и отбрасывает третий', () => {
    const empty = { stance: 'defense4', attackZones: [], attackHands: [], blockZones: [] } as const
    let plan = toggleAutomaticBlockSlot(empty, 'CHEST', 0)
    plan = toggleAutomaticBlockSlot(plan, 'CHEST', 1)
    expect(plan.blockZones).toEqual(['CHEST', 'CHEST'])
    // третьей ячейки на зоне нет, но проверяем и саму границу
    expect(toggleAutomaticBlockSlot(plan, 'CHEST', 2).blockZones).toEqual(['CHEST', 'CHEST'])
    // повторный клик по занятой ячейке снимает блок
    expect(toggleAutomaticBlockSlot(plan, 'CHEST', 1).blockZones).toEqual(['CHEST'])
  })

  test('клик по второй ячейке пустой зоны кладёт блок в первую', () => {
    // Модель считает не ячейки, а количество блоков на зоне: номер слота
    // нужен ей только чтобы отличить постановку от снятия. Пустую вторую
    // ячейку гасит панель, а модель на всякий случай не создаёт дырок.
    const empty = { stance: 'defense4', attackZones: [], attackHands: [], blockZones: [] } as const
    expect(toggleAutomaticBlockSlot(empty, 'LEGS', 1).blockZones).toEqual(['LEGS'])
  })

  test('describes complete mixed plan', () => {
    expect(getTurnPlanText({ stance: 'mixed', attackZones: ['HEAD'], attackHands: ['RIGHT_HAND'], blockZones: ['CHEST', 'LEGS'] }))
      .toBe('1 удар: голова · 2 блока: корпус, ноги')
  })

  test('describes movement instead of zonal plan', () => {
    expect(getTurnPlanText({ stance: 'attack2', attackZones: ['HEAD'], blockZones: [], selectedMove: { x: 3, y: 2 } }))
      .toBe('Движение: клетка 3:2')
  })

  test('rejects missing target and incomplete budgets', () => {
    expect(validateTurnPlan({ stance: 'attack2', attackZones: [], blockZones: [], targetParticipantId: null, targetInRange: true }).reason)
      .toBe('Выберите цель')
    expect(validateTurnPlan({ stance: 'attack2', attackZones: ['HEAD'], blockZones: [], targetParticipantId: 'enemy', targetInRange: true }).valid)
      .toBe(false)
    expect(validateTurnPlan({ stance: 'mixed', attackZones: ['HEAD'], attackHands: ['RIGHT_HAND'], blockZones: ['CHEST'], targetParticipantId: 'enemy', targetInRange: true }).reason)
      .toContain('зону блока')
  })

  test('requires a source hand for each attack and both hands for attack2', () => {
    expect(validateTurnPlan({ stance: 'mixed', attackZones: ['HEAD'], attackHands: [], blockZones: ['CHEST', 'LEGS'], targetParticipantId: 'enemy', targetInRange: true }).valid).toBe(false)
    expect(validateTurnPlan({ stance: 'attack2', attackZones: ['HEAD', 'CHEST'], attackHands: ['LEFT_HAND', 'LEFT_HAND'], blockZones: [], targetParticipantId: 'enemy', targetInRange: true }).reason).toContain('обе руки')
  })

  test('rejects out of range target', () => {
    expect(validateTurnPlan({ stance: 'attack2', attackZones: ['HEAD', 'CHEST'], attackHands: ['LEFT_HAND', 'RIGHT_HAND'], blockZones: [], targetParticipantId: 'enemy', targetInRange: false }))
      .toEqual({ valid: false, reason: 'Цель вне досягаемости' })
  })

  test('accepts all complete plans and movement', () => {
    expect(validateTurnPlan({ stance: 'attack2', attackZones: ['HEAD', 'CHEST'], attackHands: ['LEFT_HAND', 'RIGHT_HAND'], blockZones: [], targetParticipantId: 'enemy', targetInRange: true }).valid).toBe(true)
    expect(validateTurnPlan({ stance: 'mixed', attackZones: ['HEAD'], attackHands: ['RIGHT_HAND'], blockZones: ['CHEST', 'LEGS'], targetParticipantId: 'enemy', targetInRange: true }).valid).toBe(true)
    expect(validateTurnPlan({ stance: 'defense4', attackZones: [], blockZones: ['HEAD', 'CHEST', 'LEFT_ARM', 'LEGS'], targetParticipantId: null, targetInRange: false }).valid).toBe(true)
    expect(validateTurnPlan({ stance: 'attack2', attackZones: [], blockZones: [], targetParticipantId: null, targetInRange: false, selectedMove: { x: 2, y: 2 } }).valid).toBe(true)
  })
})

// Задача 235: новичку ход собран заранее.
test('готовый ход новичка: достаёт — бьёт рукой с оружием, далеко — шагает к цели', () => {
  const at = (x: number, y: number) => ({ position: { x, y }, isAlive: true, hasActedThisRound: false })
  const turn = (enemyX: number, hands: { hand: 'LEFT_HAND' | 'RIGHT_HAND'; range: number; armed: boolean }[]) =>
    noviceTurn({ player: at(2, 5), enemy: at(enemyX, 5), participants: [at(2, 5), at(enemyX, 5)], hands })
  const fists = [{ hand: 'LEFT_HAND' as const, range: 1, armed: false }, { hand: 'RIGHT_HAND' as const, range: 1, armed: false }]
  const near = turn(3, [fists[0], { hand: 'RIGHT_HAND', range: 1, armed: true }])
  expect(near).toEqual({ kind: 'strike', plan: { stance: 'mixed', attackHands: ['RIGHT_HAND'], attackZones: ['HEAD'], blockZones: ['HEAD', 'CHEST'] } })
  expect(near?.kind === 'strike' && validateTurnPlan({ ...near.plan, targetParticipantId: 'bot', targetInRange: true }).valid).toBe(true)
  expect(turn(5, [{ hand: 'LEFT_HAND', range: 3, armed: true }, fists[1]])?.kind).toBe('strike')
  expect(turn(7, fists)).toEqual({ kind: 'move', to: { x: 3, y: 5 } })
})

test('строка новичка говорит, чем кончился удар и что нажать', () => {
  const base = { moving: false, ready: true, attacking: true, reason: '' }
  const strike = { hit: true, dodge: false, block: false, finalDamage: 25 }
  expect(noviceHint({ ...base, strike: null })).toContain('нажми «Ударить»')
  expect(noviceHint({ ...base, strike })).toContain('−25 HP')
  expect(noviceHint({ ...base, strike: { ...strike, block: true, finalDamage: 0 } })).toContain('другую зону')
  expect(noviceHint({ ...base, strike: null, moving: true })).toContain('«Подойти»')
  expect(noviceHint({ ...base, strike: null, attacking: false })).toContain('«Закрыться»')
})

// №299: Amadeus и Немо замёрзли оба, бой кончился ничьей, а экран писал «ПОРАЖЕНИЕ».
test('итог боя: ничья отличается от поражения', () => {
  const duel = { characterId: 'me', side: 1, isBotBattle: false }
  expect(battleOutcome({ winnerId: null }, duel)).toBe('draw')
  expect(battleOutcome({ winnerId: null, winnerSide: null }, duel)).toBe('draw')
  expect(battleOutcome({ result: 'DRAW' }, duel)).toBe('draw')
  expect(battleOutcome({ winnerId: 'me' }, duel)).toBe('win')
  expect(battleOutcome({ winnerSide: 1 }, duel)).toBe('win')
  expect(battleOutcome({ winnerId: 'other' }, duel)).toBe('lose')
  expect(battleOutcome({ winnerSide: 2 }, duel)).toBe('lose')
  const bot = { ...duel, isBotBattle: true }
  expect(battleOutcome({ result: 'PVE_LOSS', winnerId: null }, bot)).toBe('lose')
  expect(battleOutcome({ winnerId: null, winnerSide: null }, bot)).toBe('lose')
  expect(battleOutcome({ result: 'PVE_WIN' }, bot)).toBe('win')
})

test('ход, попавший на расчёт раунда, уходит повторно, другие отказы не повторяются', async () => {
  const failing = (code: string, failures: number) => {
    let calls = 0
    return { send: async () => { if (++calls <= failures) throw Object.assign(new Error(code), { code }); return 'ok' }, calls: () => calls }
  }
  const busy = failing('BATTLE_008', 2)
  expect(await submitWithRetry(busy.send, 4, 1)).toBe('ok')
  expect(busy.calls()).toBe(3)
  const stuck = failing('BATTLE_008', 99)
  await expect(submitWithRetry(stuck.send, 4, 1)).rejects.toThrow('BATTLE_008')
  expect(stuck.calls()).toBe(4)
  const refused = failing('BATTLE_005', 99)
  await expect(submitWithRetry(refused.send, 4, 1)).rejects.toThrow('BATTLE_005')
  expect(refused.calls()).toBe(1)
})
