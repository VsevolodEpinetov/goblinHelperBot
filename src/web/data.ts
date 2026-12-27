import { db } from '../db/client';
import { formatPeriod, periodFromDate } from '../shared/period';
import { otherSpellings } from '../shared/studio-key';
import { hasAllArchiveAccess, isApprovedMember } from '../shared/user-status';
import { computeRank } from '../shared/xp';

import { readAvatars } from './avatars';
import { resolveLook, type Look, type StoredLook } from './look';

/**
 * Чтение для мини-апки: запросы под экраны, одним заходом в базу.
 * Действия с деньгами, опытом и свитками веб не пишет сам, а зовёт сервисы бота (api.ts).
 * Сам он пишет только свои настройки: подписку на сводку и облик.
 */

export type Tier = 'regular' | 'plus';

export interface GoblinState {
  roles: string[];
  approved: boolean;
  /** Оплатил ли текущий месяц. Совет и друзья логова считаются оплатившими всегда. */
  paidCurrent: boolean;
  /** Платил ли хоть раз: новичку плашка говорит «начни», а не «пора». */
  everPaid: boolean;
  xp: number;
  tierName: string;
  tierTitle: string;
  level: number;
  xpToNext: number;
  nextTierAt: number | null;
  achievements: string[];
}

export interface ShelfMonth {
  period: string;
  title: string;
  /** Какие виды архива вообще заведены у месяца (есть привязанный канал). */
  offered: Tier[];
  owned: Tier[];
  isCurrent: boolean;
  /** Закрыт для чужака: принятым открыта вся полка, даже если текущий месяц не оплачен. */
  locked: boolean;
}

export function currentPeriod(now = new Date()): string {
  return formatPeriod(periodFromDate(now));
}

const MONTH_NAMES = [
  'январь',
  'февраль',
  'март',
  'апрель',
  'май',
  'июнь',
  'июль',
  'август',
  'сентябрь',
  'октябрь',
  'ноябрь',
  'декабрь',
];

export function periodTitle(period: string): string {
  const [year, month] = period.split('_');
  const index = Number(month) - 1;
  const name = MONTH_NAMES[index] ?? period;
  return `${name[0]?.toUpperCase()}${name.slice(1)} ${year}`;
}

/** Сколько дней осталось до конца месяца по Москве, считая сегодняшний. */
export function daysLeftInMonth(now = new Date()): number {
  const moscow = new Date(now.getTime() + 3 * 60 * 60 * 1000);
  const lastDay = new Date(
    Date.UTC(moscow.getUTCFullYear(), moscow.getUTCMonth() + 1, 0),
  ).getUTCDate();
  return lastDay - moscow.getUTCDate() + 1;
}

/** Заводит запись о госте при первом входе, чтобы остальное чтение было простым. */
export async function ensureUser(input: {
  id: number;
  username?: string;
  firstName?: string;
  lastName?: string;
}): Promise<void> {
  await db('users')
    .insert({
      id: input.id,
      username: input.username ?? null,
      first_name: input.firstName ?? null,
      last_name: input.lastName ?? null,
    })
    .onConflict('id')
    .merge({
      username: input.username ?? null,
      first_name: input.firstName ?? null,
      last_name: input.lastName ?? null,
    });
}

export async function readGoblin(userId: number): Promise<GoblinState> {
  const [roleRows, levelRow, achievementRows, paidRows] = await Promise.all([
    db('user_roles').where('user_id', userId).select('role'),
    db('user_levels').where('user_id', userId).first('total_xp'),
    db('user_achievements').where('user_id', userId).select('achievement_type'),
    db('user_groups').where('user_id', userId).distinct('period'),
  ]);

  const roles = roleRows.map((row: { role: string }) => row.role);
  const xp = Number(levelRow?.total_xp ?? 0);
  // Ранг считает тот же модуль, что и бот: два расчёта разъехались бы за месяц.
  const rank = computeRank(xp);

  return {
    roles,
    approved: isApprovedMember(roles),
    paidCurrent:
      hasAllArchiveAccess(roles) ||
      paidRows.some((row: { period: string }) => row.period === currentPeriod()),
    everPaid: paidRows.length > 0,
    xp,
    tierName: rank.tier.name,
    tierTitle: rank.tier.displayName,
    level: rank.level,
    xpToNext: rank.xpToNextLevel,
    nextTierAt: rank.nextTierXp,
    achievements: achievementRows.map((row: { achievement_type: string }) => row.achievement_type),
  };
}

