import { featureConfig } from '../core/config';
import { db } from '../db/client';
import { ACHIEVEMENTS, isKnownAchievement } from '../shared/achievements';
import { currentPeriod, formatPeriod } from '../shared/period';
import { otherSpellings } from '../shared/studio-key';
import { computeRank } from '../shared/xp';
import { groupMessageUrl } from '../web/data';

/**
 * Чтение для админки. Только выборки: всё, что меняет данные, идёт через
 * сервисы бота (actions.ts), чтобы след у действия был тот же, что у кнопки.
 */

type Tier = 'regular' | 'plus';

/** Бот пишет 'not_set' вместо пустого юзернейма. */
const cleanUsername = (username: string | null | undefined): string | null =>
  username && username !== 'not_set' ? username : null;

export interface Person {
  id: number;
  name: string;
  username: string | null;
}

export function person(row: {
  id: number | string;
  first_name?: string | null;
  last_name?: string | null;
  username?: string | null;
}): Person {
  const username = cleanUsername(row.username);
  const fullName = [row.first_name, row.last_name].filter(Boolean).join(' ').trim();
  return {
    id: Number(row.id),
    name: fullName || (username ? `@${username}` : `id ${row.id}`),
    username,
  };
}

export function periodShift(period: string, months: number): string {
  const [year, month] = period.split('_').map(Number) as [number, number];
  const date = new Date(Date.UTC(year, month - 1 + months, 1));
  return formatPeriod({ year: date.getUTCFullYear(), month: date.getUTCMonth() + 1 });
}

export const thisPeriod = (): string => formatPeriod(currentPeriod());

/** Кто вынес решение: последняя запись журнала по каждой заявке или переводу. */
async function deciders(input: {
  kind: 'applications' | 'sbp';
  key: string;
  ids: number[];
}): Promise<Map<number, { by: Person | null; at: string }>> {
  const result = new Map<number, { by: Person | null; at: string }>();
  if (input.ids.length === 0) return result;
  const rows = await db('admin_audit')
    .leftJoin('users', 'users.id', 'admin_audit.actor_id')
    .where('admin_audit.kind', input.kind)
    .whereIn(db.raw(`(admin_audit.detail->>'${input.key}')::bigint`) as never, input.ids)
    .orderBy('admin_audit.id', 'asc')
    .select(
      'admin_audit.detail',
      'admin_audit.created_at',
      'admin_audit.actor_id',
      'users.first_name',
      'users.last_name',
      'users.username',
    );
  for (const row of rows) {
    const id = Number((row.detail as Record<string, unknown>)[input.key]);
    result.set(id, {
      by:
        row.actor_id === null
          ? null
          : person({
              id: row.actor_id,
              first_name: row.first_name,
              last_name: row.last_name,
              username: row.username,
            }),
      at: new Date(row.created_at).toISOString(),
    });
  }
  return result;
}

// --- заявки -------------------------------------------------------------

export type ApplicationStatus = 'pending' | 'approved' | 'rejected';

export interface ApplicationItem {
  id: number;
  status: ApplicationStatus;
  person: Person;
  tale: string | null;
  at: string;
  decided: { by: Person | null; at: string } | null;
}

const DECIDED_LIST_LIMIT = 200;

export async function countApplications(): Promise<Record<ApplicationStatus, number>> {
  const rows: Array<{ status: string; count: string }> = await db('applications')
    .groupBy('status')
    .select('status')
    .count('* as count');
  const counts = { pending: 0, approved: 0, rejected: 0 };
  for (const row of rows)
    if (row.status in counts) counts[row.status as ApplicationStatus] = Number(row.count);
  return counts;
}

