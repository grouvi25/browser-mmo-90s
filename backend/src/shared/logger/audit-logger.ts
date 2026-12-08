import { logger } from './logger'

type AuditEvent =
  | 'user.registered'
  | 'user.login'
  | 'user.logout'
  | 'user.login_failed'
  | 'user.password_reset_requested'
  | 'user.password_reset_unknown'
  | 'user.password_reset_done'
  | 'character.created'
  | 'item.purchased'
  | 'item.sold'
  | 'item.discarded'
  | 'item.equipped'
  | 'item.outfit_worn'
  | 'item.unequipped'
  | 'item.repaired'
  | 'battle.started'
  | 'battle.cleanup.legacy_waiting'
  | 'house_siege.filed'
  | 'house_siege.started'
  | 'house_siege.finished'
  | 'home_raid.filed'
  | 'home_raid.started'
  | 'home_raid.finished'
  | 'battle.application.created'
  | 'battle.application.started'
  | 'battle.application.cancelled'
  | 'battle.action'
  | 'battle.finished'
  | 'ambush.finished'
  | 'ambush.started'
  | 'outskirts.fight'
  | 'outskirts.attack'
  | 'outskirts.abandon'
  | 'battle.cleanup.orphaned'
  | 'battle.cleanup.released'
  | 'money.changed'
  | 'admin.action'
  | 'economy.suspicious'
  | 'idempotency.replayed'

export function audit(
  event: AuditEvent,
  payload: Record<string, unknown>
): void {
  logger.info({ audit: true, event, ...payload }, `[AUDIT] ${event}`)
}
