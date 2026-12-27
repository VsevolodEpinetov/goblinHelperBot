import { featureConfig } from '../core/config';
import { logger } from '../core/observability';
import { db } from '../db/client';
import {
  collectionKeyName,
  countPendingSeats,
  findSaleCollection,
  hasCollectionAccess,
  saleRefusal,
  seatsLeft,
  type SaleCollection,
} from '../features/collections/access';
import { escapeHtml, formatUserDisplay } from '../shared/format';
import { otherSpellings } from '../shared/studio-key';

import { groupMessageUrl, periodTitle } from './data';
import { createInvoiceLink } from './invoice-link';

/**
 * Коллекции студий в мини-апке: каталог видят все свои, а ссылки на посты получает
 * только тот, кто уже состоит в канале коллекции. Войти в канал можно ключом от бота:
 * его получает тот, кто купил доступ за звёзды или кого впустил совет.
 */

export interface CollectionTile {
  id: number;
  studio: string;
  /** Другие написания студии — для поиска. */
  also: string[];
  cover: string | null;
  releases: number;
  /** Годы первого и последнего релиза — подпись «2021–2026». */
  years: string | null;
  /** Цена доступа в звёздах; пусто — за звёзды не продаётся. */
  price: number | null;
  /** Цена в рублях; видна только тем, кому открыт перевод по СБП. */
  priceRub: number | null;
}

/**
 * Что человек может сделать с коллекцией:
 *   member  — уже в канале, ссылки открыты;
 *   granted — право войти есть, осталось взять ключ;
 *   buy     — доступ продаётся;
 *   soldOut — продаётся, но места кончились;
 *   closed  — войти можно только через совет.
 */
export type CollectionAccess = 'member' | 'granted' | 'buy' | 'soldOut' | 'closed';

export interface CollectionEntry {
  /** «Август 2026»; пусто у вещей вне месяцев (Welcome Pack, награды). */
  month: string | null;
  year: string | null;
  pack: string | null;
  cover: string | null;
  url: string | null;
}

export interface CollectionShelf {
  id: number;
  studio: string;
  member: boolean;
  access: CollectionAccess;
  price: number | null;
  priceRub: number | null;
  /** Ссылка в бота, где принимают скрин перевода; пусто — перевод этому человеку не открыт. */
  sbpUrl: string | null;
  /** Сколько мест осталось; пусто — потолка нет или коллекция не продаётся. */
  seatsLeft: number | null;
  channelUrl: string | null;
  entries: CollectionEntry[];
}

interface ItemRow {
  collection_id: number;
  period: string | null;
  pack: string | null;
  message_id: number;
  cover: string | null;
}

const mediaUrl = (name: string | null): string | null => (name ? `/media/${name}` : null);

export function yearsLabel(periods: Array<string | null>): string | null {
  const years = periods
    .filter((period): period is string => Boolean(period))
    .map((period) => period.slice(0, 4))
    .sort();
  const [first, last] = [years[0], years[years.length - 1]];
  if (!first || !last) return null;
  return first === last ? first : `${first}–${last}`;
}

/** Свежие месяцы сверху, внутри месяца — в порядке публикации; вещи вне месяцев в конце. */
export function sortEntries<Row extends { period: string | null; message_id: number }>(
  rows: Row[],
): Row[] {
  return [...rows].sort((left, right) => {
    if (left.period !== right.period) {
      if (!left.period) return 1;
      if (!right.period) return -1;
      return left.period < right.period ? 1 : -1;
    }
    return left.message_id - right.message_id;
  });
}

export async function listCollectionTiles(input: { sbp: boolean }): Promise<CollectionTile[]> {
  const collections: Array<{
    id: number;
    studio: string;
    aliases: string[];
    price_stars: number | null;
    price_rub: number | null;
  }> = await db('collections')
    .where('listed', true)
    .whereNotNull('chat_id')
    .select('id', 'studio', 'aliases', 'price_stars', 'price_rub')
    .orderBy('studio');
  if (collections.length === 0) return [];
  const items: ItemRow[] = await db('collection_items')
    .whereIn(
      'collection_id',
      collections.map((collection) => collection.id),
    )
    .select('collection_id', 'period', 'pack', 'message_id', 'cover');
  return collections.flatMap((collection) => {
    const own = items.filter((item) => item.collection_id === collection.id);
    if (own.length === 0) return [];
    const latest = own.reduce<ItemRow | null>(
      (best, item) => (item.cover && (!best || item.message_id > best.message_id) ? item : best),
      null,
    );
    return [
      {
        id: collection.id,
        studio: collection.studio,
        also: [...new Set([...otherSpellings(collection.studio), ...collection.aliases])],
        cover: mediaUrl(latest?.cover ?? null),
        releases: own.length,
        years: yearsLabel(own.map((item) => item.period)),
        price: collection.price_stars,
        priceRub: input.sbp ? collection.price_rub : null,
      },
    ];
  });
}

