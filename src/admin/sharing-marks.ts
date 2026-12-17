import { db } from '../db/client';
import { recordAudit } from '../features/audit';

import { HttpError } from './http';

/**
 * Пометки «доложить»: совет выбирает в шеринге студию и месяц и говорит, куда положить
 * релиз. Дальше очередь разбирает агент пайплайна: скачивает, собирает, показывает
 * обложку в чате превью и заливает. Статус ведёт он же, админка его только показывает.
 */

export const MARK_TIERS = ['regular', 'plus', 'collection'] as const;
/** collection — сразу в канал коллекции студии, минуя канал месяца. */
export type MarkTier = (typeof MARK_TIERS)[number];
export type MarkStatus = 'queued' | 'building' | 'review' | 'shipped' | 'failed';
export const MARK_SOURCES = ['k2m', 'mpe', 'sop', 'bunker'] as const;
export type MarkSource = (typeof MARK_SOURCES)[number];

export interface SharingMark {
  studio: string;
  period: string;
  tier: MarkTier;
  status: MarkStatus;
  note: string | null;
  /** Откуда брать архив; null — агент выбирает самый полный. */
  source: MarkSource | null;
}

type MarkRow = SharingMark;

/** Пока агент не взял пометку в работу (или она не удалась), её можно снять. */
const REMOVABLE: ReadonlySet<MarkStatus> = new Set(['queued', 'failed']);

export async function listSharingMarks(): Promise<SharingMark[]> {
  const rows: MarkRow[] = await db('sharing_marks')
    .select('studio', 'period', 'tier', 'status', 'note', 'source')
    .orderBy(['period', 'studio']);
  return rows.map((row) => ({ ...row }));
}

export interface SetMarkInput {
  actorId: number;
  studio: string;
  period: string;
  tier: MarkTier;
  on: boolean;
  /** Откуда брать архив; null или пусто — самый полный. Ставится вместе с пометкой. */
  source?: MarkSource | null;
}

export async function setSharingMark(input: SetMarkInput): Promise<SharingMark[]> {
  const key = { studio: input.studio, period: input.period, tier: input.tier };
  const existing: MarkRow | undefined = await db('sharing_marks').where(key).first();
  if (input.on) {
    if (existing && existing.status !== 'failed') return listSharingMarks();
    const source = input.source !== undefined ? input.source : (existing?.source ?? null);
    await db('sharing_marks')
      .insert({ ...key, status: 'queued', note: null, source, created_by: input.actorId })
      .onConflict(['studio', 'period', 'tier'])
      .merge({
        status: 'queued',
        note: null,
        source,
        created_by: input.actorId,
        updated_at: db.fn.now(),
      });
    // One month is built from one archive: the other open marks of the month follow the choice.
    if (input.source !== undefined)
      await db('sharing_marks')
        .where({ studio: input.studio, period: input.period })
        .whereNot('tier', input.tier)
        .whereIn('status', [...REMOVABLE])
        .update({ source, updated_at: db.fn.now() });
    await recordAudit({
      actorId: input.actorId,
      kind: 'sharing',
      action: 'sharing.mark',
      detail: { ...key, source },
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

/** Источник для всех пометок студии и месяца, которые агент ещё не взял. */
export async function setMarkSource(input: {
  actorId: number;
  studio: string;
  period: string;
  source: MarkSource | null;
}): Promise<SharingMark[]> {
  const key = { studio: input.studio, period: input.period };
  const changed = await db('sharing_marks')
    .where(key)
    .whereIn('status', [...REMOVABLE])
    .update({ source: input.source, updated_at: db.fn.now() });
  if (changed === 0) {
    throw new HttpError(409, 'mark_in_work', 'Агент уже взял релиз в работу — источник не сменить');
  }
  await recordAudit({
    actorId: input.actorId,
    kind: 'sharing',
    action: 'sharing.source',
    detail: { ...key, source: input.source },
  });
  return listSharingMarks();
}
