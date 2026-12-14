import { featureConfig } from '../core/config';
import { db } from '../db/client';
import { hasAllArchiveAccess } from '../shared/user-status';

/**
 * Составы чатов логова. Совет видит, кто состоит в главном зале, каналах месяцев и коллекциях,
 * кого из них бот не знает и кто сидит в месяце без оплаты. Списки приносит агент пайплайна
 * (см. roster-cli.ts): админка их только показывает.
 */

export type RosterKind = 'main' | 'month' | 'collection' | 'other';

export interface RosterItem {
  chatId: string;
  title: string;
  kind: RosterKind;
  /** Месяц и уровень у канала месяца. */
  period: string | null;
  tier: 'regular' | 'plus' | null;
  lairRole: string;
  /** Ложно там, где Гоблин Шеф не админ: список участников ему не отдают. */
  readable: boolean;
  members: number | null;
  /** Сколько из них бот не знает. */
  strangers: number;
  /** Сколько сидит в канале месяца без оплаты этого месяца. */
  unpaid: number;
  scannedAt: string | null;
}

export interface RosterPerson {
  userId: number;
  name: string;
  username: string | null;
  role: string;
  known: boolean;
  /** Только для канала месяца: есть ли оплата этого месяца. */
  paid: boolean | null;
  /** Выгнан отовсюду, а из этого чата его ещё не убрали. */
  expelled: boolean;
  firstSeenAt: string;
}

export interface RosterCard extends RosterItem {
  people: RosterPerson[];
  bots: number;
  /** Сколько человек вышло из чата с тех пор, как мы его читаем. */
  gone: number;
}

export interface PersonChat {
  chatId: string;
  /** У чата коллекции — её номер: по нему открывается карточка коллекции. */
  collectionId: number | null;
  title: string;
  kind: RosterKind;
  period: string | null;
  tier: 'regular' | 'plus' | null;
  role: string;
}

interface RosterRow {
  chat_id: string;
  title: string;
  lair_role: string;
  readable: boolean;
  members: number | null;
  scanned_at: Date | null;
}

interface MemberRow {
  chat_id: string;
  user_id: string;
  username: string | null;
  first_name: string | null;
  last_name: string | null;
  role: string;
  first_seen_at: Date;
}

interface Bindings {
  kindOf(chatId: string): Pick<RosterItem, 'kind' | 'period' | 'tier'>;
  collectionOf(chatId: string): number | null;
}

async function readBindings(): Promise<Bindings> {
  const [months, collections]: [
    Array<{ chat_id: string; period: string; type: 'regular' | 'plus' }>,
    Array<{ chat_id: string; id: number }>,
  ] = await Promise.all([
    db('months').whereNotNull('chat_id').select('chat_id', 'period', 'type'),
    db('collections').whereNotNull('chat_id').select('chat_id', 'id'),
  ]);
  const monthOf = new Map(months.map((month) => [month.chat_id, month]));
  const collectionIds = new Map(
    collections.map((collection) => [collection.chat_id, collection.id]),
  );
  const mainGroupId = featureConfig().mainGroupId;
  return {
    collectionOf: (chatId) => collectionIds.get(chatId) ?? null,
    kindOf(chatId) {
      const month = monthOf.get(chatId);
      if (month) return { kind: 'month', period: month.period, tier: month.type };
      if (chatId === mainGroupId) return { kind: 'main', period: null, tier: null };
      if (collectionIds.has(chatId)) return { kind: 'collection', period: null, tier: null };
      return { kind: 'other', period: null, tier: null };
    },
  };
}

interface Ledger {
  known: Set<number>;
  expelled: Set<number>;
  /** Те, кому открыты все архивы без оплаты: совет и друзья. */
  comped: Set<number>;
  paidKeys: Set<string>;
}

async function readLedger(): Promise<Ledger> {
  const [users, roles, groups, expelled]: [
    Array<{ id: string }>,
    Array<{ user_id: string; role: string }>,
    Array<{ user_id: string; period: string; type: string }>,
    Array<{ user_id: string }>,
  ] = await Promise.all([
    db('users').select('id'),
    db('user_roles').select('user_id', 'role'),
    db('user_groups').select('user_id', 'period', 'type'),
    db('expulsions').whereNull('lifted_at').select('user_id'),
  ]);
  const rolesOf = new Map<number, string[]>();
  for (const row of roles) {
    const userId = Number(row.user_id);
    rolesOf.set(userId, [...(rolesOf.get(userId) ?? []), row.role]);
  }
  return {
    known: new Set(users.map((user) => Number(user.id))),
    expelled: new Set(expelled.map((row) => Number(row.user_id))),
    comped: new Set(
      [...rolesOf].filter(([, held]) => hasAllArchiveAccess(held)).map(([userId]) => userId),
    ),
    paidKeys: new Set(groups.map((row) => `${row.user_id}|${row.period}|${row.type}`)),
  };
}