/** Витрина: месяцы, у которых заведён хотя бы один канал, свежие сверху. */
export async function readShelf(input: {
  userId: number;
  roles: readonly string[];
}): Promise<ShelfMonth[]> {
  const [monthRows, ownedRows] = await Promise.all([
    db('months').whereNotNull('chat_id').select('period', 'type'),
    db('user_groups').where('user_id', input.userId).select('period', 'type'),
  ]);
  return buildShelf({ monthRows, ownedRows, roles: input.roles, now: currentPeriod() });
}

interface MonthTier {
  period: string;
  type: Tier;
}

export function buildShelf(input: {
  monthRows: readonly MonthTier[];
  ownedRows: readonly MonthTier[];
  roles: readonly string[];
  now: string;
}): ShelfMonth[] {
  const { monthRows, roles, now } = input;
  // Совету и друзьям бот открывает все архивы по роли, записей об оплате у них нет.
  const ownedRows = hasAllArchiveAccess(roles) ? monthRows : input.ownedRows;
  const approved = isApprovedMember(roles);
  const byPeriod = new Map<string, ShelfMonth>();

  for (const row of monthRows) {
    const entry = byPeriod.get(row.period) ?? {
      period: row.period,
      title: periodTitle(row.period),
      offered: [],
      owned: [],
      isCurrent: row.period === now,
      locked: false,
    };
    if (!entry.offered.includes(row.type)) entry.offered.push(row.type);
    byPeriod.set(row.period, entry);
  }

  for (const row of ownedRows) {
    const entry = byPeriod.get(row.period);
    if (entry && !entry.owned.includes(row.type)) entry.owned.push(row.type);
  }

  const months = [...byPeriod.values()].sort((a, b) => b.period.localeCompare(a.period));
  for (const month of months) {
    month.locked = !month.isCurrent && !approved && month.owned.length === 0;
  }
  return months;
}

export async function readLastXp(
  userId: number,
): Promise<Array<{ source: string; amount: number; at: string }>> {
  const hasTable = await db.schema.hasTable('xp_log');
  if (!hasTable) return [];
  const rows = await db('xp_log')
    .where('user_id', userId)
    .orderBy('created_at', 'desc')
    .limit(4)
    .select('source', 'amount', 'created_at');
  return rows.map((row: { source: string; amount: number; created_at: Date }) => ({
    source: row.source,
    amount: Number(row.amount),
    at: new Date(row.created_at).toISOString(),
  }));
}

export interface ScrollItem {
  scrollId: string;
  amount: number;
}

/** Инвентарь гоблина. Пока один вид предмета — свиток выкупа. */
export async function readBag(userId: number): Promise<ScrollItem[]> {
  const rows = await db('user_scrolls')
    .where('user_id', userId)
    .where('amount', '>', 0)
    .select('scroll_id', 'amount');
  return rows.map((row: { scroll_id: string; amount: number }) => ({
    scrollId: row.scroll_id,
    amount: Number(row.amount),
  }));
}

export interface KickstarterCard {
  id: number;
  name: string;
  creator: string | null;
  cost: number;
  owned: boolean;
  cover: string | null;
  /** Страница кампании; только http(s), остальное наружу не отдаём. */
  link: string | null;
  /** Когда кампания запущена у автора; у части кикстартеров неизвестно. */
  launchedAt: string | null;
  backers: number | null;
  blurb: string | null;
}

interface KickstarterRow {
  id: number | string;
  name: string;
  creator: string | null;
  cost: number | string;
  cover: string | null;
  link: string | null;
  launched_at: Date | null;
  backers: number | null;
  blurb: string | null;
}

