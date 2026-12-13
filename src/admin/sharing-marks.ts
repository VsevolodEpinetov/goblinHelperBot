import { db } from '../db/client';
import { recordAudit } from '../features/audit';

import { HttpError } from './http';

/**
 * Пометки «доложить»: совет выбирает в шеринге студию и месяц и говорит, куда положить
 * релиз. Дальше очередь разбирает агент пайплайна: скачивает, собирает, показывает
 * обложку в чате превью и заливает. Статус ведёт он же, админка его только показывает.
 */

export type MarkTier = 'regular' | 'plus';
export type MarkStatus = 'queued' | 'building' | 'review' | 'shipped' | 'failed';

export interface SharingMark {
  studio: string;
  period: string;
  tier: MarkTier;
  status: MarkStatus;
  note: string | null;
}

interface MarkRow {
  studio: string;
  period: string;
  tier: MarkTier;
  status: MarkStatus;
  note: string | null;
}

/** Пока агент не взял пометку в работу (или она не удалась), её можно снять. */
const REMOVABLE: ReadonlySet<MarkStatus> = new Set(['queued', 'failed']);

export async function listSharingMarks(): Promise<SharingMark[]> {
  const rows: MarkRow[] = await db('sharing_marks')
    .select('studio', 'period', 'tier', 'status', 'note')
    .orderBy(['period', 'studio']);
  return rows.map((row) => ({ ...row }));
}

export interface SetMarkInput {
  actorId: number;
  studio: string;
  period: string;
  tier: MarkTier;
  on: boolean;
}

export async function setSharingMark(input: SetMarkInput): Promise<SharingMark[]> {
  const key = { studio: input.studio, period: input.period, tier: input.tier };
  const existing: MarkRow | undefined = await db('sharing_marks').where(key).first();
  if (input.on) {
    if (existing && existing.status !== 'failed') return listSharingMarks();
    await db('sharing_marks')
      .insert({ ...key, status: 'queued', note: null, created_by: input.actorId })
      .onConflict(['studio', 'period', 'tier'])
      .merge({ status: 'queued', note: null, created_by: input.actorId, updated_at: db.fn.now() });
    await recordAudit({
      actorId: input.actorId,
      kind: 'sharing',
      action: 'sharing.mark',
      detail: key,
    });
    return listSharingMarks();
  }
  if (!existing) return listSharingMarks();
  if (!REMOVABLE.has(existing.status)) {
    throw new HttpError(409, 'mark_in_work', 'Агент уже взял релиз в работу — пометку не снять');
  }
  await db('sharing_marks').where(key).delete();
  await recordAudit({
    actorId: input.actorId,
    kind: 'sharing',
    action: 'sharing.unmark',
    detail: key,
  });
  return listSharingMarks();
}
