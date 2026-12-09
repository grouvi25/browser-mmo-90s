/**
 * Замок доски (09.12): двое разработчиков не должны править одно и то же.
 * Коммит в main выкатывается, только если в нём номер задачи, задача его
 * (или свободна) и файлы не правит чужая задача в работе.
 */
import { describe, expect, it } from 'vitest'
import type { DevBoardItem } from '@prisma/client'
import { evaluate, lockable, parseCloses, parseGitLog, parseRefs, type GateCommit, type GateSettings } from '../../modules/dev-board/dev-board.gate'

const cfg: GateSettings = { gitAuthors: { 'misha@test': 'Миша', 'egor@test': 'Егор' } }
const sha = (n: number) => n.toString(16).padStart(40, 'a')

function item(over: Partial<DevBoardItem>): DevBoardItem {
  return {
    id: 1, ticketNumber: null, title: 'x', note: null, status: 'OPEN', takenBy: null, doneBy: null, createdBy: null, messageId: null,
    files: [], yieldTo: [], lastPushAt: new Date(), remindedAt: null, createdAt: new Date(), updatedAt: new Date(), ...over,
  }
}
const commit = (over: Partial<GateCommit>): GateCommit => ({ sha: sha(1), email: 'misha@test', name: 'GroUvi', message: 'Правка (№229)', files: ['backend/a.ts'], ...over })

describe('замок доски', () => {
  it('номера задач: «№229», «задача 146»; «готово» — что закрыть после выкладки', () => {
    expect(parseRefs('Свалка (№234), заодно №229 и задача 146')).toEqual([{ ticket: 234 }, { ticket: 229 }, { task: 146 }])
    expect(parseRefs('без номера')).toEqual([])
    expect(parseCloses('Мини-карта (№228)\n\nГотово: №228, №233')).toEqual([{ ticket: 228 }, { ticket: 233 }])
    expect(parseCloses('закрывает задача 146')).toEqual([{ task: 146 }])
    expect(parseCloses('Правка (№229)')).toEqual([])
  })

  it('свободная задача берётся за автора коммита, файлы записываются за ней', () => {
    const r = evaluate([commit({})], [item({ id: 10, ticketNumber: 229 })], cfg)
    expect(r.ok).toBe(true)
    expect(r.takes).toEqual([{ itemId: 10, person: 'Миша' }])
    expect([...r.touched.get(10)!]).toEqual(['backend/a.ts'])
  })

  it('без номера, чужая задача, неизвестный автор — выкладка стоит', () => {
    const items = [item({ id: 10, ticketNumber: 229, status: 'TAKEN', takenBy: 'Егор' })]
    expect(evaluate([commit({ message: 'просто правка' })], items, cfg).problems[0]).toMatchObject({ kind: 'noref' })
    expect(evaluate([commit({})], items, cfg).problems[0]).toMatchObject({ kind: 'taken', owner: 'Егор', person: 'Миша' })
    expect(evaluate([commit({ email: 'who@test' })], items, cfg).problems[0]).toMatchObject({ kind: 'author' })
    expect(evaluate([commit({ message: '№999' })], items, cfg).problems[0]).toMatchObject({ kind: 'missing' })
    // «Миша (нейронка)» — тот же Миша.
    expect(evaluate([commit({})], [item({ id: 10, ticketNumber: 229, status: 'TAKEN', takenBy: 'Миша (нейронка)' })], cfg).ok).toBe(true)
  })

  it('файлы чужой задачи в работе заняты, пока хозяин не уступил; общие файлы не замок', () => {
    const egor = item({ id: 20, ticketNumber: 228, status: 'TAKEN', takenBy: 'Егор', files: ['frontend/src/pages/outskirts/outskirts-page.tsx'] })
    const mine = item({ id: 10, ticketNumber: 229 })
    const touching = commit({ files: ['frontend/src/pages/outskirts/outskirts-page.tsx', 'backend/package-lock.json'] })
    const blocked = evaluate([touching], [egor, mine], cfg)
    expect(blocked.problems).toEqual([expect.objectContaining({ kind: 'locked', itemId: 20, owner: 'Егор', files: ['frontend/src/pages/outskirts/outskirts-page.tsx'] })])
    expect(evaluate([touching], [{ ...egor, yieldTo: ['Миша'] }, mine], cfg).ok).toBe(true)
    // Двое суток тишины по его задаче — замок не держит.
    expect(evaluate([touching], [{ ...egor, lastPushAt: new Date(Date.now() - 49 * 3_600_000) }, mine], cfg).ok).toBe(true)
    // Свои файлы своей задачи — можно.
    expect(evaluate([commit({ email: 'egor@test', message: '№228', files: egor.files })], [egor], cfg).ok).toBe(true)
    expect(lockable('backend/package-lock.json')).toBe(false)
    expect(lockable('docs/x.txt')).toBe(false)
    expect(lockable('backend/prisma/migrations/1/migration.sql')).toBe(false)
  })

  it('Миша пропустил коммит — он проходит; привязка задним числом считается номером', () => {
    const items = [item({ id: 146 })]
    expect(evaluate([commit({ message: 'без номера' })], items, { ...cfg, allowed: [sha(1)] }).ok).toBe(true)
    expect(evaluate([commit({ message: 'без номера' })], items, { ...cfg, links: { [sha(1)]: [146] } }).takes).toEqual([{ itemId: 146, person: 'Миша' }])
  })

  it('разбор git log: записи, тело на несколько строк, файлы', () => {
    const raw = `\x1e${sha(1)}\x1fmisha@test\x1fGroUvi\x1fЗаголовок (№229)\n\nТело\x1f\nbackend/a.ts\nfrontend/b.tsx\n\x1e${sha(2)}\x1fegor@test\x1fBr1Im\x1fВторой\x1f\n`
    expect(parseGitLog(raw)).toEqual([
      { sha: sha(1), email: 'misha@test', name: 'GroUvi', message: 'Заголовок (№229)\n\nТело', files: ['backend/a.ts', 'frontend/b.tsx'] },
      { sha: sha(2), email: 'egor@test', name: 'Br1Im', message: 'Второй', files: [] },
    ])
  })
})
