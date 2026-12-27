import { db } from '../db/client';
import { recordAudit } from '../features/audit';
import { grantCollectionAccess } from '../features/collections/access';
import { otherSpellings } from '../shared/studio-key';
import { groupMessageUrl } from '../web/data';

import { readClosures, readSkipRows, type Closure } from './collection-closures';
import { completenessOf, type Completeness } from './collection-completeness';
import { orderOf, periodRange } from './collection-order';
import { HttpError } from './http';
import { readRoster, type RosterCard } from './rosters';

/**
 * Коллекции студий: канал, где лежат все релизы одной студии. Совет ведёт здесь учёт,
 * видит, каких месяцев логова в коллекции не хватает, ставит их в очередь и просит
 * агента собрать новую коллекцию. Каналы читает и пополняет агент пайплайна
 * (см. collections-cli.ts), админка только показывает и ставит задачи.
 */

/** Намерение, а не факт: «ведётся», «занята», «заморожена», «архив». Полноту админка считает сама. */
export const COLLECTION_STATUSES = ['kept', 'taken', 'frozen', 'archive'] as const;
export type CollectionStatus = (typeof COLLECTION_STATUSES)[number];
export type LairRole = 'creator' | 'admin' | 'member' | 'none';
export type BuildStatus = 'queued' | 'building' | 'done' | 'failed';
export type FillStatus = 'queued' | 'copying' | 'done' | 'failed';
export type FillSource = 'manual' | 'auto' | 'build';

export interface CollectionItem {
  id: number;
  studio: string;
  /** Все имена студии: по ним шеринг узнаёт, есть ли у студии коллекция. */
  names: string[];
  title: string | null;
  status: CollectionStatus;
  archivist: string | null;
  subscribers: number | null;
  lairRole: LairRole;
  canPost: boolean;
  autoFill: boolean;
  listed: boolean;
  hasChannel: boolean;
  buildStatus: BuildStatus | null;
  /** Сколько постов-релизов в канале. */
  releases: number;
  /** Месяцев логова, которых в коллекции нет. */
  missing: number;
  /** Сколько из них уже стоит в очереди. */
  queued: number;
  /** Всё ли, что студия выпустила, лежит в коллекции. */
  completeness: Completeness;
  cover: string | null;
  /** Цена доступа в звёздах; пусто — не продаётся. */
  priceStars: number | null;
  /** Цена в рублях для перевода по СБП; пусто — только звёзды. */
  priceRub: number | null;
  /** Потолок участников канала; пусто — без потолка. */
  seatLimit: number | null;
}

export interface CollectionGuest {
  userId: number;
  name: string;
  username: string | null;
  source: 'stars' | 'sbp' | 'council';
  joined: boolean;
  grantedAt: string;
}

export interface CollectionMonth {
  period: string;
  /** Паки этого месяца, которые уже лежат в коллекции. */
  packs: string[];
  /** Релиз этого месяца в логове. Пусто — в логове его нет. */
  lair: { releaseId: number; studio: string; tier: string; cover: string | null } | null;
  fill: { status: FillStatus; source: FillSource; note: string | null } | null;
  /** Студия есть в источниках за этот месяц: релиз был, даже если в логове его нет. */
  inSources: boolean;
  /** Совет или архивариус пометил: в этом месяце студия ничего не выпускала. */
  skipped: boolean;
  /** Раньше последнего лежащего месяца: по порядку его в канал уже не поставить. */
  late: boolean;
  /** Какие месяцы надо закрыть раньше этого: доложить или пометить «релиза не было». */
  waitsFor: string[];
}

export interface CollectionCard extends CollectionItem {
  aliases: string[];
  lairNames: string[];
  channelUrl: string | null;
  buildNote: string | null;
  scannedAt: string | null;
  /** Посты вне месяцев: Welcome Pack, награды. */
  loose: number;
  months: CollectionMonth[];
  /** Кому открыт вход: купившие доступ и те, кого впустил совет. */
  guests: CollectionGuest[];
  /** Кто сейчас в канале коллекции; пусто, пока агент его не прочитал. */
  roster: RosterCard | null;
  /** Перерывы студии: месяцы внутри считаются «релиза не было». */
  closures: Closure[];
}