const MEMBER_TTL_MS = 10 * 60 * 1000;
const memberCache = new Map<string, { member: boolean; at: number }>();

/**
 * Состоит ли человек в канале коллекции. Спрашиваем у телеграма: учёта подписчиков
 * коллекций в базе нет. Если бот в канал не добавлен, ответ — «не состоит»:
 * ссылку вслепую не даём.
 */
async function isMember(input: {
  botToken: string;
  chatId: string;
  userId: number;
}): Promise<boolean> {
  const key = `${input.chatId}|${input.userId}`;
  const cached = memberCache.get(key);
  if (cached && Date.now() - cached.at < MEMBER_TTL_MS) return cached.member;
  let member = false;
  try {
    const response = await fetch(`https://api.telegram.org/bot${input.botToken}/getChatMember`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ chat_id: input.chatId, user_id: input.userId }),
    });
    const reply = (await response.json()) as {
      ok: boolean;
      result?: { status: string; is_member?: boolean };
    };
    const status = reply.result?.status;
    member =
      reply.ok &&
      (status === 'creator' ||
        status === 'administrator' ||
        status === 'member' ||
        (status === 'restricted' && reply.result?.is_member === true));
  } catch (err) {
    logger.warn({ err, chatId: input.chatId }, 'collections: членство в канале не проверить');
  }
  memberCache.set(key, { member, at: Date.now() });
  return member;
}

async function botCall<Result>(input: {
  botToken: string;
  method: string;
  body: Record<string, unknown>;
}): Promise<Result> {
  const response = await fetch(`https://api.telegram.org/bot${input.botToken}/${input.method}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(input.body),
  });
  const reply = (await response.json()) as { ok: boolean; result?: Result; description?: string };
  if (!reply.ok || reply.result === undefined) {
    throw new Error(`${input.method}: ${reply.description ?? 'телеграм отказал'}`);
  }
  return reply.result;
}

let botName: string | null = null;

/** Ссылка в бота, по желанию с параметром старта. Имя бота узнаётся раз и запоминается. */
export async function botLink(input: { botToken: string; start?: string }): Promise<string | null> {
  try {
    botName ??= (
      await botCall<{ username: string }>({ botToken: input.botToken, method: 'getMe', body: {} })
    ).username;
    return `https://t.me/${botName}${input.start ? `?start=${input.start}` : ''}`;
  } catch (err) {
    logger.warn({ err }, 'web: имя бота не узнать');
    return null;
  }
}

/** Ссылка в бота на приём скрина перевода: в мини-апке чата нет, скрин принимает бот. */
function sbpLink(input: { botToken: string; collectionId: number }): Promise<string | null> {
  return botLink({ botToken: input.botToken, start: `colsbp_${input.collectionId}` });
}

const DOOR_TTL_MS = 10 * 60 * 1000;
const doorCache = new Map<string, { open: boolean; at: number }>();

/** Может ли бот выдавать ключи в этот канал: он там админ с правом приглашать. */
async function doorOpen(input: { botToken: string; chatId: string }): Promise<boolean> {
  const cached = doorCache.get(input.chatId);
  if (cached && Date.now() - cached.at < DOOR_TTL_MS) return cached.open;
  let open = false;
  try {
    const self = await botCall<{ status: string; can_invite_users?: boolean }>({
      botToken: input.botToken,
      method: 'getChatMember',
      body: { chat_id: input.chatId, user_id: Number(input.botToken.split(':')[0]) },
    });
    open = self.status === 'administrator' && self.can_invite_users === true;
  } catch (err) {
    logger.warn({ err, chatId: input.chatId }, 'collections: права бота в канале не проверить');
  }
  doorCache.set(input.chatId, { open, at: Date.now() });
  return open;
}

const COUNT_TTL_MS = 5 * 60 * 1000;
const countCache = new Map<string, { members: number; at: number }>();