export async function listApplications(status: ApplicationStatus): Promise<ApplicationItem[]> {
  const rows = await db('applications')
    .leftJoin('users', 'users.id', 'applications.user_id')
    .where('applications.status', status)
    .orderBy('applications.updated_at', status === 'pending' ? 'asc' : 'desc')
    .limit(status === 'pending' ? 500 : DECIDED_LIST_LIMIT)
    .select(
      'applications.*',
      'users.first_name as user_first_name',
      'users.last_name as user_last_name',
      'users.username as user_username',
    );
  const decided = await deciders({
    kind: 'applications',
    key: 'applicationId',
    ids: rows.map((row: { id: string }) => Number(row.id)),
  });
  return rows.map((row: Record<string, unknown>) => ({
    id: Number(row.id),
    status: row.status as ApplicationStatus,
    person: person({
      id: row.user_id as string,
      first_name: (row.user_first_name ?? row.first_name) as string | null,
      last_name: (row.user_last_name ?? row.last_name) as string | null,
      username: (row.user_username ?? row.username) as string | null,
    }),
    tale: (row.tale as string | null) ?? null,
    // Повторная заявка после отказа переиспользует строку — подана она в updated_at.
    at: new Date((row.updated_at ?? row.created_at) as Date).toISOString(),
    decided: status === 'pending' ? null : (decided.get(Number(row.id)) ?? null),
  }));
}

export async function readApplication(id: number): Promise<ApplicationItem | null> {
  const row = await db('applications').where('id', id).first('status');
  if (!row) return null;
  const list = await listApplications(row.status as ApplicationStatus);
  return list.find((item) => item.id === id) ?? null;
}

// --- переводы СБП ---------------------------------------------------------

export type SbpStatus = 'pending' | 'completed' | 'failed' | 'closed';

export interface SbpItem {
  id: number;
  status: SbpStatus;
  person: Person;
  /** Пусто у заявки за коллекцию. */
  period: string | null;
  tier: Tier | null;
  /** Студия коллекции, если перевод за доступ в неё. */
  collection: string | null;
  amount: number;
  kind: string;
  at: string;
  hasProof: boolean;
  decided: { by: Person | null; at: string } | null;
}

/** Есть ли уже у человека вход в коллекцию, за которую он прислал перевод. */
export async function ownsSbpCollection(paymentId: number): Promise<boolean> {
  const owned = await db('payment_tracking')
    .join('collection_access', function () {
      this.on('collection_access.collection_id', 'payment_tracking.collection_id').andOn(
        'collection_access.user_id',
        'payment_tracking.user_id',
      );
    })
    .where('payment_tracking.id', paymentId)
    .first('collection_access.id');
  return Boolean(owned);
}

export async function countSbp(): Promise<Record<SbpStatus, number>> {
  const rows: Array<{ status: string; count: string }> = await db('payment_tracking')
    .where('source', 'sbp')
    .groupBy('status')
    .select('status')
    .count('* as count');
  const counts = { pending: 0, completed: 0, failed: 0, closed: 0 };
  for (const row of rows)
    if (row.status in counts) counts[row.status as SbpStatus] = Number(row.count);
  return counts;
}

export async function listSbp(input: { status?: SbpStatus; id?: number }): Promise<SbpItem[]> {
  let query = db('payment_tracking')
    .leftJoin('users', 'users.id', 'payment_tracking.user_id')
    .leftJoin('collections', 'collections.id', 'payment_tracking.collection_id')
    .where('payment_tracking.source', 'sbp')
    .select(
      'payment_tracking.*',
      'users.first_name',
      'users.last_name',
      'users.username',
      'collections.studio as collection_studio',
    );
  if (input.id !== undefined) query = query.where('payment_tracking.id', input.id);
  if (input.status) {
    query = query
      .where('payment_tracking.status', input.status)
      .orderBy('payment_tracking.created_at', input.status === 'pending' ? 'asc' : 'desc')
      .limit(input.status === 'pending' ? 500 : DECIDED_LIST_LIMIT);
  }
  const rows = await query;
  const decided = await deciders({
    kind: 'sbp',
    key: 'paymentId',
    ids: rows.map((row: { id: number }) => Number(row.id)),
  });
  return rows.map((row: Record<string, unknown>) => ({
    id: Number(row.id),
    status: row.status as SbpStatus,
    person: person({
      id: row.user_id as string,
      first_name: row.first_name as string | null,
      last_name: row.last_name as string | null,
      username: row.username as string | null,
    }),
    period: (row.period as string | null) ?? null,
    tier: (row.subscription_type as Tier | null) ?? null,
    collection: (row.collection_studio as string | null) ?? null,
    amount: Number(row.amount),
    kind: row.type as string,
    at: new Date(row.created_at as Date).toISOString(),
    hasProof: Boolean(row.proof_file_id),
    decided:
      row.status === 'pending'
        ? null
        : (decided.get(Number(row.id)) ??
          (row.completed_at
            ? { by: null, at: new Date(row.completed_at as Date).toISOString() }
            : null)),
  }));
}

