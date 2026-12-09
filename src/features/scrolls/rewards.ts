import type { DbConn } from '../../db/client';
import { TIERS } from '../../shared/loyalty-config';

import { adjustScrollAmount, insertScrollLog } from './repo';

/**
 * Виды свитков и правила их выдачи.
 *
 * Степень свитка — потолок кикстартера (решение Q36). Числа посчитаны по проду
 * 2026-12: медиана цены кикстартера 300★, у 75% — не выше 333★, поэтому простой
 * свиток с потолком 400★ берёт большую часть, а дорогие остаются редкому.
 *
 *   - простой — за каждый период, взятый в «расширенном»: повод брать плюс;
 *   - редкий — за каждую новую ступень ранга.
 */
export const SCROLLS = {
  common: { title: 'Простой свиток', capStars: 400 },
  rare: { title: 'Редкий свиток', capStars: null },
} as const satisfies Record<string, { title: string; capStars: number | null }>;

export type ScrollKind = keyof typeof SCROLLS;

/** Сначала дешёвый: редкий тратим, только когда простой не дотягивает. */
const SPEND_ORDER: readonly ScrollKind[] = ['common', 'rare'];

export function scrollCovers(input: { kind: ScrollKind; cost: number }): boolean {
  const cap = SCROLLS[input.kind].capStars;
  return cap === null || input.cost <= cap;
}

export type ScrollChoice =
  | { ok: true; kind: ScrollKind }
  | { ok: false; reason: 'no_scrolls' | 'too_weak' };

/** Какой свиток уйдёт на кикстартер этой цены при таком балансе. */
export function chooseScroll(input: {
  cost: number;
  balances: Partial<Record<string, number>>;
}): ScrollChoice {
  const held = SPEND_ORDER.filter((kind) => (input.balances[kind] ?? 0) > 0);
  if (held.length === 0) return { ok: false, reason: 'no_scrolls' };
  const kind = held.find((candidate) => scrollCovers({ kind: candidate, cost: input.cost }));
  return kind ? { ok: true, kind } : { ok: false, reason: 'too_weak' };
}

/**
 * Выдать свиток один раз на повод. Повод — строка вида `plus:2026_12`
 * или `tier:gold`; второй вызов с тем же поводом ничего не делает.
 * Блокировка на пару «гоблин + повод» не даёт двум параллельным
 * транзакциям выдать свиток дважды.
 */
export async function grantScrollOnceInTrx(
  trx: DbConn,
  input: { userId: number; kind: ScrollKind; reason: string },
): Promise<boolean> {
  await trx.raw('SELECT pg_advisory_xact_lock(hashtext(?))', [
    `scroll:${input.userId}:${input.reason}`,
  ]);
  const given = await trx('scroll_logs')
    .where({ user_id: input.userId, action: 'add', reason: input.reason })
    .first('id');
  if (given) return false;
  await adjustScrollAmount(trx, input.userId, input.kind, 1);
  await insertScrollLog(trx, input.userId, input.kind, 'add', 1, input.reason);
  return true;
}

/** Простой свиток за период в «расширенном» — и при покупке, и при апгрейде. */
export async function grantPlusScrollInTrx(
  trx: DbConn,
  input: { userId: number; period: string },
): Promise<ScrollKind[]> {
  const granted = await grantScrollOnceInTrx(trx, {
    userId: input.userId,
    kind: 'common',
    reason: `plus:${input.period}`,
  });
  return granted ? ['common'] : [];
}

/** Ступени, пройденные между двумя рангами: перескок через ступень даёт свиток за каждую. */
export function tiersReached(input: { fromTier: string; toTier: string }): string[] {
  const names = TIERS.map((tier) => tier.name);
  const from = names.indexOf(input.fromTier);
  const to = names.indexOf(input.toTier);
  if (from < 0 || to <= from) return [];
  return names.slice(from + 1, to + 1);
}

/** Редкий свиток за каждую новую ступень. */
export async function grantTierScrollsInTrx(
  trx: DbConn,
  input: { userId: number; fromTier: string; toTier: string },
): Promise<ScrollKind[]> {
  const granted: ScrollKind[] = [];
  for (const tier of tiersReached(input)) {
    const fresh = await grantScrollOnceInTrx(trx, {
      userId: input.userId,
      kind: 'rare',
      reason: `tier:${tier}`,
    });
    if (fresh) granted.push('rare');
  }
  return granted;
}
