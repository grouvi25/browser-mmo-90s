import { z } from 'zod'

const EnvSchema = z.object({
  NODE_ENV:         z.enum(['development', 'production', 'test']).default('development'),
  PORT:             z.coerce.number().default(4000),
  APP_URL:          z.string().url().default('http://localhost:3000'),
  API_URL:          z.string().url().default('http://localhost:4000'),

  JWT_SECRET:       z.string().min(32),
  // 01.12: игроков часто выкидывало — вход живёт 30 дней (было 7).
  JWT_EXPIRES_IN:   z.string().default('30d'),

  DATABASE_URL:     z.string().min(1),
  REDIS_URL:        z.string().default('redis://localhost:6379'),

  LOG_LEVEL:        z.enum(['trace', 'debug', 'info', 'warn', 'error', 'fatal']).default('info'),
  BCRYPT_ROUNDS:    z.coerce.number().default(10),
  CORS_ORIGIN:      z.string().default('http://localhost:3000'),

  // Worker mode flag
  WORKER_MODE:      z.string().optional().transform(v => v === 'true'),

  // Оповещения в Telegram. Необязательны: без них всё работает как
  // раньше, алерты просто остаются в админке. Токен живёт только в
  // окружении — ни в базе, ни в ответах API его нет, иначе доступ к
  // админке означал бы и доступ к боту.
  TELEGRAM_BOT_TOKEN: z.string().optional(),
  TELEGRAM_CHAT_ID:   z.string().optional(),
  TELEGRAM_SIGNUP_CHAT_ID: z.string().regex(/^[1-9]\d*$/).or(z.literal('')).optional(),
  // Доска разработчиков: закрытая группа в Telegram (тот же бот) и ключ
  // для нейронок. Без них доски нет, алерты работают как раньше.
  DEV_BOARD_CHAT_ID:  z.string().optional(),
  DEV_BOARD_TOKEN:    z.string().min(24).optional(),
  /** Имена в карточках: «ник_в_тг=Имя» через запятую. */
  DEV_BOARD_NAMES:    z.string().optional(),
  /** Ник в Telegram того, кто ставит рейтинг разработчикам. */
  DEV_BOARD_OWNER:    z.string().default('GroYvi'),

  // Почта игры (noreply@kooperativ.space на Beget): письма со ссылкой на
  // новый пароль. Необязательна: без неё ссылка уходит в бот администрации.
  SMTP_HOST:          z.string().optional(),
  SMTP_PORT:          z.coerce.number().int().default(465),
  SMTP_USER:          z.string().optional(),
  SMTP_PASS:          z.string().optional(),
  MAIL_FROM:          z.string().email().optional(),
  // Запасная почта у другого сервиса: берётся, когда основная отказала (27.12
  // рассылка съела суточный лимит, и коды входа в админку перестали уходить).
  // Необязательна. SMTP2_FROM — если ящик отправителя другой. Без логина и
  // пароля — своя программа отправки на сервере игры, тогда SMTP2_FROM нужен.
  SMTP2_HOST:         z.string().optional(),
  SMTP2_PORT:         z.coerce.number().int().default(2525),
  SMTP2_USER:         z.string().optional(),
  SMTP2_PASS:         z.string().optional(),
  SMTP2_FROM:         z.string().email().optional(),

  // Защита регистрации (auth/registration-guard.ts). По умолчанию предел по
  // IP и проверка почтового домена включены только на проде.
  REGISTRATION_IP_DAILY_LIMIT: z.coerce.number().int().min(0).optional(),
  EMAIL_MX_CHECK:     z.enum(['on', 'off']).optional(),
  // Старый вход в админку логином и паролем учётки admin_users (до 30.10).
  // По умолчанию выключен на проде: там входят сотрудники с кодом из письма.
  // 'on' — аварийно вернуть, если почта с кодами легла.
  ADMIN_LEGACY_LOGIN: z.enum(['on', 'off']).optional(),
  // Яндекс SmartCaptcha: серверный ключ — секрет, клиентский отдаётся
  // странице регистрации. Без ключей капча выключена.
  SMARTCAPTCHA_SERVER_KEY: z.string().optional(),
  SMARTCAPTCHA_CLIENT_KEY: z.string().optional(),
  // Пуши в приложение (Firebase Cloud Messaging): ключ сервисного аккаунта
  // из проекта Firebase — JSON целиком или он же в base64. Без него пуши
  // выключены, игра работает как раньше. Секрет: только в окружении.
  FCM_SERVICE_ACCOUNT: z.string().optional(),
  // Логины сотрудников через запятую, которым вход в админку без кода из письма
  // (тестовые аккаунты разработчика). Пусто — код нужен всем.
  STAFF_NO_CODE_LOGINS: z.string().optional(),
  // Эквайринг Т-Банка: терминал и пароль из личного кабинета эквайринга. Без них
  // покупка долларов на сайте выключена. Адрес API: тестовый
  // https://rest-api-test.tinkoff.ru/v2 или боевой (по умолчанию).
  TBANK_TERMINAL_KEY: z.string().optional(),
  TBANK_PASSWORD:     z.string().optional(),
  TBANK_API_URL:      z.string().url().default('https://securepay.tinkoff.ru/v2'),
  // Чек 54-ФЗ: система налогообложения продавца (osn, usn_income, usn_income_outcome,
  // esn, patent) и НДС позиции (none, vat0, vat10, vat20...). 'off' — чек не передавать.
  TBANK_RECEIPT:      z.enum(['on', 'off']).default('on'),
  TBANK_TAXATION:     z.string().default('usn_income'),
  TBANK_VAT:          z.string().default('none'),
})

function loadEnv() {
  const parsed = EnvSchema.safeParse(process.env)
  if (!parsed.success) {
    console.error('❌ Invalid environment variables:')
    console.error(parsed.error.flatten().fieldErrors)
    process.exit(1)
  }
  return parsed.data
}

export const env = loadEnv()
export type Env = typeof env