async function memberCount(input: { botToken: string; chatId: string }): Promise<number> {
  const cached = countCache.get(input.chatId);
  if (cached && Date.now() - cached.at < COUNT_TTL_MS) return cached.members;
  const members = await botCall<number>({
    botToken: input.botToken,
    method: 'getChatMemberCount',
    body: { chat_id: input.chatId },
  });
  countCache.set(input.chatId, { members, at: Date.now() });
  return members;
}

interface Standing {
  collection: SaleCollection & { chatId: string };
  member: boolean;
  access: CollectionAccess;
  seatsLeft: number | null;
}

/** Положение человека относительно коллекции: одна сверка для экрана, входа и покупки. */
async function standingOf(input: {
  id: number;
  userId: number;
  staff: boolean;
  /** Открыт ли человеку перевод по СБП. */
  sbp: boolean;
  botToken: string;
}): Promise<Standing | null> {
  const found = await findSaleCollection(db, input.id);
  if (!found?.chatId || !found.listed) return null;
  const collection = { ...found, chatId: found.chatId };
  const { botToken } = input;
  const member = await isMember({ botToken, chatId: collection.chatId, userId: input.userId });
  if (member) return { collection, member, access: 'member', seatsLeft: null };

  const door = await doorOpen({ botToken, chatId: collection.chatId });
  const owned =
    input.staff ||
    (await hasCollectionAccess(db, { userId: input.userId, collectionId: collection.id }));
  // Без права бота приглашать ключ не выдать и место не продать, кем бы человек ни был.
  if (!door) return { collection, member, access: 'closed', seatsLeft: null };
  if (owned) return { collection, member, access: 'granted', seatsLeft: null };

  let left: number | null = null;
  if ((collection.priceStars || collection.priceRub) && collection.seatLimit !== null) {
    try {
      left = seatsLeft({
        seatLimit: collection.seatLimit,
        members: await memberCount({ botToken, chatId: collection.chatId }),
        pending: await countPendingSeats(db, collection.id),
      });
    } catch (err) {
      // Не знаем, сколько мест, — не продаём: лишний проданный доступ хуже несостоявшейся продажи.
      logger.warn({ err, collectionId: collection.id }, 'collections: участников не посчитать');
      left = 0;
    }
  }
  // Купить можно тем способом, у которого есть цена: звёздами или, кому открыт перевод, рублями.
  const price = collection.priceStars ?? (input.sbp ? collection.priceRub : null);
  const refusal = saleRefusal({ collection, price, owned, left });
  const access: CollectionAccess =
    refusal === null ? 'buy' : refusal === 'sold_out' ? 'soldOut' : 'closed';
  return { collection, member, access, seatsLeft: left };
}

export async function readCollectionShelf(input: {
  id: number;
  userId: number;
  staff: boolean;
  /** Открыт ли человеку перевод по СБП. */
  sbp: boolean;
  botToken: string;
}): Promise<CollectionShelf | null> {
  const standing = await standingOf(input);
  if (!standing) return null;
  const { collection, member } = standing;
  const items: ItemRow[] = await db('collection_items').where('collection_id', collection.id);
  const forSale = standing.access === 'buy' || standing.access === 'soldOut';
  return {
    id: collection.id,
    studio: collection.studio,
    member,
    access: standing.access,
    price: forSale ? collection.priceStars : null,
    priceRub: forSale && input.sbp ? collection.priceRub : null,
    sbpUrl:
      standing.access === 'buy' && input.sbp && collection.priceRub
        ? await sbpLink({ botToken: input.botToken, collectionId: collection.id })
        : null,
    seatsLeft: forSale ? standing.seatsLeft : null,
    channelUrl: member ? groupMessageUrl(collection.chatId, '1') : null,
    entries: sortEntries(items).map((item) => ({
      month: item.period ? periodTitle(item.period) : null,
      year: item.period ? item.period.slice(0, 4) : null,
      pack: item.pack,
      cover: mediaUrl(item.cover),
      url: member ? groupMessageUrl(collection.chatId, String(item.message_id)) : null,
    })),
  };
}

export type DoorReply =
  | { status: 'ok'; url: string }
  | { status: 'no_collection' | 'no_access' | 'not_for_sale' | 'sold_out' | 'failed' };