export async function readSbpProof(
  id: number,
): Promise<{ fileId: string; isDocument: boolean } | null> {
  const row = await db('payment_tracking')
    .where({ id, source: 'sbp' })
    .first('proof_file_id', 'proof_is_document');
  return row?.proof_file_id
    ? { fileId: row.proof_file_id as string, isDocument: Boolean(row.proof_is_document) }
    : null;
}

export async function ownedTiers(input: { userId: number; period: string }): Promise<Tier[]> {
  const rows = await db('user_groups')
    .where({ user_id: input.userId, period: input.period })
    .select('type');
  return rows.map((row: { type: Tier }) => row.type);
}

// --- участники ----------------------------------------------------------

export const COUNCIL_ROLES = ['admin', 'adminPlus', 'super'];

export interface MemberRow extends Person {
  roles: string[];
  current: Tier | null;
  monthsCount: number;
  tierTitle: string;
  level: number;
  lastPaymentAt: string | null;
}

export async function listMembers(): Promise<MemberRow[]> {
  const period = thisPeriod();
  const [users, roles, groups, levels, payments] = await Promise.all([
    db('users').select('id', 'first_name', 'last_name', 'username', 'created_at'),
    db('user_roles').select('user_id', 'role'),
    db('user_groups').select('user_id', 'period', 'type'),
    db('user_levels').select('user_id', 'total_xp'),
    db('payment_tracking')
      .where('status', 'completed')
      .groupBy('user_id')
      .select('user_id')
      .max('completed_at as last'),
  ]);
  const byUser = <Row extends { user_id: string | number }>(rows: Row[]) => {
    const map = new Map<number, Row[]>();
    for (const row of rows) {
      const key = Number(row.user_id);
      map.set(key, [...(map.get(key) ?? []), row]);
    }
    return map;
  };
  const rolesBy = byUser(roles as Array<{ user_id: string; role: string }>);
  const groupsBy = byUser(groups as Array<{ user_id: string; period: string; type: Tier }>);
  const xpBy = new Map(
    (levels as Array<{ user_id: string; total_xp: number }>).map((row) => [
      Number(row.user_id),
      Number(row.total_xp),
    ]),
  );
  const paidBy = new Map(
    (payments as Array<{ user_id: string; last: Date | null }>).map((row) => [
      Number(row.user_id),
      row.last,
    ]),
  );

  return (users as Array<Record<string, unknown>>)
    .map((row) => {
      const id = Number(row.id);
      const owned = groupsBy.get(id) ?? [];
      const thisMonth = owned.filter((group) => group.period === period).map((group) => group.type);
      const rank = computeRank(xpBy.get(id) ?? 0);
      const last = paidBy.get(id);
      return {
        ...person(row as never),
        roles: (rolesBy.get(id) ?? []).map((entry) => entry.role),
        current: thisMonth.includes('plus')
          ? ('plus' as const)
          : thisMonth.includes('regular')
            ? ('regular' as const)
            : null,
        monthsCount: new Set(owned.map((group) => group.period)).size,
        tierTitle: rank.tier.displayName,
        level: rank.level,
        lastPaymentAt: last ? new Date(last).toISOString() : null,
      };
    })
    .sort(
      (left, right) =>
        (right.lastPaymentAt ?? '').localeCompare(left.lastPaymentAt ?? '') || right.id - left.id,
    );
}