interface CollectionRow {
  id: number;
  studio: string;
  aliases: string[];
  lair_names: string[];
  title: string | null;
  chat_id: string | null;
  status: CollectionStatus;
  archivist: string | null;
  subscribers: number | null;
  lair_role: LairRole;
  can_post: boolean;
  auto_fill: boolean;
  auto_since: Date | null;
  listed: boolean;
  build_status: BuildStatus | null;
  build_note: string | null;
  scanned_at: Date | null;
  source_periods: string[];
  sources_checked_at: Date | null;
  price_stars: number | null;
  price_rub: number | null;
  seat_limit: number | null;
}

interface ItemRow {
  collection_id: number;
  period: string | null;
  pack: string | null;
  message_id: number;
  cover: string | null;
}

interface FillRow {
  id: number;
  collection_id: number;
  period: string;
  status: FillStatus;
  source: FillSource;
  note: string | null;
}

interface LairReleaseRow {
  id: number;
  period: string;
  studio: string;
  tier: string;
  cover: string | null;
}

/** Имена, под которыми релизы студии лежат в месяцах логова. */
const namesOf = (row: CollectionRow): string[] => [
  ...new Set([row.studio, ...row.aliases, ...row.lair_names, ...otherSpellings(row.studio)]),
];

/** Релизы логова по всем именам сразу: одним запросом на весь список коллекций. */
async function lairReleases(rows: CollectionRow[]): Promise<Map<string, LairReleaseRow[]>> {
  const names = [...new Set(rows.flatMap(namesOf))];
  const byName = new Map<string, LairReleaseRow[]>();
  if (names.length === 0) return byName;
  const releases: LairReleaseRow[] = await db('releases')
    .whereIn('studio', names)
    .select('id', 'period', 'studio', 'tier', 'cover')
    .orderBy('period');
  for (const release of releases) {
    const list = byName.get(release.studio) ?? [];
    list.push(release);
    byName.set(release.studio, list);
  }
  return byName;
}

/** По одному релизу логова на месяц: обычный уровень главнее расширенного. */
function lairByPeriod(
  row: CollectionRow,
  byName: Map<string, LairReleaseRow[]>,
): Map<string, LairReleaseRow> {
  const byPeriod = new Map<string, LairReleaseRow>();
  for (const name of namesOf(row)) {
    for (const release of byName.get(name) ?? []) {
      const current = byPeriod.get(release.period);
      if (!current || (current.tier !== 'regular' && release.tier === 'regular')) {
        byPeriod.set(release.period, release);
      }
    }
  }
  return byPeriod;
}

const OPEN_FILL: ReadonlySet<FillStatus> = new Set(['queued', 'copying']);

function summarize(input: {
  row: CollectionRow;
  items: ItemRow[];
  fills: FillRow[];
  lair: Map<string, LairReleaseRow>;
  skips: string[];
}): CollectionItem {
  const { row, items, fills, lair } = input;
  const have = new Set(items.map((item) => item.period).filter((p): p is string => Boolean(p)));
  const missing = [...lair.keys()].filter((period) => !have.has(period));
  const open = new Set(fills.filter((fill) => OPEN_FILL.has(fill.status)).map((f) => f.period));
  const latest = items.reduce<ItemRow | null>(
    (best, item) => (item.cover && (!best || item.message_id > best.message_id) ? item : best),
    null,
  );
  return {
    id: row.id,
    studio: row.studio,
    names: namesOf(row),
    title: row.title,
    status: row.status,
    archivist: row.archivist,
    subscribers: row.subscribers,
    lairRole: row.lair_role,
    canPost: row.can_post,
    autoFill: row.auto_fill,
    listed: row.listed,
    hasChannel: Boolean(row.chat_id),
    buildStatus: row.build_status,
    releases: items.length,
    missing: row.chat_id ? missing.length : 0,
    queued: missing.filter((period) => open.has(period)).length,
    completeness: completenessOf({
      hasChannel: Boolean(row.chat_id),
      held: have,
      skipped: new Set(input.skips),
      sources: row.source_periods,
      lair: [...lair.keys()],
    }),
    cover: latest?.cover ?? null,
    priceStars: row.price_stars,
    priceRub: row.price_rub,
    seatLimit: row.seat_limit,
  };
}

function groupBy<Row extends { collection_id: number }>(rows: Row[]): Map<number, Row[]> {
  const groups = new Map<number, Row[]>();
  for (const row of rows) {
    const list = groups.get(row.collection_id) ?? [];
    list.push(row);
    groups.set(row.collection_id, list);
  }
  return groups;
}

