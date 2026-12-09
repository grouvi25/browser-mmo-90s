#!/usr/bin/env node
// Замок доски до пуша (09.12): тот же вопрос, что сервер задаст перед выкладкой,
// только раньше — чтобы узнать о конфликте до того, как код ушёл в main.
// Зовёт .githooks/pre-push. Без ключа доски или без сети не держит: последнее
// слово всё равно за сервером (шаг «Board lock» в CD). Подробно: docs/dev-board-lock.md.
import { execFileSync } from 'node:child_process'
import { existsSync, readFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'

const ZERO = /^0+$/
const BOARD = process.env.KOOP_BOARD_URL ?? 'https://kooperativ.space/api/dev-board'

const git = (...args) => execFileSync('git', args, { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 })

function token() {
  if (process.env.KOOP_DEV_TOKEN) return process.env.KOOP_DEV_TOKEN.trim()
  let file = ''
  try { file = git('config', '--get', 'koop.devTokenFile').trim() } catch { /* не задано */ }
  for (const path of [file, join(homedir(), '.kooperativ-dev-token')].filter(Boolean)) {
    if (existsSync(path)) {
      const text = readFileSync(path, 'utf8')
      return (text.match(/DEV_BOARD_TOKEN=([A-Za-z0-9_-]+)/)?.[1] ?? text).trim()
    }
  }
  return ''
}

function parse(raw) {
  return raw.split('\x1e').map(rec => rec.split('\x1f')).filter(p => p.length >= 5 && /^[0-9a-f]{40}$/.test(p[0].trim())).map(p => ({
    sha: p[0].trim(), email: p[1].trim(), name: p[2].trim(), message: p[3].trim(),
    files: p[4].split('\n').map(f => f.trim()).filter(Boolean),
  }))
}

// Выход через exitCode, не process.exit: на Windows Node падает (UV_HANDLE_CLOSING),
// если оборвать процесс сразу после fetch, — и git считал бы, что хук отказал.
async function main() {
  const stdin = readFileSync(0, 'utf8')
  const commits = []
  for (const line of stdin.split('\n').filter(Boolean)) {
    const [, localSha, remoteRef, remoteSha] = line.trim().split(/\s+/)
    if (remoteRef !== 'refs/heads/main' || ZERO.test(localSha)) continue
    let base = 'origin/main'
    if (!ZERO.test(remoteSha)) {
      try { git('cat-file', '-e', `${remoteSha}^{commit}`); base = remoteSha } catch { /* старой вершины нет локально */ }
    }
    commits.push(...parse(git('log', '--no-merges', '--format=%x1e%H%x1f%ae%x1f%an%x1f%B%x1f', '--name-only', `${base}..${localSha}`)))
  }
  if (!commits.length) return 0

  const key = token()
  if (!key) {
    console.error('Доска: ключа нет (~/.kooperativ-dev-token), проверка до пуша пропущена. Сервер всё равно проверит перед выкладкой.')
    return 0
  }

  let answer
  try {
    const response = await fetch(`${BOARD}/gate`, {
      method: 'POST', headers: { 'content-type': 'application/json', 'x-dev-token': key },
      body: JSON.stringify({ commits }), signal: AbortSignal.timeout(15_000),
    })
    answer = response.ok ? await response.json() : null
  } catch { answer = null }
  if (!answer) {
    console.error('Доска не ответила, проверка до пуша пропущена. Сервер всё равно проверит перед выкладкой.')
    return 0
  }
  if (answer.ok) {
    console.error(`Доска: ${commits.length} коммит(ов) — всё отмечено`)
    return 0
  }
  console.error('\nДоска НЕ пустит это на прод:')
  for (const p of answer.problems) console.error(`  - ${p}`)
  console.error([
    '',
    'Что делать:',
    '  • нет номера — перепишите сообщение коммита: «… (№229)» или «… (задача 146)»',
    '    (git commit --amend, пока не запушено); задачи нет — заведите: /task что сделать',
    '  • задача или файлы чужие — в группе: /yield 233, хозяин нажмёт «Уступаю»',
    '  • срочно и по делу — пушьте, Миша нажмёт «Пропустить» в сообщении бота',
    '',
  ].join('\n'))
  return 1
}

process.exitCode = await main()