export interface MemberCard extends Person {
  joinedAt: string | null;
  roles: string[];
  months: Array<{ period: string; tier: Tier }>;
  scrolls: { common: number; rare: number };
  trophies: Array<{ key: string; title: string; at: string }>;
  rank: { tierTitle: string; level: number; xp: number };
  payments: Array<{
    id: number;
    at: string;
    kind: string;
    period: string | null;
    tier: string | null;
    amount: number;
    currency: string;
    source: string;
    status: string;
  }>;
  application: { id: number; status: string; tale: string | null } | null;
}

export async function readMember(id: number): Promise<MemberCard | null> {
  const user = await db('users').where('id', id).first();
  if (!user) return null;
  const [roles, groups, level, scrolls, trophies, payments, application] = await Promise.all([
    db('user_roles').where('user_id', id).select('role'),
    db('user_groups').where('user_id', id).orderBy('period', 'desc').select('period', 'type'),
    db('user_levels').where('user_id', id).first('total_xp'),
    db('user_scrolls').where('user_id', id).select('scroll_id', 'amount'),
    db('user_achievements')
      .where('user_id', id)
      .orderBy('unlocked_at', 'desc')
      .select('achievement_type', 'unlocked_at'),
    db('payment_tracking').where('user_id', id).orderBy('created_at', 'desc').limit(50),
    db('applications').where('user_id', id).first('id', 'status', 'tale'),
  ]);
  const xp = Number(level?.total_xp ?? 0);
  const rank = computeRank(xp);
  const scrollOf = (kind: string) =>
    Number(scrolls.find((row: { scroll_id: string }) => row.scroll_id === kind)?.amount ?? 0);
  return {
    ...person(user),
    joinedAt: user.created_at ? new Date(user.created_at).toISOString() : null,
    roles: roles.map((row: { role: string }) => row.role),
    months: groups.map((row: { period: string; type: Tier }) => ({
      period: row.period,
      tier: row.type,
    })),
    scrolls: { common: scrollOf('common'), rare: scrollOf('rare') },
    trophies: trophies.map((row: { achievement_type: string; unlocked_at: Date }) => ({
      key: row.achievement_type,
      title: isKnownAchievement(row.achievement_type)
        ? ACHIEVEMENTS[row.achievement_type].displayName
        : row.achievement_type,
      at: new Date(row.unlocked_at).toISOString(),
    })),
    rank: { tierTitle: rank.tier.displayName, level: rank.level, xp },
    payments: payments.map((row: Record<string, unknown>) => ({
      id: Number(row.id),
      at: new Date((row.completed_at ?? row.created_at) as Date).toISOString(),
      kind: row.type as string,
      period: (row.period as string | null) ?? null,
      tier: (row.subscription_type as string | null) ?? null,
      amount: Number(row.amount),
      currency: row.currency as string,
      source: row.source as string,
      status: row.status as string,
    })),
    application: application
      ? { id: Number(application.id), status: application.status, tale: application.tale ?? null }
      : null,
  };
}

// --- месяцы ---------------------------------------------------------------

export interface MonthInfo {
  period: string;
  regular: { chatId: string | null; joined: number; paid: number };
  plus: { chatId: string | null; joined: number; paid: number };
  releases: Array<{ studio: string; url: string | null }>;
}