const KICKSTARTER_COLUMNS = [
  'id',
  'name',
  'creator',
  'cost',
  'cover',
  'link',
  'launched_at',
  'backers',
  'blurb',
] as const;

function kickstarterCard(input: { row: KickstarterRow; owned: boolean }): KickstarterCard {
  const { row } = input;
  const link = row.link?.trim() ?? '';
  return {
    id: Number(row.id),
    name: row.name,
    creator: row.creator?.trim() || null,
    cost: Number(row.cost),
    owned: input.owned,
    cover: row.cover ? `/media/${row.cover}` : null,
    link: /^https?:\/\//i.test(link) ? link : null,
    launchedAt: row.launched_at ? new Date(row.launched_at).toISOString() : null,
    backers: row.backers === null ? null : Number(row.backers),
    blurb: row.blurb?.trim() || null,
  };
}

/** Список кикстартеров с флагом «уже выкуплен» и числом файлов в каждом. */
export async function readKickstarters(
  userId: number,
): Promise<Array<KickstarterCard & { files: number; ownedAt: string | null }>> {
  const [rows, owned, fileRows] = await Promise.all([
    db('kickstarters')
      .orderBy('created_at', 'desc')
      .select(...KICKSTARTER_COLUMNS),
    db('user_kickstarters').where('user_id', userId).select('kickstarter_id', 'acquiredAt'),
    db('kickstarter_files').groupBy('kickstarter_id').select('kickstarter_id').count('* as files'),
  ]);
  const ownedAt = new Map<number, string | null>();
  for (const row of owned as Array<{ kickstarter_id: number | string; acquiredAt: Date | null }>) {
    ownedAt.set(
      Number(row.kickstarter_id),
      row.acquiredAt ? new Date(row.acquiredAt).toISOString() : null,
    );
  }
  const filesById = new Map<number, number>();
  for (const row of fileRows as Array<{
    kickstarter_id: number | string;
    files: number | string;
  }>) {
    filesById.set(Number(row.kickstarter_id), Number(row.files));
  }
  return (rows as KickstarterRow[]).map((row) => ({
    ...kickstarterCard({ row, owned: ownedAt.has(Number(row.id)) }),
    files: filesById.get(Number(row.id)) ?? 0,
    ownedAt: ownedAt.get(Number(row.id)) ?? null,
  }));
}

export async function readKickstarter(
  userId: number,
  kickstarterId: number,
): Promise<KickstarterCard | null> {
  const row: KickstarterRow | undefined = await db('kickstarters')
    .where('id', kickstarterId)
    .first(...KICKSTARTER_COLUMNS);
  if (!row) return null;
  const owned = await db('user_kickstarters')
    .where({ user_id: userId, kickstarter_id: kickstarterId })
    .first();
  return kickstarterCard({ row, owned: !!owned });
}

export interface RaidCard {
  id: number;
  title: string;
  description: string | null;
  link: string | null;
  price: number;
  currency: string;
  status: 'open' | 'closed' | 'cancelled' | 'completed';
  endDate: string | null;
  organizer: string;
  isOrganizer: boolean;
  joined: boolean;
  crew: string[];
  /** Ссылка на карточку рейда в группе, если она там лежит. */
  chatUrl: string | null;
}

interface RaidDbRow {
  id: number | string;
  title: string;
  description: string | null;
  link: string | null;
  price: number | string;
  currency: string;
  status: RaidCard['status'];
  end_date: Date | null;
  created_by: number | string;
  created_by_username: string | null;
  created_by_first_name: string | null;
  chat_id: string | null;
  message_id: string | null;
}

interface CrewDbRow {
  raid_id: number | string;
  user_id: number | string;
  username: string | null;
  first_name: string | null;
}

