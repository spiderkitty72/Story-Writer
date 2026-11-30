import type { Db } from '../db/index.js';
import { auditLog } from '../db/schema.js';

export type AuditAction =
  | 'setup.admin_created'
  | 'auth.login'
  | 'auth.login_failed'
  | 'auth.locked'
  | 'auth.logout'
  | 'auth.logout_all'
  | 'auth.password_changed'
  | 'auth.recovery_code_used'
  | 'auth.2fa_enabled'
  | 'auth.2fa_disabled'
  | 'auth.recovery_codes_regenerated'
  | 'session.revoked'
  | 'admin.user_created'
  | 'admin.user_updated'
  | 'admin.user_disabled'
  | 'admin.user_enabled'
  | 'admin.user_deleted'
  | 'admin.password_reset'
  | 'admin.2fa_reset'
  | 'admin.sessions_revoked'
  | 'admin.settings_updated';

export async function audit(
  db: Db,
  entry: { action: AuditAction; actorId?: string | null; targetUserId?: string | null; ip?: string | null; detail?: unknown },
) {
  await db.insert(auditLog).values({
    action: entry.action,
    actorId: entry.actorId ?? null,
    targetUserId: entry.targetUserId ?? null,
    ip: entry.ip ?? null,
    detail: (entry.detail ?? null) as never,
  });
}