/** Ключ в канал: одноразовая ссылка-заявка, которую бот одобрит только этому человеку. */
export async function enterCollection(input: {
  id: number;
  userId: number;
  staff: boolean;
  /** Открыт ли человеку перевод по СБП. */
  sbp: boolean;
  botToken: string;
}): Promise<DoorReply> {
  const standing = await standingOf(input);
  if (!standing) return { status: 'no_collection' };
  const { collection } = standing;
  if (standing.access === 'member') {
    const url = groupMessageUrl(collection.chatId, '1');
    return url ? { status: 'ok', url } : { status: 'failed' };
  }
  if (standing.access !== 'granted') return { status: 'no_access' };
  try {
    const link = await botCall<{ invite_link: string }>({
      botToken: input.botToken,
      method: 'createChatInviteLink',
      body: {
        chat_id: collection.chatId,
        name: collectionKeyName({ userId: input.userId, collectionId: collection.id }),
        creates_join_request: true,
      },
    });
    // Человек сейчас войдёт: следующий заход на экран должен спросить телеграм заново.
    memberCache.delete(`${collection.chatId}|${input.userId}`);
    return { status: 'ok', url: link.invite_link };
  } catch (err) {
    logger.error({ err, collectionId: collection.id }, 'collections: ключ не выдан');
    return { status: 'failed' };
  }
}

export async function buyCollection(input: {
  id: number;
  userId: number;
  staff: boolean;
  /** Открыт ли человеку перевод по СБП. */
  sbp: boolean;
  botToken: string;
}): Promise<DoorReply> {
  const standing = await standingOf(input);
  if (!standing) return { status: 'no_collection' };
  if (standing.access === 'soldOut') return { status: 'sold_out' };
  const price = standing.collection.priceStars;
  if (standing.access !== 'buy' || !price) return { status: 'not_for_sale' };
  try {
    const url = await createInvoiceLink({
      botToken: input.botToken,
      payload: { t: 'col', userId: input.userId, collectionId: standing.collection.id },
      priceStars: price,
      title: `Коллекция ${standing.collection.studio}`.slice(0, 32),
      description: 'Канал со всеми релизами студии. Доступ навсегда.',
    });
    return { status: 'ok', url };
  } catch (err) {
    logger.error({ err, collectionId: standing.collection.id }, 'collections: счёт не выписан');
    return { status: 'failed' };
  }
}

export type AskReply = { status: 'sent' | 'already' | 'no_collection' | 'no_access' | 'failed' };

const ASK_COOLDOWN_MS = 24 * 60 * 60 * 1000;
/** Кто о чём уже просил: одна просьба в сутки на человека и коллекцию, чтобы совет не засыпало. */
const askedAt = new Map<string, number>();

/**
 * Просьба впустить в закрытую коллекцию: уходит в чат совета, доступ выдают в админке.
 * Только для «closed»: продающуюся покупают, а в «granted» и «member» просить нечего.
 */
export async function askCollectionAccess(input: {
  id: number;
  userId: number;
  staff: boolean;
  sbp: boolean;
  botToken: string;
  who: { username?: string | null; firstName?: string | null; lastName?: string | null };
}): Promise<AskReply> {
  const standing = await standingOf(input);
  if (!standing) return { status: 'no_collection' };
  if (standing.access !== 'closed') return { status: 'no_access' };
  const key = `${input.userId}|${standing.collection.id}`;
  const last = askedAt.get(key);
  if (last && Date.now() - last < ASK_COOLDOWN_MS) return { status: 'already' };
  const chatId = featureConfig().adminNotificationsChat;
  if (!chatId) {
    logger.warn({ collectionId: standing.collection.id }, 'collections: просьбу некуда отнести');
    return { status: 'failed' };
  }
  const shown = escapeHtml(
    formatUserDisplay({
      id: input.userId,
      username: input.who.username ?? null,
      firstName: input.who.firstName ?? null,
      lastName: input.who.lastName ?? null,
    }),
  );
  const name = `<a href="tg://user?id=${input.userId}">${shown}</a>`;
  try {
    await botCall({
      botToken: input.botToken,
      method: 'sendMessage',
      body: {
        chat_id: chatId,
        parse_mode: 'HTML',
        text:
          `📜 ${name} просит впустить в закрытую коллекцию «${escapeHtml(standing.collection.studio)}».\n` +
          'Допуск выдаётся в админке, раздел «Коллекции».',
      },
    });
    askedAt.set(key, Date.now());
    return { status: 'sent' };
  } catch (err) {
    logger.error({ err, collectionId: standing.collection.id }, 'collections: просьба не отнесена');
    return { status: 'failed' };
  }
}
