import type { DbConn } from '../../db/client';

import { insertAchievement } from './repo';

/**
 * Трофеи, которые бот выдаёт сам, без старейшины.
 *
 * Пороги посчитаны по проду 2026-12-08 (210 гоблинов) так, чтобы при запуске
 * трофей достался единицам, а не половине логова (Q35): рейдовик — 1, завсегдатай — 9,
 * голос логова — 2, охотник — 6, коллекционер — 6, ветеран — 4.
 * Ни один трофей не даёт денег или скидок — только печать к имени.
 */

type Measure = (conn: DbConn, userId: number) => Promise<number>;

const count = async (query: PromiseLike<Array<{ n: string | number }>>): Promise<number> =>
  Number((await query)[0]?.n ?? 0);

/** Номер месяца подряд: 2026_12 → 2026 * 12 + 12. */
const monthIndex = (period: string): number =>
  Number(period.slice(0, 4)) * 12 + Number(period.slice(5, 7));

/** Самая длинная серия месяцев подряд. */
export function longestStreak(periods: readonly string[]): number {
  const months = [...new Set(periods.filter((p) => /^\d{4}_\d{2}$/.test(p)).map(monthIndex))].sort(
    (left, right) => left - right,
  );
  let best = 0;
  let run = 0;
  months.forEach((month, index) => {
    run = index > 0 && month === months[index - 1]! + 1 ? run + 1 : 1;
    best = Math.max(best, run);
  });
  return best;
}

async function ownedPeriods(conn: DbConn, userId: number): Promise<string[]> {
  const rows: Array<{ period: string }> = await conn('user_groups')
    .where('user_id', userId)
    .distinct('period');
  return rows.map((row) => row.period);
}

export interface AutoTrophy {
  threshold: number;
  measure: Measure;
}

export const AUTO_TROPHIES = {
  raid_leader: {
    threshold: 5,
    measure: (conn, userId) =>
      count(conn('raids').where({ created_by: userId, status: 'completed' }).count('* as n')),
  },
  raid_regular: {
    threshold: 10,
    measure: (conn, userId) =>
      count(conn('raid_participants').where('user_id', userId).count('* as n')),
  },
  chat_voice: {
    threshold: 1000,
    measure: (conn, userId) =>
      count(
        conn('xp_transactions')
          .where({ user_id: userId, source: 'message_activity' })
          .count('* as n'),
      ),
  },
  ks_hunter: {
    threshold: 10,
    measure: (conn, userId) =>
      count(conn('user_kickstarters').where('user_id', userId).count('* as n')),
  },
  collector: {
    threshold: 36,
    measure: async (conn, userId) => (await ownedPeriods(conn, userId)).length,
  },
  veteran: {
    threshold: 36,
    measure: async (conn, userId) => longestStreak(await ownedPeriods(conn, userId)),
  },
} as const satisfies Record<string, AutoTrophy>;

export type AutoTrophyKey = keyof typeof AUTO_TROPHIES;

/** Какие трофеи стоит перепроверить после начисления опыта из этого источника. */
const BY_SOURCE: Record<string, AutoTrophyKey[]> = {
  message_activity: ['chat_voice'],
  raid_join: ['raid_regular'],
  raid_complete: ['raid_leader'],
  payment_sub: ['collector', 'veteran'],
  payment_old: ['collector', 'veteran'],
  payment_sub_sbp: ['collector', 'veteran'],
  payment_upgrade: ['collector', 'veteran'],
  payment_ks: ['ks_hunter'],
  kickstarter_purchase: ['ks_hunter'],
};

export function trophiesForSource(source: string): AutoTrophyKey[] {
  return BY_SOURCE[source] ?? [];
}

/**
 * Проверить пороги и выдать недостающие трофеи. Повторный вызов ничего не
 * дублирует: уникальность (гоблин, трофей) держит база.
 */
export async function awardDueTrophies(
  conn: DbConn,
  input: { userId: number; keys?: readonly AutoTrophyKey[] },
): Promise<AutoTrophyKey[]> {
  const keys = input.keys ?? (Object.keys(AUTO_TROPHIES) as AutoTrophyKey[]);
  if (keys.length === 0) return [];
  const held = new Set(
    (
      await conn('user_achievements')
        .where('user_id', input.userId)
        .whereIn('achievement_type', keys as AutoTrophyKey[])
        .select('achievement_type')
    ).map((row: { achievement_type: string }) => row.achievement_type),
  );
  const granted: AutoTrophyKey[] = [];
  for (const key of keys) {
    if (held.has(key)) continue;
    const rule: AutoTrophy = AUTO_TROPHIES[key];
    if ((await rule.measure(conn, input.userId)) < rule.threshold) continue;
    if (await insertAchievement(conn, input.userId, key, { auto: true })) granted.push(key);
  }
  return granted;
}