/** Открытые рейды и рейды, где гоблин был, — разом, чтобы не ходить в базу по одному. */
export async function readRaids(userId: number): Promise<RaidCard[]> {
  const rows: RaidDbRow[] = await db('raids')
    .where('status', 'open')
    .orWhereIn('id', db('raid_participants').where('user_id', userId).select('raid_id'))
    .orWhere('created_by', userId)
    .orderBy('created_at', 'desc')
    .limit(30);
  if (rows.length === 0) return [];
  const crew: CrewDbRow[] = await db('raid_participants')
    .whereIn(
      'raid_id',
      rows.map((row) => row.id),
    )
    .orderBy('joined_at', 'asc');
  return rows.map((row) => toRaidCard({ row, crew, userId }));
}

export async function readRaid(userId: number, raidId: number): Promise<RaidCard | null> {
  const row: RaidDbRow | undefined = await db('raids').where('id', raidId).first();
  if (!row) return null;
  const crew: CrewDbRow[] = await db('raid_participants')
    .where('raid_id', raidId)
    .orderBy('joined_at', 'asc');
  return toRaidCard({ row, crew, userId });
}

function toRaidCard(input: { row: RaidDbRow; crew: CrewDbRow[]; userId: number }): RaidCard {
  const { row, userId } = input;
  const raidId = Number(row.id);
  const members = input.crew.filter((member) => Number(member.raid_id) === raidId);
  return {
    id: raidId,
    title: row.title,
    description: row.description,
    link: row.link,
    price: Number(row.price),
    currency: row.currency,
    status: row.status,
    endDate: row.end_date ? row.end_date.toISOString().slice(0, 10) : null,
    organizer: row.created_by_first_name ?? row.created_by_username ?? 'гоблин',
    isOrganizer: Number(row.created_by) === userId,
    joined: members.some((member) => Number(member.user_id) === userId),
    crew: members.map((member) => member.first_name ?? member.username ?? 'гоблин'),
    chatUrl: groupMessageUrl(row.chat_id, row.message_id),
  };
}

/** Ссылка вида t.me/c/<id>/<msg> работает только для каналов и супергрупп (id с -100). */
export function groupMessageUrl(chatId: string | null, messageId: string | null): string | null {
  if (!chatId || !messageId || !chatId.startsWith('-100')) return null;
  return `https://t.me/c/${chatId.slice(4)}/${messageId}`;
}

export interface ReleaseCard {
  studio: string;
  /** Другие написания студии — для поиска. */
  also: string[];
  pack: string | null;
  cover: string | null;
  models: number;
  publishedAt: string;
  /** Младший уровень месяца, которому релиз доступен: `plus` лежит только в расширенном. */
  tier: Tier;
  /** Пост релиза в канале месяца — только тому, у кого этот канал есть. */
  url: string | null;
  previews: Array<{ name: string; image: string }>;
}

const mediaUrl = (name: string | null): string | null => (name ? `/media/${name}` : null);

/**
 * Пост, который гоблин сможет открыть. Расширенный уровень даёт оба канала, поэтому
 * общий релиз открывается в обычном канале, а релиз расширенного — в его группе.
 */
export function releaseUrl(row: ReleasePosts, owned: Tier[]): string | null {
  if (owned.length === 0) return null;
  const regular = groupMessageUrl(row.chat_id, row.message_id);
  if (regular) return regular;
  return owned.includes('plus') ? groupMessageUrl(row.plus_chat_id, row.plus_message_id) : null;
}

interface ReleasePosts {
  chat_id: string | null;
  message_id: string | null;
  plus_chat_id: string | null;
  plus_message_id: string | null;
}

/** Все релизы месяца с превью моделей — для экрана месяца. */
export async function readMonthReleases(input: {
  period: string;
  owned: Tier[];
}): Promise<ReleaseCard[]> {
  const { period, owned } = input;
  const releases = await db('releases').where('period', period).orderBy('published_at', 'asc');
  if (releases.length === 0) return [];
  const previews = await db('release_previews')
    .whereIn(
      'release_id',
      releases.map((row: { id: number }) => row.id),
    )
    .orderBy(['release_id', 'ord']);
  return releases.map((row: ReleaseRow) => ({
    studio: row.studio,
    also: otherSpellings(row.studio),
    pack: row.pack,
    cover: mediaUrl(row.cover),
    models: Number(row.models),
    publishedAt: new Date(row.published_at).toISOString(),
    tier: row.tier,
    url: releaseUrl(row, owned),
    previews: previews
      .filter((preview: PreviewRow) => preview.release_id === row.id)
      .map((preview: PreviewRow) => ({
        name: preview.name,
        image: mediaUrl(preview.image) as string,
      })),
  }));
}

