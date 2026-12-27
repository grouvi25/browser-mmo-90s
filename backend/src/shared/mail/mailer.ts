// =============================================================
// Отправка писем игры с noreply@kooperativ.space через SMTP.
//
// Почт две: основная (SMTP_*) и запасная у другого сервиса (SMTP2_*,
// необязательна). Основная отказала — лимит на сутки, обрыв связи, неверный
// пароль — то же письмо уходит через запасную. Рассылки запасную не трогают
// (reserve: false), иначе съедят и её, а она нужна для кодов и паролей.
//
// Без настроек в окружении письма не уходят, остальное работает как
// раньше. Ошибки наружу не выбрасываются: упавшая почта не должна ронять
// запрос игрока — вызывающий решает, куда отправить ссылку взамен.
// =============================================================
import nodemailer, { type Transporter } from 'nodemailer'
import { env } from '../../config/env'
import { logger } from '../logger/logger'

export type MailMessage = { to: string; subject: string; text: string; html?: string; headers?: Record<string, string> }
type Box = { name: 'основная' | 'запасная'; host: string; port: number; user: string; pass: string; from: string }

function boxes(): Box[] {
  const list: Box[] = []
  if (env.SMTP_HOST && env.SMTP_USER && env.SMTP_PASS) {
    list.push({ name: 'основная', host: env.SMTP_HOST, port: env.SMTP_PORT, user: env.SMTP_USER, pass: env.SMTP_PASS, from: env.MAIL_FROM ?? env.SMTP_USER })
  }
  if (env.SMTP2_HOST && env.SMTP2_USER && env.SMTP2_PASS) {
    list.push({ name: 'запасная', host: env.SMTP2_HOST, port: env.SMTP2_PORT, user: env.SMTP2_USER, pass: env.SMTP2_PASS, from: env.SMTP2_FROM ?? env.SMTP2_USER })
  }
  return list
}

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
      requireTLS: true,
      auth: { user: box.user, pass: box.pass },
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
