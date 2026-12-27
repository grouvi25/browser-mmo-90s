/**
 * Запасная почта (задача 246): основная отказала — письмо уходит через вторую,
 * а рассылка вторую не трогает.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest'

const { sent, down, env } = vi.hoisted(() => ({
  sent: [] as Array<{ host: string; from: string }>,
  down: new Set<string>(),
  env: {} as Record<string, unknown>,
}))
vi.mock('nodemailer', () => ({
  default: {
    createTransport: ({ host }: { host: string }) => ({
      sendMail: async (message: { from: { address: string } }) => {
        if (down.has(host)) throw new Error(`550 лимит ${host}`)
        sent.push({ host, from: message.from.address })
      },
    }),
  },
}))

vi.mock('../../config/env', () => ({ env }))
vi.mock('../../shared/logger/logger', () => ({ logger: { error: () => {} } }))

import { mailConfigured, sendMail } from '../../shared/mail/mailer'

const letter = { to: 'player@example.test', subject: 'Код', text: '123456' }

describe('почта игры', () => {
  beforeEach(() => {
    sent.length = 0
    down.clear()
    for (const key of Object.keys(env)) delete env[key]
    Object.assign(env, {
      SMTP_HOST: 'main.test', SMTP_PORT: 2587, SMTP_USER: 'resend', SMTP_PASS: 'x', MAIL_FROM: 'noreply@kooperativ.space',
      SMTP2_HOST: 'spare.test', SMTP2_PORT: 2525, SMTP2_USER: 'noreply@kooperativ.space', SMTP2_PASS: 'y',
    })
  })

  it('пока основная жива, запасная молчит', async () => {
    expect(await sendMail(letter)).toEqual({ ok: true })
    expect(sent).toEqual([{ host: 'main.test', from: 'noreply@kooperativ.space' }])
  })

  it('основная отказала — письмо уходит через запасную', async () => {
    down.add('main.test')
    expect(await sendMail(letter)).toEqual({ ok: true })
    expect(sent).toEqual([{ host: 'spare.test', from: 'noreply@kooperativ.space' }])
  })

  it('рассылка запасную не трогает', async () => {
    down.add('main.test')
    expect(await sendMail(letter, { reserve: false })).toEqual({ ok: false, error: '550 лимит main.test' })
    expect(sent).toEqual([])
  })

  it('обе отказали или запасной нет — честный отказ, без настроек почты нет', async () => {
    down.add('main.test').add('spare.test')
    expect((await sendMail(letter)).ok).toBe(false)
    delete env.SMTP2_HOST
    expect(await sendMail(letter)).toEqual({ ok: false, error: '550 лимит main.test' })
    delete env.SMTP_HOST
    expect(mailConfigured()).toBe(false)
    expect((await sendMail(letter)).ok).toBe(false)
  })
})