interface ReleaseRow extends ReleasePosts {
  id: number;
  studio: string;
  pack: string | null;
  cover: string | null;
  models: number | string;
  tier: Tier;
  published_at: Date | string;
}

interface PreviewRow {
  release_id: number;
  name: string;
  image: string;
}

/** До четырёх обложек на месяц — из них карточка месяца собирает коллаж. */
export async function readMonthCovers(periods: string[]): Promise<Map<string, string[]>> {
  const covers = new Map<string, string[]>();
  if (periods.length === 0) return covers;
  const rows: Array<{ period: string; cover: string }> = await db('releases')
    .whereIn('period', periods)
    .whereNotNull('cover')
    .orderBy('published_at', 'asc')
    .select('period', 'cover');
  for (const row of rows) {
    const list = covers.get(row.period) ?? [];
    if (list.length < 4) list.push(mediaUrl(row.cover) as string);
    covers.set(row.period, list);
  }
  return covers;
}

/** Что пришло в месяц за последние дни: повод заглянуть между оплатами. */
export async function readFreshReleases(input: {
  period: string;
  since: Date;
}): Promise<{ studios: string[]; models: number; covers: string[] }> {
  const rows: Array<{ studio: string; models: number | string; cover: string | null }> = await db(
    'releases',
  )
    .where('period', input.period)
    .where('published_at', '>=', input.since)
    .orderBy('published_at', 'desc')
    .select('studio', 'models', 'cover');
  return {
    studios: rows.map((row) => row.studio),
    models: rows.reduce((sum, row) => sum + Number(row.models), 0),
    covers: rows
      .map((row) => mediaUrl(row.cover))
      .filter((cover): cover is string => cover !== null)
      .slice(0, 4),
  };
}

export async function readDigestPref(userId: number): Promise<boolean> {
  const row = await db('notification_prefs').where('user_id', userId).first('weekly_digest');
  return row ? Boolean(row.weekly_digest) : true;
}

export async function writeDigestPref(input: { userId: number; enabled: boolean }): Promise<void> {
  await db('notification_prefs')
    .insert({ user_id: input.userId, weekly_digest: input.enabled })
    .onConflict('user_id')
    .merge({ weekly_digest: input.enabled, updated_at: db.fn.now() });
}

/**
 * Доска почёта считает только опыт за дела: сообщения в группе и рейды.
 * Опыт за оплаты сюда не идёт — иначе топ показывал бы, кто больше заплатил (Q22).
 */
export const DEED_SOURCES = ['message_activity', 'raid_join', 'raid_create', 'raid_complete'];
const BOARD_SIZE = 3;

export interface BoardRow {
  place: number;
  name: string;
  xp: number;
  isMe: boolean;
  avatar: string | null;
  tier: string;
  level: number;
  frame: string;
  badges: string[];
}

export interface Board {
  top: BoardRow[];
  /** Место гоблина, если он не в топе; null — дел за период нет. */
  me: BoardRow | null;
}

/** Имя на доске: только имя из телеграма, без фамилии; иначе ник. */
function boardName(row: { first_name: string | null; username: string | null }): string {
  const first = row.first_name?.trim().split(/\s+/)[0];
  if (first) return first;
  return row.username ? `@${row.username}` : 'Безымянный гоблин';
}