export async function listCollections(): Promise<CollectionItem[]> {
  const rows: CollectionRow[] = await db('collections').orderBy('studio');
  const [items, fills, byName, skips] = await Promise.all([
    db('collection_items').select('collection_id', 'period', 'pack', 'message_id', 'cover'),
    db('collection_fills').select('id', 'collection_id', 'period', 'status', 'source', 'note'),
    lairReleases(rows),
    readSkipRows(),
  ]);
  const itemsOf = groupBy<ItemRow>(items);
  const fillsOf = groupBy<FillRow>(fills);
  const skipsOf = groupBy(skips);
  return rows.map((row) =>
    summarize({
      row,
      items: itemsOf.get(row.id) ?? [],
      fills: fillsOf.get(row.id) ?? [],
      lair: lairByPeriod(row, byName),
      skips: (skipsOf.get(row.id) ?? []).map((skip) => skip.period),
    }),
  );
}

export async function readCollection(id: number): Promise<CollectionCard | null> {
  const row: CollectionRow | undefined = await db('collections').where('id', id).first();
  if (!row) return null;
  const [items, fills, byName, skips]: [
    ItemRow[],
    FillRow[],
    Map<string, LairReleaseRow[]>,
    string[],
  ] = await Promise.all([
    db('collection_items').where('collection_id', id).orderBy('message_id'),
    db('collection_fills').where('collection_id', id),
    lairReleases([row]),
    readSkipRows(id).then((rows) => rows.map((row) => row.period)),
  ]);
  const lair = lairByPeriod(row, byName);
  const fillOf = new Map(fills.map((fill) => [fill.period, fill]));
  const held = new Set(items.map((item) => item.period).filter((p): p is string => Boolean(p)));
  const skipped = new Set(skips);
  const sources = new Set(row.source_periods);
  const known = [...new Set([...lair.keys(), ...held, ...skipped, ...sources])].sort();
  // Весь календарный ряд: пропуск между месяцами виден строкой, а не отсутствием строки.
  const [firstKnown, lastKnown] = [known[0], known[known.length - 1]];
  const periods = firstKnown && lastKnown ? periodRange({ from: firstKnown, to: lastKnown }) : [];
  const firstLair = [...lair.keys()].sort()[0] ?? null;
  const months: CollectionMonth[] = periods.map((period) => {
    const release = lair.get(period);
    const fill = fillOf.get(period);
    const order = held.has(period)
      ? { late: false, waitsFor: [] }
      : orderOf({ period, held, skipped, firstLair });
    return {
      period,
      // Пост без названия пака всё равно значит, что месяц в коллекции лежит.
      packs: items
        .filter((item) => item.period === period)
        .map((item) => item.pack ?? 'без названия'),
      lair: release
        ? {
            releaseId: release.id,
            studio: release.studio,
            tier: release.tier,
            cover: release.cover,
          }
        : null,
      fill: fill ? { status: fill.status, source: fill.source, note: fill.note } : null,
      inSources: sources.has(period),
      skipped: skipped.has(period),
      late: order.late,
      waitsFor: order.waitsFor,
    };
  });
  return {
    ...summarize({ row, items, fills, lair, skips }),
    aliases: row.aliases,
    lairNames: row.lair_names,
    channelUrl: groupMessageUrl(row.chat_id, '1')?.replace(/\/1$/, '') ?? null,
    buildNote: row.build_note,
    scannedAt: row.scanned_at ? new Date(row.scanned_at).toISOString() : null,
    loose: items.filter((item) => !item.period).length,
    months,
    guests: await readGuests(id),
    roster: row.chat_id ? await readRoster(row.chat_id) : null,
    closures: await readClosures(id),
  };
}

const personName = (user: {
  first_name: string | null;
  last_name: string | null;
  username: string | null;
  id: string | number;
}): string =>
  [user.first_name, user.last_name].filter(Boolean).join(' ') ||
  (user.username ? `@${user.username}` : `id ${user.id}`);

export interface PersonCollection {
  collectionId: number;
  studio: string;
  source: 'stars' | 'sbp' | 'council';
  joined: boolean;
  at: string;
}