/** Месяцы, которые есть в базе, плюс текущий и два вперёд — их агент обязан завести. */
export async function listMonths(): Promise<MonthInfo[]> {
  const now = thisPeriod();
  const [rows, releases] = await Promise.all([
    db('months').select('period', 'type', 'chat_id', 'counter_joined', 'counter_paid'),
    db('releases')
      .orderBy('published_at', 'asc')
      .select('period', 'studio', 'chat_id', 'message_id', 'plus_chat_id', 'plus_message_id'),
  ]);
  const periods = new Set<string>([now, periodShift(now, 1), periodShift(now, 2)]);
  for (const row of rows) periods.add(row.period as string);
  const empty = { chatId: null, joined: 0, paid: 0 };
  return [...periods]
    .sort((left, right) => right.localeCompare(left))
    .map((period) => {
      const tierOf = (tier: Tier) => {
        const row = rows.find(
          (entry: { period: string; type: string }) =>
            entry.period === period && entry.type === tier,
        );
        return row
          ? {
              chatId: (row.chat_id as string | null) ?? null,
              joined: Number(row.counter_joined ?? 0),
              paid: Number(row.counter_paid ?? 0),
            }
          : { ...empty };
      };
      return {
        period,
        regular: tierOf('regular'),
        plus: tierOf('plus'),
        releases: releases
          .filter((release: { period: string }) => release.period === period)
          .map((release: { studio: string } & ReleasePostColumns) => ({
            studio: release.studio,
            url: releasePost(release)?.url ?? null,
          })),
      };
    });
}

// --- релизы ---------------------------------------------------------------

export interface ReleaseItem {
  id: number;
  period: string;
  studio: string;
  /** Другие написания студии — для поиска. */
  also: string[];
  pack: string | null;
  /** Имя файла в каталоге медиа. */
  cover: string | null;
  models: number;
  publishedAt: string;
  /** Младший уровень месяца, которому релиз доступен. */
  tier: Tier;
  /** Пост, в котором меняется обложка: обычный канал, а без него — расширенная группа. */
  postUrl: string | null;
  /** В Логове обложка уже заменена, а в посте канала осталась прежняя. */
  postStale: boolean;
}

export interface ReleaseCard extends ReleaseItem {
  /** Кандидаты в обложку из пайплайна — тот же набор, что в чате превью. */
  frames: Array<{ image: string }>;
  previews: Array<{ name: string; image: string }>;
}

export interface ReleasePostColumns {
  chat_id: string | null;
  message_id: string | null;
  plus_chat_id: string | null;
  plus_message_id: string | null;
}

/** Пост релиза для совета: обычный канал, а если релиз лежит только в расширенной — её пост. */
export function releasePost(
  row: ReleasePostColumns,
): { chatId: string; messageId: string; url: string | null } | null {
  const [chatId, messageId] = row.message_id
    ? [row.chat_id, row.message_id]
    : [row.plus_chat_id, row.plus_message_id];
  if (!chatId || !messageId) return null;
  return { chatId, messageId, url: groupMessageUrl(chatId, messageId) };
}

interface ReleaseDbRow extends ReleasePostColumns {
  id: number;
  period: string;
  studio: string;
  pack: string | null;
  cover: string | null;
  models: number | string;
  published_at: Date;
  tier: Tier;
  cover_post_stale: boolean;
}

const releaseItem = (row: ReleaseDbRow): ReleaseItem => ({
  id: Number(row.id),
  period: row.period,
  studio: row.studio,
  also: otherSpellings(row.studio),
  pack: row.pack,
  cover: row.cover,
  models: Number(row.models),
  publishedAt: new Date(row.published_at).toISOString(),
  tier: row.tier,
  postUrl: releasePost(row)?.url ?? null,
  postStale: Boolean(row.cover_post_stale),
});

export async function listReleases(): Promise<ReleaseItem[]> {
  const rows: ReleaseDbRow[] = await db('releases').orderBy([
    { column: 'period', order: 'desc' },
    { column: 'studio', order: 'asc' },
  ]);
  return rows.map(releaseItem);
}

