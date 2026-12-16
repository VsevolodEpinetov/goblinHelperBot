import { logger } from '../../core/observability';
import { db, type DbConn } from '../../db/client';

/**
 * Журнал совета: кто, что и с кем сделал. Пишут админка и решения в боте
 * (заявки, переводы СБП), читает раздел «Журнал» и карточка участника.
 *
 * Запись идёт после того, как само действие состоялось, и её сбой действие не
 * отменяет: человеку уже ушёл ключ, откатывать его из-за журнала хуже.
 */

export type AuditKind =
  | 'applications'
  | 'sbp'
  | 'roles'
  | 'months'
  | 'scrolls'
  | 'trophies'
  | 'releases'
  | 'sharing'
  | 'collections'
  | 'voting'
  | 'access';

export type AuditTargetType = 'member' | 'month' | 'council' | 'release' | 'collection';

export interface AuditEntryInput {
  /** NULL — действие агента или самой системы. */
  actorId: number | null;
  kind: AuditKind;
  action: string;
  target?: { type: AuditTargetType; id: string | number };
  detail?: Record<string, unknown>;
}

export async function recordAudit(entry: AuditEntryInput, conn: DbConn = db): Promise<void> {
  try {
    await conn('admin_audit').insert({
      actor_id: entry.actorId,
      kind: entry.kind,
      action: entry.action,
      target_type: entry.target?.type ?? null,
      target_id: entry.target === undefined ? null : String(entry.target.id),
      detail: entry.detail === undefined ? null : JSON.stringify(entry.detail),
    });
  } catch (err) {
    logger.error({ err, action: entry.action }, 'audit: запись в журнал не удалась');
  }
}

export interface AuditEntry {
  id: number;
  at: string;
  actorId: number | null;
  actorName: string | null;
  kind: AuditKind;
  action: string;
  target: { type: AuditTargetType; id: string; name: string | null } | null;
  detail: Record<string, unknown>;
}

export interface AuditQuery {
  kind?: AuditKind;
  /** Только эти разделы журнала — для того, кому открыта часть админки. */
  kinds?: readonly AuditKind[];
  /** Действия, которые в выдачу не попадают. */
  exceptActions?: readonly string[];
  target?: { type: AuditTargetType; id: string };
  /** Только записи старше этого id — для подгрузки следующей страницы. */
  beforeId?: number;
  limit: number;
}

interface AuditRow {
  id: number | string;
  created_at: Date;
  actor_id: number | string | null;
  kind: AuditKind;
  action: string;
  target_type: AuditTargetType | null;
  target_id: string | null;
  detail: Record<string, unknown> | null;
  actor_first_name: string | null;
  actor_username: string | null;
  target_first_name: string | null;
  target_username: string | null;
}

/** Бот пишет 'not_set' вместо пустого юзернейма — это не имя. */
const displayName = (firstName: string | null, username: string | null): string | null =>
  firstName ?? (username && username !== 'not_set' ? `@${username}` : null);

export async function listAudit(query: AuditQuery): Promise<AuditEntry[]> {
  let builder = db('admin_audit')
    .leftJoin('users as actor', 'actor.id', 'admin_audit.actor_id')
    .leftJoin('users as target', function joinTarget() {
      this.on(
        db.raw("target.id::text = admin_audit.target_id and admin_audit.target_type = 'member'"),
      );
    })
    .orderBy('admin_audit.id', 'desc')
    .limit(query.limit)
    .select(
      'admin_audit.*',
      'actor.first_name as actor_first_name',
      'actor.username as actor_username',
      'target.first_name as target_first_name',
      'target.username as target_username',
    );
  if (query.kind) builder = builder.where('admin_audit.kind', query.kind);
  if (query.kinds) builder = builder.whereIn('admin_audit.kind', [...query.kinds]);
  if (query.exceptActions?.length) {
    builder = builder.whereNotIn('admin_audit.action', [...query.exceptActions]);
  }
  if (query.target) {
    builder = builder.where({
      'admin_audit.target_type': query.target.type,
      'admin_audit.target_id': query.target.id,
    });
  }
  if (query.beforeId) builder = builder.where('admin_audit.id', '<', query.beforeId);

  const rows: AuditRow[] = await builder;
  return rows.map((row) => ({
    id: Number(row.id),
    at: new Date(row.created_at).toISOString(),
    actorId: row.actor_id === null ? null : Number(row.actor_id),
    actorName: displayName(row.actor_first_name, row.actor_username),
    kind: row.kind,
    action: row.action,
    target:
      row.target_type && row.target_id
        ? {
            type: row.target_type,
            id: row.target_id,
            name: displayName(row.target_first_name, row.target_username),
          }
        : null,
    detail: row.detail ?? {},
  }));
}