/** В какие коллекции у человека есть вход: купил, перевёл или впустил совет. */
export async function collectionsOfPerson(userId: number): Promise<PersonCollection[]> {
  const rows: Array<{
    collection_id: number;
    studio: string;
    source: PersonCollection['source'];
    joined_at: Date | null;
    created_at: Date;
  }> = await db('collection_access as access')
    .join('collections', 'collections.id', 'access.collection_id')
    .where('access.user_id', userId)
    .orderBy('collections.studio')
    .select(
      'access.collection_id',
      'collections.studio',
      'access.source',
      'access.joined_at',
      'access.created_at',
    );
  return rows.map((row) => ({
    collectionId: row.collection_id,
    studio: row.studio,
    source: row.source,
    joined: Boolean(row.joined_at),
    at: new Date(row.created_at).toISOString(),
  }));
}

/** Названия коллекций по платежам: у звёзд связь идёт через выданный доступ, у СБП — в самой заявке. */
export async function collectionsOfPayments(userId: number): Promise<Record<number, string>> {
  const [paid, asked]: [
    Array<{ payment_id: number; studio: string }>,
    Array<{ id: number; studio: string }>,
  ] = await Promise.all([
    db('collection_access as access')
      .join('collections', 'collections.id', 'access.collection_id')
      .where('access.user_id', userId)
      .whereNotNull('access.payment_id')
      .select('access.payment_id', 'collections.studio'),
    db('payment_tracking as payment')
      .join('collections', 'collections.id', 'payment.collection_id')
      .where('payment.user_id', userId)
      .select('payment.id', 'collections.studio'),
  ]);
  return Object.fromEntries([
    ...paid.map((row) => [row.payment_id, row.studio] as const),
    ...asked.map((row) => [row.id, row.studio] as const),
  ]);
}

async function readGuests(collectionId: number): Promise<CollectionGuest[]> {
  const rows: Array<{
    user_id: string;
    source: 'stars' | 'sbp' | 'council';
    joined_at: Date | null;
    created_at: Date;
    first_name: string | null;
    last_name: string | null;
    username: string | null;
  }> = await db('collection_access as access')
    .leftJoin('users', 'users.id', 'access.user_id')
    .where('access.collection_id', collectionId)
    .orderBy('access.created_at', 'desc')
    .select(
      'access.user_id',
      'access.source',
      'access.joined_at',
      'access.created_at',
      'users.first_name',
      'users.last_name',
      'users.username',
    );
  return rows.map((row) => ({
    userId: Number(row.user_id),
    name: personName({ ...row, id: row.user_id }),
    username: row.username,
    source: row.source,
    joined: Boolean(row.joined_at),
    grantedAt: new Date(row.created_at).toISOString(),
  }));
}

/**
 * Впустить человека в коллекцию или забрать право войти. Забирая право, из канала
 * не выгоняем: это делает админ канала руками, бот чужих участников не трогает.
 */
export async function setGuest(input: {
  actorId: number;
  id: number;
  userId: number;
  on: boolean;
}): Promise<CollectionCard> {
  const row = await mustRead(input.id);
  const user = await db('users').where('id', input.userId).first('id');
  if (!user) throw new HttpError(404, 'no_user', 'Такого человека бот не знает');
  if (input.on) {
    await grantCollectionAccess(db, {
      userId: input.userId,
      collectionId: input.id,
      source: 'council',
      grantedBy: input.actorId,
    });
  } else {
    await db('collection_access')
      .where({ collection_id: input.id, user_id: input.userId })
      .delete();
  }
  await recordAudit({
    actorId: input.actorId,
    kind: 'collections',
    action: input.on ? 'collection.guest_add' : 'collection.guest_remove',
    target: { type: 'collection', id: input.id },
    detail: { studio: row.studio, userId: input.userId },
  });
  return (await readCollection(input.id)) as CollectionCard;
}

async function mustRead(id: number): Promise<CollectionRow> {
  const row: CollectionRow | undefined = await db('collections').where('id', id).first();
  if (!row) throw new HttpError(404, 'not_found', 'Коллекция не найдена');
  return row;
}

export interface SaveCollectionInput {
  actorId: number;
  id: number;
  status?: CollectionStatus;
  archivist?: string | null;
  aliases?: string[];
  autoFill?: boolean;
  listed?: boolean;
  priceStars?: number | null;
  priceRub?: number | null;
  seatLimit?: number | null;
}