export async function readRelease(id: number): Promise<ReleaseCard | null> {
  const row: ReleaseDbRow | undefined = await db('releases').where('id', id).first();
  if (!row) return null;
  const [frames, previews]: [Array<{ image: string }>, Array<{ name: string; image: string }>] =
    await Promise.all([
      db('release_frames').where('release_id', id).orderBy('ord').select('image'),
      db('release_previews').where('release_id', id).orderBy('ord').select('name', 'image'),
    ]);
  return { ...releaseItem(row), frames, previews };
}

// --- сводка ---------------------------------------------------------------

export interface DeskSummary {
  period: string;
  paid: number;
  plus: number;
  payments: { count: number; stars: number; rub: number };
  applicationsWeek: number;
  health: Array<{ level: 'ok' | 'warn' | 'danger'; text: string }>;
}

const SBP_STALE_HOURS = 24;

export async function readDesk(): Promise<DeskSummary> {
  const period = thisPeriod();
  const monthStart = new Date(`${period.replace('_', '-')}-01T00:00:00+03:00`);
  const weekAgo = new Date(Date.now() - 7 * 24 * 3600 * 1000);
  const staleBefore = new Date(Date.now() - SBP_STALE_HOURS * 3600 * 1000);
  const [groups, paymentTotals, applications, months, staleSbp] = await Promise.all([
    db('user_groups').where('period', period).select('user_id', 'type'),
    db('payment_tracking')
      .where('status', 'completed')
      .where('completed_at', '>=', monthStart)
      .groupBy('currency')
      .select('currency')
      .count('* as count')
      .sum('amount as total'),
    db('applications').where('created_at', '>=', weekAgo).count('* as count').first(),
    listMonths(),
    db('payment_tracking')
      .where({ source: 'sbp', status: 'pending' })
      .where('created_at', '<', staleBefore)
      .count('* as count')
      .first(),
  ]);
  const paymentRows = paymentTotals as unknown as Array<{
    currency: string;
    count: string;
    total: string | null;
  }>;
  const paidUsers = new Set(groups.map((row: { user_id: string }) => row.user_id));
  const plusUsers = new Set(
    groups
      .filter((row: { type: string }) => row.type === 'plus')
      .map((row: { user_id: string }) => row.user_id),
  );
  const sumOf = (currency: string) =>
    Number(paymentRows.find((row) => row.currency === currency)?.total ?? 0);

  const health: DeskSummary['health'] = [];
  for (const [offset, label] of [
    [0, 'этого месяца'],
    [1, 'следующего месяца'],
    [2, 'через месяц'],
  ] as const) {
    const month = months.find((entry) => entry.period === periodShift(period, offset));
    const missing = (['regular', 'plus'] as const).filter((tier) => !month?.[tier].chatId);
    health.push(
      missing.length === 0
        ? { level: 'ok', text: `Каналы ${label} на месте` }
        : offset > 0
          ? {
              level: 'warn',
              text: `Каналы ${label} ещё не заведены — агент создаст их при следующем прогоне`,
            }
          : { level: 'danger', text: `Канал ${label} не привязан: оплатившим не уйдёт ключ` },
    );
  }
  const stale = Number(staleSbp?.count ?? 0);
  if (stale > 0) health.push({ level: 'warn', text: `Переводов СБП ждут больше суток: ${stale}` });
  health.push(
    featureConfig().adminNotificationsChat
      ? { level: 'ok', text: 'Новые заявки и переводы приходят в чат совета' }
      : {
          level: 'danger',
          text: 'Чат совета для уведомлений не задан: о новых заявках никто не узнает',
        },
  );

  return {
    period,
    paid: paidUsers.size,
    plus: plusUsers.size,
    payments: {
      count: paymentRows.reduce((sum, row) => sum + Number(row.count), 0),
      stars: sumOf('XTR'),
      rub: sumOf('RUB'),
    },
    applicationsWeek: Number(applications?.count ?? 0),
    health,
  };
}