function paidFor(input: {
  ledger: Ledger;
  userId: number;
  bound: Pick<RosterItem, 'kind' | 'period' | 'tier'>;
}): boolean | null {
  const { ledger, userId, bound } = input;
  if (bound.kind !== 'month') return null;
  return (
    ledger.comped.has(userId) || ledger.paidKeys.has(`${userId}|${bound.period}|${bound.tier}`)
  );
}

function toItem(input: {
  row: RosterRow;
  bound: Pick<RosterItem, 'kind' | 'period' | 'tier'>;
  people: RosterPerson[];
}): RosterItem {
  const { row, bound, people } = input;
  return {
    chatId: row.chat_id,
    title: row.title,
    ...bound,
    lairRole: row.lair_role,
    readable: row.readable,
    members: row.members,
    strangers: people.filter((human) => !human.known).length,
    unpaid: people.filter((human) => human.paid === false).length,
    scannedAt: row.scanned_at ? new Date(row.scanned_at).toISOString() : null,
  };
}

const nameOf = (row: MemberRow): string =>
  [row.first_name, row.last_name].filter(Boolean).join(' ').trim() ||
  (row.username ? `@${row.username}` : `id ${row.user_id}`);

function toPerson(input: {
  row: MemberRow;
  ledger: Ledger;
  bound: Pick<RosterItem, 'kind' | 'period' | 'tier'>;
}): RosterPerson {
  const { row, ledger, bound } = input;
  const userId = Number(row.user_id);
  return {
    userId,
    name: nameOf(row),
    username: row.username,
    role: row.role,
    known: ledger.known.has(userId),
    paid: paidFor({ ledger, userId, bound }),
    expelled: ledger.expelled.has(userId),
    firstSeenAt: new Date(row.first_seen_at).toISOString(),
  };
}

const present = () => db('chat_members').whereNull('gone_at').where('is_bot', false);

export async function listRosters(): Promise<RosterItem[]> {
  const [rows, members, bindings, ledger]: [RosterRow[], MemberRow[], Bindings, Ledger] =
    await Promise.all([
      db('chat_rosters').select(),
      present().select(
        'chat_id',
        'user_id',
        'username',
        'first_name',
        'last_name',
        'role',
        'first_seen_at',
      ),
      readBindings(),
      readLedger(),
    ]);
  const byChat = new Map<string, MemberRow[]>();
  for (const member of members) {
    byChat.set(member.chat_id, [...(byChat.get(member.chat_id) ?? []), member]);
  }
  return rows.map((row) => {
    const bound = bindings.kindOf(row.chat_id);
    const people = (byChat.get(row.chat_id) ?? []).map((member) =>
      toPerson({ row: member, ledger, bound }),
    );
    return toItem({ row, bound, people });
  });
}

export async function readRoster(chatId: string): Promise<RosterCard | null> {
  const row: RosterRow | undefined = await db('chat_rosters').where('chat_id', chatId).first();
  if (!row) return null;
  const [members, bindings, ledger, bots, gone]: [
    MemberRow[],
    Bindings,
    Ledger,
    Array<Record<string, string | number>>,
    Array<Record<string, string | number>>,
  ] = await Promise.all([
    present().where('chat_id', chatId).orderBy('first_name'),
    readBindings(),
    readLedger(),
    db('chat_members')
      .where({ chat_id: chatId, is_bot: true })
      .whereNull('gone_at')
      .count('* as count'),
    db('chat_members').where('chat_id', chatId).whereNotNull('gone_at').count('* as count'),
  ]);
  const bound = bindings.kindOf(chatId);
  const people = members.map((member) => toPerson({ row: member, ledger, bound }));
  return {
    ...toItem({ row, bound, people }),
    people,
    bots: Number(bots[0]?.count ?? 0),
    gone: Number(gone[0]?.count ?? 0),
  };
}

/** В каких чатах логова человек состоит сейчас. */
export async function chatsOfPerson(userId: number): Promise<PersonChat[]> {
  const [rows, bindings]: [Array<{ chat_id: string; title: string; role: string }>, Bindings] =
    await Promise.all([
      db('chat_members as member')
        .join('chat_rosters as roster', 'roster.chat_id', 'member.chat_id')
        .where('member.user_id', userId)
        .whereNull('member.gone_at')
        .select('member.chat_id', 'roster.title', 'member.role'),
      readBindings(),
    ]);
  return rows.map((row) => ({
    chatId: row.chat_id,
    collectionId: bindings.collectionOf(row.chat_id),
    title: row.title,
    ...bindings.kindOf(row.chat_id),
    role: row.role,
  }));
}