export async function saveCollection(input: SaveCollectionInput): Promise<CollectionCard> {
  const row = await mustRead(input.id);
  const patch: Record<string, unknown> = {};
  if (input.status !== undefined) patch.status = input.status;
  if (input.archivist !== undefined) patch.archivist = input.archivist?.trim() || null;
  if (input.aliases !== undefined) {
    patch.aliases = JSON.stringify([
      ...new Set(input.aliases.map((name) => name.trim()).filter(Boolean)),
    ]);
  }
  if (input.listed !== undefined) patch.listed = input.listed;
  if (input.priceStars !== undefined) patch.price_stars = input.priceStars;
  if (input.priceRub !== undefined) patch.price_rub = input.priceRub;
  if (input.seatLimit !== undefined) patch.seat_limit = input.seatLimit;
  if (input.autoFill !== undefined && input.autoFill !== row.auto_fill) {
    patch.auto_fill = input.autoFill;
    // Автопополнение касается только релизов, вышедших после включения: старые пробелы
    // совет докладывает сам, иначе агент разом скопировал бы всю историю.
    patch.auto_since = input.autoFill ? db.fn.now() : null;
  }
  if (Object.keys(patch).length > 0) {
    await db('collections')
      .where('id', input.id)
      .update({ ...patch, updated_at: db.fn.now() });
    const { actorId, id, ...changes } = input;
    await recordAudit({
      actorId,
      kind: 'collections',
      action: 'collection.save',
      target: { type: 'collection', id },
      detail: { studio: row.studio, ...changes },
    });
  }
  return (await readCollection(input.id)) as CollectionCard;
}

export async function createCollection(input: {
  actorId: number;
  studio: string;
}): Promise<{ id: number }> {
  const studio = input.studio.trim();
  const taken = await db('collections').whereRaw('lower(studio) = ?', [studio.toLowerCase()]);
  if (taken.length > 0) {
    throw new HttpError(409, 'exists', 'Такая коллекция уже заведена');
  }
  const [created] = await db('collections')
    .insert({ studio, status: 'taken', lair_names: JSON.stringify([studio]) })
    .returning('id');
  const id = Number(typeof created === 'object' ? created.id : created);
  await recordAudit({
    actorId: input.actorId,
    kind: 'collections',
    action: 'collection.create',
    target: { type: 'collection', id },
    detail: { studio },
  });
  return { id };
}

/** Попросить агента собрать коллекцию: он заведёт канал и сложит туда все релизы студии из логова. */
export async function requestBuild(input: {
  actorId: number;
  id: number;
  on: boolean;
}): Promise<CollectionCard> {
  const row = await mustRead(input.id);
  if (row.chat_id) throw new HttpError(409, 'has_channel', 'У коллекции уже есть канал');
  if (input.on) {
    if (row.build_status === 'building') return (await readCollection(row.id)) as CollectionCard;
    await db('collections')
      .where('id', row.id)
      .update({ build_status: 'queued', build_note: null, updated_at: db.fn.now() });
  } else {
    if (row.build_status === 'building') {
      throw new HttpError(409, 'in_work', 'Агент уже собирает коллекцию — просьбу не снять');
    }
    await db('collections')
      .where('id', row.id)
      .update({ build_status: null, build_note: null, updated_at: db.fn.now() });
  }
  await recordAudit({
    actorId: input.actorId,
    kind: 'collections',
    action: input.on ? 'collection.build' : 'collection.build_cancel',
    target: { type: 'collection', id: row.id },
    detail: { studio: row.studio },
  });
  return (await readCollection(row.id)) as CollectionCard;
}

/**
 * Какие месяцы встанут в очередь по просьбе доложить `periods`: сами они и месяцы логова
 * перед ними, которых в коллекции ещё нет. Раньше последнего лежащего ничего не берём.
 */
export function fillsInOrder(input: { card: CollectionCard; periods: string[] }): string[] {
  const open = input.card.months.filter(
    (month) => month.lair && month.packs.length === 0 && !month.late,
  );
  const asked = open.filter((month) => input.periods.includes(month.period));
  const last = asked
    .map((month) => month.period)
    .sort()
    .at(-1);
  if (!last) return [];
  const ahead = new Set(asked.flatMap((month) => month.waitsFor));
  return open
    .filter((month) => month.period <= last)
    .filter((month) => input.periods.includes(month.period) || ahead.has(month.period))
    .map((month) => month.period);
}