export async function readBoard(input: { userId: number; since: Date | null }): Promise<Board> {
  // Равные очки делит тот, кто набрал их раньше.
  const ranked = db('xp_transactions')
    .whereIn('source', DEED_SOURCES)
    .modify((query) => {
      if (input.since) query.where('created_at', '>=', input.since);
    })
    .groupBy('user_id')
    .select(
      'user_id',
      db.raw('sum(amount)::int as xp'),
      db.raw('row_number() over (order by sum(amount) desc, max(created_at) asc)::int as place'),
    )
    .as('ranked');

  const rows: Array<{
    user_id: string | number;
    xp: number;
    place: number;
    first_name: string | null;
    username: string | null;
  }> = await db
    .from(ranked)
    .leftJoin('users', 'users.id', 'ranked.user_id')
    .where((query) =>
      query.where('ranked.place', '<=', BOARD_SIZE).orWhere('ranked.user_id', input.userId),
    )
    .orderBy('ranked.place')
    .select('ranked.user_id', 'ranked.xp', 'ranked.place', 'users.first_name', 'users.username');

  const ids = rows.map((row) => Number(row.user_id));
  const [avatars, looks] = await Promise.all([readAvatars(ids), readLooks(ids)]);

  const toRow = (row: (typeof rows)[number]): BoardRow => {
    const userId = Number(row.user_id);
    const look = looks.get(userId);
    return {
      place: row.place,
      name: boardName(row),
      xp: row.xp,
      isMe: userId === input.userId,
      avatar: avatars.get(userId) ?? null,
      tier: look?.tier ?? 'wood',
      level: look?.level ?? 1,
      frame: look?.frame ?? 'wood',
      badges: look?.badges ?? [],
    };
  };
  const top = rows.filter((row) => row.place <= BOARD_SIZE).map(toRow);
  const mine = rows.find((row) => Number(row.user_id) === input.userId);
  return { top, me: mine && mine.place > BOARD_SIZE ? toRow(mine) : null };
}

/** Облик нескольких гоблинов разом: ступень, рамка и печати для строк доски. */
export async function readLooks(
  userIds: number[],
): Promise<Map<number, Look & { tier: string; level: number }>> {
  const looks = new Map<number, Look & { tier: string; level: number }>();
  if (userIds.length === 0) return looks;
  const [levels, achievements, stored] = await Promise.all([
    db('user_levels').whereIn('user_id', userIds).select('user_id', 'total_xp'),
    db('user_achievements').whereIn('user_id', userIds).select('user_id', 'achievement_type'),
    db('user_look').whereIn('user_id', userIds).select('user_id', 'frame', 'badges'),
  ]);
  for (const userId of userIds) {
    const xp = Number(
      levels.find((row: { user_id: string | number }) => Number(row.user_id) === userId)
        ?.total_xp ?? 0,
    );
    const rank = computeRank(xp);
    const saved = stored.find(
      (row: { user_id: string | number }) => Number(row.user_id) === userId,
    );
    const look = resolveLook({
      stored: saved ? { frame: saved.frame, badges: saved.badges } : null,
      currentTier: rank.tier.name,
      xp,
      achievements: achievements
        .filter((row: { user_id: string | number }) => Number(row.user_id) === userId)
        .map((row: { achievement_type: string }) => row.achievement_type),
    });
    looks.set(userId, { ...look, tier: rank.tier.name, level: rank.level });
  }
  return looks;
}

export async function readStoredLook(userId: number): Promise<StoredLook | null> {
  const row = await db('user_look').where('user_id', userId).first('frame', 'badges');
  return row ? { frame: row.frame, badges: row.badges } : null;
}

export async function writeLook(input: { userId: number; look: Look }): Promise<void> {
  const fields = { frame: input.look.frame, badges: JSON.stringify(input.look.badges) };
  await db('user_look')
    .insert({ user_id: input.userId, ...fields })
    .onConflict('user_id')
    .merge({ ...fields, updated_at: db.fn.now() });
}

/** Когда гоблин получил каждый свой трофей. */
export async function readTrophyDates(userId: number): Promise<Map<string, Date | null>> {
  const rows: Array<{ achievement_type: string; unlocked_at: Date | string | null }> = await db(
    'user_achievements',
  )
    .where('user_id', userId)
    .select('achievement_type', 'unlocked_at');
  return new Map(
    rows.map((row) => [row.achievement_type, row.unlocked_at ? new Date(row.unlocked_at) : null]),
  );
}
