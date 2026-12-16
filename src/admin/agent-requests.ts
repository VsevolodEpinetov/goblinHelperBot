import { db } from '../db/client';
import { recordAudit } from '../features/audit';

/**
 * Просьбы «перепроверь сейчас». Агент на своей машине раз в минуту забирает свободные
 * просьбы и отчитывается по каждой. Повторная просьба о том же, пока прежняя не выполнена,
 * новой строки не заводит.
 */

export const RECHECK_KINDS = ['releases', 'collection'] as const;
export type RecheckKind = (typeof RECHECK_KINDS)[number];

/** Забранная, но так и не закрытая просьба снова свободна: процесс агента мог оборваться. */
const RETAKE_AFTER_MS = 30 * 60_000;
const RECENT_LIMIT = 15;

export interface Recheck {
  id: number;
  kind: RecheckKind;
  subject: string;
  label: string;
  requestedAt: string;
  takenAt: string | null;
  doneAt: string | null;
  ok: boolean | null;
  note: string | null;
}

interface RecheckRow {
  id: number;
  kind: RecheckKind;
  subject: string;
  label: string;
  requested_by: string | null;
  requested_at: Date;
  taken_at: Date | null;
  done_at: Date | null;
  ok: boolean | null;
  note: string | null;
}

const iso = (value: Date | null): string | null => (value ? new Date(value).toISOString() : null);

const toRecheck = (row: RecheckRow): Recheck => ({
  id: row.id,
  kind: row.kind,
  subject: row.subject,
  label: row.label,
  requestedAt: new Date(row.requested_at).toISOString(),
  takenAt: iso(row.taken_at),
  doneAt: iso(row.done_at),
  ok: row.ok,
  note: row.note,
});

export async function requestRecheck(input: {
  actorId: number;
  kind: RecheckKind;
  subject: string;
  label: string;
}): Promise<Recheck> {
  const open: RecheckRow | undefined = await db('agent_requests')
    .where({ kind: input.kind, subject: input.subject })
    .whereNull('done_at')
    .first();
  if (open) return toRecheck(open);
  const [row]: RecheckRow[] = await db('agent_requests')
    .insert({
      kind: input.kind,
      subject: input.subject,
      label: input.label,
      requested_by: input.actorId,
    })
    .returning('*');
  await recordAudit({
    actorId: input.actorId,
    kind: input.kind === 'releases' ? 'releases' : 'collections',
    action: input.kind === 'releases' ? 'release.recheck' : 'collection.recheck',
    target:
      input.kind === 'releases'
        ? { type: 'month', id: input.subject }
        : { type: 'collection', id: Number(input.subject) },
    detail: { label: input.label, ...(input.kind === 'releases' ? { period: input.subject } : {}) },
  });
  return toRecheck(row!);
}

/** Последние просьбы по каждому предмету этого вида: для кнопок на страницах. */
export async function latestRechecks(kind: RecheckKind, subject?: string): Promise<Recheck[]> {
  const rows: RecheckRow[] = await db('agent_requests')
    .distinctOn('subject')
    .where('kind', kind)
    .modify((query) => {
      if (subject !== undefined) void query.where('subject', subject);
    })
    .orderBy([{ column: 'subject' }, { column: 'requested_at', order: 'desc' }]);
  return rows.map(toRecheck);
}

export async function recentRechecks(): Promise<Recheck[]> {
  const rows: RecheckRow[] = await db('agent_requests')
    .orderBy('requested_at', 'desc')
    .limit(RECENT_LIMIT);
  return rows.map(toRecheck);
}

const freeRechecks = () =>
  db('agent_requests')
    .whereNull('done_at')
    .where((query) =>
      query.whereNull('taken_at').orWhere('taken_at', '<', new Date(Date.now() - RETAKE_AFTER_MS)),
    );

export async function countFreeRechecks(): Promise<number> {
  const [row] = await freeRechecks().count<{ count: string }[]>({ count: '*' });
  return Number(row?.count ?? 0);
}

export async function takeRechecks(): Promise<Recheck[]> {
  const rows: RecheckRow[] = await freeRechecks().update({ taken_at: db.fn.now() }).returning('*');
  return rows.sort((left, right) => left.id - right.id).map(toRecheck);
}

export async function finishRecheck(input: {
  id: number;
  ok: boolean;
  note: string | null;
}): Promise<void> {
  await db('agent_requests')
    .where('id', input.id)
    .whereNull('done_at')
    .update({
      done_at: db.fn.now(),
      ok: input.ok,
      note: input.note ? input.note.slice(0, 250) : null,
    });
}