/** Пометить месяц «релиза не было» или снять пометку. */
export async function setSkip(input: {
  actorId: number;
  id: number;
  period: string;
  on: boolean;
}): Promise<CollectionCard> {
  const row = await mustRead(input.id);
  if (input.on) {
    const card = (await readCollection(row.id)) as CollectionCard;
    const month = card.months.find((entry) => entry.period === input.period);
    if (month?.packs.length) {
      throw new HttpError(409, 'month_held', 'Этот месяц уже лежит в коллекции');
    }
    if (month?.lair) {
      throw new HttpError(
        409,
        'month_in_lair',
        'Релиз этого месяца есть в логове: его можно доложить',
      );
    }
    await db('collection_skips')
      .insert({ collection_id: row.id, period: input.period, created_by: input.actorId })
      .onConflict(['collection_id', 'period'])
      .ignore();
  } else {
    await db('collection_skips').where({ collection_id: row.id, period: input.period }).delete();
  }
  await recordAudit({
    actorId: input.actorId,
    kind: 'collections',
    action: input.on ? 'collection.skip' : 'collection.skip_cancel',
    target: { type: 'collection', id: row.id },
    detail: { studio: row.studio, period: input.period },
  });
  return (await readCollection(row.id)) as CollectionCard;
}

/** Поставить месяцы в очередь на копирование в коллекцию или снять их оттуда. */
export async function setFills(input: {
  actorId: number;
  id: number;
  periods: string[];
  on: boolean;
}): Promise<CollectionCard> {
  const row = await mustRead(input.id);
  const card = (await readCollection(row.id)) as CollectionCard;
  let recorded = input.periods;
  if (input.on) {
    if (!row.chat_id) throw new HttpError(409, 'no_channel', 'У коллекции ещё нет канала');
    if (!row.can_post) {
      throw new HttpError(409, 'no_rights', 'Гоблин Шеф не может писать в этот канал');
    }
    const wanted = fillsInOrder({ card, periods: input.periods });
    if (wanted.length === 0) {
      const late = card.months.some((month) => month.late && input.periods.includes(month.period));
      if (!late) return card;
      throw new HttpError(
        409,
        'out_of_order',
        'В коллекции уже лежат месяцы позже этого: по порядку его не доложить',
      );
    }
    recorded = wanted;
    await db('collection_fills')
      .insert(
        wanted.map((period) => ({
          collection_id: row.id,
          period,
          status: 'queued',
          source: 'manual',
          created_by: input.actorId,
        })),
      )
      .onConflict(['collection_id', 'period'])
      .merge({
        status: db.raw(
          "case when collection_fills.status = 'copying' then collection_fills.status else 'queued' end",
        ),
        note: null,
        updated_at: db.fn.now(),
      });
  } else {
    await db('collection_fills')
      .where('collection_id', row.id)
      .whereIn('period', input.periods)
      .whereIn('status', ['queued', 'failed'])
      .delete();
  }
  await recordAudit({
    actorId: input.actorId,
    kind: 'collections',
    action: input.on ? 'collection.fill' : 'collection.fill_cancel',
    target: { type: 'collection', id: row.id },
    detail: { studio: row.studio, periods: recorded },
  });
  return (await readCollection(row.id)) as CollectionCard;
}

/** Перерыв студии: «закрыта с … по …» или «по сей день». */
export async function addClosure(input: {
  actorId: number;
  id: number;
  from: string;
  to: string | null;
}): Promise<CollectionCard> {
  const row = await mustRead(input.id);
  if (input.to && input.to < input.from) {
    throw new HttpError(400, 'bad_range', 'Конец перерыва раньше начала');
  }
  await db('collection_closures').insert({
    collection_id: row.id,
    from_period: input.from,
    to_period: input.to,
    created_by: input.actorId,
  });
  await recordAudit({
    actorId: input.actorId,
    kind: 'collections',
    action: 'collection.closure',
    target: { type: 'collection', id: row.id },
    detail: { studio: row.studio, from: input.from, to: input.to },
  });
  return (await readCollection(row.id)) as CollectionCard;
}

export async function removeClosure(input: {
  actorId: number;
  id: number;
  closureId: number;
}): Promise<CollectionCard> {
  const row = await mustRead(input.id);
  const closure = await db('collection_closures')
    .where({ id: input.closureId, collection_id: row.id })
    .first('from_period', 'to_period');
  if (!closure) throw new HttpError(404, 'not_found', 'Перерыв не найден');
  await db('collection_closures').where({ id: input.closureId }).delete();
  await recordAudit({
    actorId: input.actorId,
    kind: 'collections',
    action: 'collection.closure_cancel',
    target: { type: 'collection', id: row.id },
    detail: { studio: row.studio, from: closure.from_period, to: closure.to_period },
  });
  return (await readCollection(row.id)) as CollectionCard;
}
