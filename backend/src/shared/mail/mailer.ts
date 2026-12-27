// =============================================================
// Отправка писем игры с noreply@kooperativ.space через SMTP.
//
// Почт две: основная (SMTP_*) и запасная у другого сервиса (SMTP2_*,
// необязательна). Основная отказала — лимит на сутки, обрыв связи, неверный
// пароль — то же письмо уходит через запасную. Рассылки запасную не трогают
// (reserve: false), иначе съедят и её, а она нужна для кодов и паролей.
//
// Почта без логина — своя программа отправки на сервере игры: письмо до неё
// идёт внутри сервера, поэтому без пароля и шифрования. Дальше шифрует она.
//
// Без настроек в окружении письма не уходят, остальное работает как
// раньше. Ошибки наружу не выбрасываются: упавшая почта не должна ронять
// запрос игрока — вызывающий решает, куда отправить ссылку взамен.
// =============================================================
import nodemailer, { type Transporter } from 'nodemailer'
import { env } from '../../config/env'
import { logger } from '../logger/logger'

export type MailMessage = { to: string; subject: string; text: string; html?: string; headers?: Record<string, string> }
type Box = { name: 'основная' | 'запасная'; host: string; port: number; auth?: { user: string; pass: string }; from: string }

function box(name: Box['name'], host?: string, port = 465, user?: string, pass?: string, sender?: string): Box[] {
  const from = sender ?? user
  // Логин без пароля — недописанная настройка, такую почту не берём.
  if (!host || !from || !user !== !pass) return []
  return [{ name, host, port, from, auth: user && pass ? { user, pass } : undefined }]
}

const boxes = (): Box[] => [
  ...box('основная', env.SMTP_HOST, env.SMTP_PORT, env.SMTP_USER, env.SMTP_PASS, env.MAIL_FROM),
  ...box('запасная', env.SMTP2_HOST, env.SMTP2_PORT, env.SMTP2_USER, env.SMTP2_PASS, env.SMTP2_FROM),
]

const transporters = new Map<Box['name'], Transporter>()

export function mailConfigured(): boolean {
  return boxes().length > 0
}

function transport(box: Box): Transporter {
  let transporter = transporters.get(box.name)
  if (!transporter) {
    transporter = nodemailer.createTransport({
      host: box.host,
      port: box.port,
      // 465 и 2465 (запасной порт Resend: Aeza режет 25/465/587) — сразу TLS,
      // на остальных шифрование включается командой, без него пароль не шлём.
      secure: box.port === 465 || box.port === 2465,
      ...(box.auth ? { requireTLS: true, auth: box.auth } : { ignoreTLS: true }),
      connectionTimeout: 15_000,
      greetingTimeout: 15_000,
      socketTimeout: 20_000,
    })
    transporters.set(box.name, transporter)
  }
  return transporter
}

export async function sendMail(message: MailMessage, options: { reserve?: boolean } = {}): Promise<{ ok: boolean; error?: string }> {
  const list = boxes().filter(box => box.name === 'основная' || options.reserve !== false)
  if (!list.length) return { ok: false, error: 'Почта не настроена: нет SMTP_HOST, SMTP_USER или SMTP_PASS' }
  let error = ''
  for (const box of list) {
    try {
      await transport(box).sendMail({ from: { name: 'Кооператив', address: box.from }, ...message })
      return { ok: true }
    } catch (err) {
      logger.error({ err, box: box.name }, '[Почта] Письмо не ушло')
      error = err instanceof Error ? err.message : String(err)
    }
  }
  return { ok: false, error }
}
