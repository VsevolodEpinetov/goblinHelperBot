import { db } from '../db/client';
import { formatPeriod, periodFromDate } from '../shared/period';

import { periodRange } from './collection-order';

/**
 * Перерывы студии и «релиза не было» в одном списке: порядок докладки и полнота
 * коллекции смотрят только на итоговые месяцы, откуда бы пометка ни взялась.
 */

export interface Closure {
  id: number;
  from: string;
  /** null — перерыв идёт по сей день. */
  to: string | null;
}

interface ClosureRow {
  id: number;
  collection_id: number;
  from_period: string;
  to_period: string | null;
}

export const currentPeriod = (now: Date = new Date()): string => formatPeriod(periodFromDate(now));

/** Месяцы перерыва; открытый тянется до текущего месяца включительно. */
export function closureMonths(closure: Closure, now: Date = new Date()): string[] {
  const to = closure.to ?? currentPeriod(now);
  return closure.from <= to ? periodRange({ from: closure.from, to }) : [];
}

const toClosure = (row: ClosureRow): Closure => ({
  id: Number(row.id),
  from: row.from_period,
  to: row.to_period,
});

export async function readClosures(collectionId: number): Promise<Closure[]> {
  const rows: ClosureRow[] = await db('collection_closures')
    .where('collection_id', collectionId)
    .orderBy('from_period');
  return rows.map(toClosure);
}

/** Все пропущенные месяцы: отмеченные поштучно и попавшие в перерывы. */
export async function readSkipRows(
  collectionId?: number,
): Promise<Array<{ collection_id: number; period: string }>> {
  const scope = <T extends { where: (column: string, value: number) => T }>(query: T): T =>
    collectionId === undefined ? query : query.where('collection_id', collectionId);
  const [skips, closures]: [Array<{ collection_id: number; period: string }>, ClosureRow[]] =
    await Promise.all([
      scope(db('collection_skips').select('collection_id', 'period')),
      scope(db('collection_closures').select('id', 'collection_id', 'from_period', 'to_period')),
    ]);
  const seen = new Set(skips.map((skip) => `${skip.collection_id}|${skip.period}`));
  const rows = [...skips];
  for (const row of closures) {
    for (const period of closureMonths(toClosure(row))) {
      const key = `${row.collection_id}|${period}`;
      if (seen.has(key)) continue;
      seen.add(key);
      rows.push({ collection_id: row.collection_id, period });
    }
  }
  return rows;
}
