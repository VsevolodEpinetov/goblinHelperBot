import { db } from '../db/client';
import { hasAllArchiveAccess, isApprovedMember } from '../shared/user-status';
import { computeRank } from '../shared/xp';

import { avatarUrl } from './avatars';
import { currentPeriod } from './data';

/**
 * «Чужими глазами»: владелец логова открывает мини-апку так, как её видит выбранный гоблин.
 *
 * Кому это можно, задаёт LAIR_VIEW_AS_IDS, а не роль: совет чужие покупки смотреть не должен.
 * Режим только для чтения — любые действия за чужой счёт режет api.ts.
 */

export type GoblinKind = 'all' | 'paid' | 'unpaid' | 'outsider';
export type GoblinStatus = 'outsider' | 'unpaid' | 'regular' | 'plus';

export const GOBLIN_KINDS: readonly GoblinKind[] = ['all', 'paid', 'unpaid', 'outsider'];
export const GOBLIN_LIST_LIMIT = 50;

export interface GoblinRow {
  id: number;
  username: string | null;
  firstName: string | null;
  lastName: string | null;
  xp: number;
  roles: string[];
  /** Какие архивы текущего месяца оплачены. */
  paidTiers: string[];
  avatar: string | null;
}

export interface GoblinCard {
  id: number;
  name: string;
  username: string | null;
  status: GoblinStatus;
  rankTitle: string;
  level: number;
  avatar: string | null;
}

export interface ViewTarget {
  id: number;
  username?: string;
  firstName?: string;
}

export function parseViewerIds(raw: string | undefined): Set<number> {
  const ids = (raw ?? '')
    .split(',')
    .map((part) => Number(part.trim()))
    .filter((id) => Number.isSafeInteger(id) && id > 0);
  return new Set(ids);
}

export function goblinStatus(row: Pick<GoblinRow, 'roles' | 'paidTiers'>): GoblinStatus {
  if (!isApprovedMember(row.roles)) return 'outsider';
  if (hasAllArchiveAccess(row.roles) || row.paidTiers.includes('plus')) return 'plus';
  if (row.paidTiers.length > 0) return 'regular';
  return 'unpaid';
}

export function goblinName(row: Pick<GoblinRow, 'id' | 'username' | 'firstName' | 'lastName'>) {
  const full = [row.firstName, row.lastName].filter(Boolean).join(' ').trim();
  if (full) return full;
  return row.username ? `@${row.username}` : String(row.id);
}

function matchesKind(status: GoblinStatus, kind: GoblinKind): boolean {
  if (kind === 'all') return true;
  if (kind === 'paid') return status === 'regular' || status === 'plus';
  return status === kind;
}

/** Отбор и порядок списка: самые прокачанные сверху, дальше по id — порядок не скачет между запросами. */
export function pickGoblins(input: {
  rows: readonly GoblinRow[];
  query: string;
  kind: GoblinKind;
  limit?: number;
}): { items: GoblinCard[]; total: number } {
  const needle = input.query.trim().replace(/^@/, '').toLowerCase();
  const matched = input.rows
    .map((row) => ({ row, status: goblinStatus(row) }))
    .filter(({ row, status }) => {
      if (!matchesKind(status, input.kind)) return false;
      if (!needle) return true;
      const haystack = [row.firstName, row.lastName, row.username, row.id]
        .filter((part) => part != null)
        .join(' ')
        .toLowerCase();
      return haystack.includes(needle);
    })
    .sort((left, right) => right.row.xp - left.row.xp || left.row.id - right.row.id);

  const items = matched.slice(0, input.limit ?? GOBLIN_LIST_LIMIT).map(({ row, status }) => {
    const rank = computeRank(row.xp);
    return {
      id: row.id,
      name: goblinName(row),
      username: row.username,
      status,
      rankTitle: rank.tier.displayName,
      level: rank.level,
      avatar: row.avatar,
    };
  });
  return { items, total: matched.length };
}

/** Весь список одним заходом: гоблинов тысячи, а смотрит его один человек. */
async function readGoblinRows(): Promise<GoblinRow[]> {
  const [users, levels, roles, paid, avatars] = await Promise.all([
    db('users').select('id', 'username', 'first_name', 'last_name'),
    db('user_levels').select('user_id', 'total_xp'),
    db('user_roles').select('user_id', 'role'),
    db('user_groups').where('period', currentPeriod()).select('user_id', 'type'),
    db('user_avatars').whereNotNull('image').select('user_id', 'image'),
  ]);

  const xpByUser = new Map<number, number>();
  for (const row of levels as Array<{ user_id: string | number; total_xp: string | number }>) {
    xpByUser.set(Number(row.user_id), Number(row.total_xp));
  }
  const rolesByUser = groupByUser(
    roles as Array<{ user_id: string | number; role: string }>,
    'role',
  );
  const paidByUser = groupByUser(paid as Array<{ user_id: string | number; type: string }>, 'type');
  const avatarByUser = new Map<number, string | null>();
  for (const row of avatars as Array<{ user_id: string | number; image: string }>) {
    avatarByUser.set(Number(row.user_id), avatarUrl(row.image));
  }

  return (
    users as Array<{
      id: string | number;
      username: string | null;
      first_name: string | null;
      last_name: string | null;
    }>
  ).map((user) => {
    const id = Number(user.id);
    return {
      id,
      username: user.username,
      firstName: user.first_name,
      lastName: user.last_name,
      xp: xpByUser.get(id) ?? 0,
      roles: rolesByUser.get(id) ?? [],
      paidTiers: paidByUser.get(id) ?? [],
      avatar: avatarByUser.get(id) ?? null,
    };
  });
}

function groupByUser<Field extends string>(
  rows: Array<{ user_id: string | number } & Record<Field, string>>,
  field: Field,
): Map<number, string[]> {
  const grouped = new Map<number, string[]>();
  for (const row of rows) {
    const userId = Number(row.user_id);
    const list = grouped.get(userId) ?? [];
    list.push(row[field]);
    grouped.set(userId, list);
  }
  return grouped;
}

export async function listGoblins(input: { query: string; kind: GoblinKind }) {
  return pickGoblins({ rows: await readGoblinRows(), query: input.query, kind: input.kind });
}

export async function readViewTarget(userId: number): Promise<ViewTarget | null> {
  const row:
    | { id: string | number; username: string | null; first_name: string | null }
    | undefined = await db('users').where('id', userId).first('id', 'username', 'first_name');
  if (!row) return null;
  return {
    id: Number(row.id),
    username: row.username ?? undefined,
    firstName: row.first_name ?? undefined,
  };
}
