/**
 * Замок доски на выкладке (09.12): коммит берёт свободную задачу и занимает её
 * файлы; чужой коммит в эти файлы стоит, пока хозяин не уступит; после
 * выкладки «Готово: №…» закрывает задачу и снимает замок.
 */
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import { BoardGate, type GateCommit } from '../../modules/dev-board/dev-board.gate'
import { cleanDatabase, testPrisma } from './helpers'

const sha = (n: number) => n.toString(16).padStart(40, 'b')
const commit = (n: number, over: Partial<GateCommit>): GateCommit => ({ sha: sha(n), email: 'misha@test', name: 'GroUvi', message: '', files: [], ...over })
const done = async (id: number, who: string) => { await testPrisma.devBoardItem.update({ where: { id }, data: { status: 'DONE', doneBy: who, files: [], yieldTo: [] } }) }

describe('замок доски на выкладке', () => {
  beforeAll(() => testPrisma.$connect())
  beforeEach(async () => {
    await cleanDatabase()
    await testPrisma.devBoardItem.deleteMany()
    await testPrisma.siteSetting.create({ data: { key: 'dev_board', value: { gitAuthors: { 'misha@test': 'Миша', 'egor@test': 'Егор' } } } })
  })
  afterAll(() => testPrisma.$disconnect())

  it('взял по коммиту, чужой коммит в те же файлы стоит до «Уступаю», «Готово» закрывает после выкладки', async () => {
    const task = await testPrisma.devBoardItem.create({ data: { title: 'Мини-карта' } })
    const other = await testPrisma.devBoardItem.create({ data: { title: 'Добыча' } })
    const page = 'frontend/src/pages/outskirts/outskirts-page.tsx'

    // Проверка до пуша ничего не пишет.
    const dry = await BoardGate.check([commit(1, { email: 'egor@test', message: `Мини-карта (задача ${task.id})`, files: [page] })], { dry: true })
    expect(dry.ok).toBe(true)
    expect((await testPrisma.devBoardItem.findUniqueOrThrow({ where: { id: task.id } })).status).toBe('OPEN')

    const first = await BoardGate.check([commit(1, { email: 'egor@test', message: `Мини-карта (задача ${task.id})`, files: [page] })], { dry: false, sha: sha(1) })
    expect(first.ok).toBe(true)
    expect(await testPrisma.devBoardItem.findUniqueOrThrow({ where: { id: task.id } })).toMatchObject({ status: 'TAKEN', takenBy: 'Егор', files: [page] })

    // Миша по своей задаче лезет в файл Егора — стоп, в настройках запомнена остановка.
    const clash = [commit(2, { message: `Добыча (задача ${other.id})`, files: [page] })]
    const blocked = await BoardGate.check(clash, { dry: false, sha: sha(2) })
    expect(blocked.ok).toBe(false)
    expect(blocked.problems[0]).toContain('их правит Егор')
    const blocks = ((await testPrisma.siteSetting.findUniqueOrThrow({ where: { key: 'dev_board' } })).value as { blocks: Record<string, unknown> }).blocks
    const blockId = Object.keys(blocks)[0]
    expect(await BoardGate.yieldFor(blockId, 0, 'Миша')).toBe('Уступить может только Егор')
    expect(await BoardGate.yieldFor(blockId, 0, 'Егор')).toBe('Уступил')
    expect((await BoardGate.check(clash, { dry: false, sha: sha(2) })).ok).toBe(true)

    // Теперь этот файл правит и Миша: Егор в него тоже не выкатит, пока Миша не закончит.
    const egorAgain = [commit(3, { email: 'egor@test', message: `Мини-карта\n\nГотово: задача ${task.id}`, files: [page] })]
    expect((await BoardGate.check(egorAgain, { dry: true })).problems[0]).toContain('их правит Миша')
    await done(other.id, 'Миша')
    // Выкладка Егора: «Готово» закрывает задачу.
    await BoardGate.check([commit(3, { email: 'egor@test', message: `Мини-карта\n\nГотово: задача ${task.id}`, files: [page] })], { dry: false, sha: sha(3) })
    await BoardGate.deployed(sha(3), done)
    expect(await testPrisma.devBoardItem.findUniqueOrThrow({ where: { id: task.id } })).toMatchObject({ status: 'DONE', doneBy: 'Егор', files: [] })
  })

  it('Миша пропускает остановленный коммит; другой не может; без номера — стоп', async () => {
    const lone = [commit(5, { message: 'правка без номера', files: ['backend/x.ts'] })]
    expect((await BoardGate.check(lone, { dry: false, sha: sha(5) })).ok).toBe(false)
    const blocks = ((await testPrisma.siteSetting.findUniqueOrThrow({ where: { key: 'dev_board' } })).value as { blocks: Record<string, unknown> }).blocks
    const blockId = Object.keys(blocks)[0]
    expect(await BoardGate.allow(blockId, 'Егор', false)).toBe('Пропускает только Миша')
    expect(await BoardGate.allow(blockId, 'Миша', true)).toBe('Пропущено')
    expect((await BoardGate.check(lone, { dry: false, sha: sha(5) })).ok).toBe(true)
  })

  it('задача сутки без движения — напоминание, ещё сутки — снята', async () => {
    const old = new Date(Date.now() - 25 * 3_600_000)
    const t = await testPrisma.devBoardItem.create({ data: { title: 'Старьё', status: 'TAKEN', takenBy: 'Егор', lastPushAt: old, files: ['a.ts'] } })
    const freed: number[] = []
    await BoardGate.sweep(async id => { freed.push(id) })
    expect((await testPrisma.devBoardItem.findUniqueOrThrow({ where: { id: t.id } })).remindedAt).not.toBeNull()
    expect(freed).toEqual([])
    expect(await BoardGate.alive(t.id, 'Миша')).toBe('Подтверждает Егор')
    await BoardGate.sweep(async id => { freed.push(id) }, Date.now() + 25 * 3_600_000)
    expect(freed).toEqual([t.id])
  })
})
