/**
 * Замок доски на выкладке (dev-board.gate.ts). Зовёт cd-gate.sh на сервере:
 *   node dist/scripts/dev-board-gate.js check <sha>    < git log (формат parseGitLog)
 *   node dist/scripts/dev-board-gate.js deployed <sha>
 * check: код 0 — выкатывать можно, 1 — нельзя (причины в выводе и в группе).
 * Доска не настроена или упала — выкладку не держим: замок не должен ронять прод.
 */
import { DevBoard, devBoardConfigured } from '../modules/dev-board/dev-board.service'
import { parseGitLog } from '../modules/dev-board/dev-board.gate'
import { prisma } from '../shared/db/prisma'

async function readStdin(): Promise<string> {
  const chunks: Buffer[] = []
  for await (const chunk of process.stdin) chunks.push(chunk as Buffer)
  return Buffer.concat(chunks).toString('utf8')
}

async function main() {
  const [mode, sha] = process.argv.slice(2)
  if (!/^[0-9a-f]{40}$/.test(sha ?? '')) { console.log('Плохой коммит'); return 2 }
  if (!devBoardConfigured()) { console.log('Доска не настроена — замок пропущен'); return 0 }
  if (mode === 'deployed') { await DevBoard.deployed(sha); return 0 }
  if (mode !== 'check') { console.log('Режим: check или deployed'); return 2 }
  const commits = parseGitLog(await readStdin())
  if (!commits.length) { console.log('Новых коммитов нет'); return 0 }
  const result = await DevBoard.gate(commits, { dry: false, sha })
  if (result.ok) { console.log(`Замок: ${commits.length} коммит(ов), всё отмечено на доске`); return 0 }
  console.log('Замок доски остановил выкладку:')
  for (const line of result.problems) console.log(`  - ${line}`)
  return 1
}

main()
  .then(async code => { await prisma.$disconnect().catch(() => {}); process.exit(code) })
  .catch(async err => {
    console.log(`Замок доски не сработал, выкладку не держим: ${err instanceof Error ? err.message : String(err)}`)
    await prisma.$disconnect().catch(() => {})
    process.exit(0)
  })
