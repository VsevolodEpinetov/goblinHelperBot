import { logger } from '../core/observability';
import { db } from '../db/client';

import { groupMessageUrl, periodTitle } from './data';

/**
 * Коллекции студий в мини-апке: каталог видят все свои, а ссылки на посты получает
 * только тот, кто уже состоит в канале коллекции. Сама мини-апка в канал не пускает:
 * коллекции закрытые, доступ выдаёт совет.
 */

export interface CollectionTile {
  id: number;
  studio: string;
  cover: string | null;
  releases: number;
  /** Годы первого и последнего релиза — подпись «2021–2026». */
  years: string | null;
}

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

export async function listCollectionTiles(): Promise<CollectionTile[]> {
  const collections: Array<{ id: number; studio: string }> = await db('collections')
    .where('listed', true)
    .whereNotNull('chat_id')
    .select('id', 'studio')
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
        cover: mediaUrl(latest?.cover ?? null),
        releases: own.length,
        years: yearsLabel(own.map((item) => item.period)),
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

export async function readCollectionShelf(input: {
  id: number;
  userId: number;
  botToken: string;
}): Promise<CollectionShelf | null> {
  const collection: { id: number; studio: string; chat_id: string } | undefined = await db(
    'collections',
  )
    .where({ id: input.id, listed: true })
    .whereNotNull('chat_id')
    .first('id', 'studio', 'chat_id');
  if (!collection) return null;
  const [items, member]: [ItemRow[], boolean] = await Promise.all([
    db('collection_items').where('collection_id', collection.id),
    isMember({ botToken: input.botToken, chatId: collection.chat_id, userId: input.userId }),
  ]);
  return {
    id: collection.id,
    studio: collection.studio,
    member,
    channelUrl: member ? groupMessageUrl(collection.chat_id, '1') : null,
    entries: sortEntries(items).map((item) => ({
      month: item.period ? periodTitle(item.period) : null,
      year: item.period ? item.period.slice(0, 4) : null,
      pack: item.pack,
      cover: mediaUrl(item.cover),
      url: member ? groupMessageUrl(collection.chat_id, String(item.message_id)) : null,
    })),
  };
}
