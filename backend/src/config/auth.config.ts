import { env } from './env'

export const AuthConfig = {
  jwt: {
    secret: env.JWT_SECRET,
    expiresIn: env.JWT_EXPIRES_IN,
  },
  bcrypt: {
    rounds: env.BCRYPT_ROUNDS,
  },
  session: {
    // Сессия в Redis живёт столько же, сколько токен (JWT_EXPIRES_IN, 30 дней).
    ttl: 60 * 60 * 24 * 30,
  },
} as const
