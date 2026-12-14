/**
 * Доступ в коллекции студий: кто вправе войти в канал и можно ли сейчас продать место.
 * Этим пользуются бот (оплата и заявки в канал), мини-апка (вход и покупка) и админка.
 */

import { db, type DbConn } from '../../db/client';

/** Имя ключа в канал: по нему совет видит в телеграме, чья это ссылка. */
export const collectionKeyName = (input: { userId: number; collectionId: number }): string =>
  `u${input.userId}_col${input.collectionId}`;

export type AccessSource = 'stars' | 'sbp' | 'council';

export interface SaleCollection {
  id: number;
  studio: string;
  chatId: string | null;
  priceStars: number | null;
  /** Цена в рублях для перевода по СБП; пусто — только звёзды. */
  priceRub: number | null;
  seatLimit: number | null;
  listed: boolean;
}

interface SaleRow {
  id: number;
  studio: string;
  chat_id: string | null;
  price_stars: number | null;
  price_rub: number | null;
  seat_limit: number | null;
  listed: boolean;
}

const SALE_COLUMNS = [
  'id',
  'studio',
  'chat_id',
  'price_stars',
  'price_rub',
  'seat_limit',
  'listed',
] as const;

function toSale(row: SaleRow): SaleCollection {
  return {
    id: row.id,
    studio: row.studio,
    chatId: row.chat_id,
    priceStars: row.price_stars,
    priceRub: row.price_rub,
    seatLimit: row.seat_limit,
    listed: row.listed,
  };
}

export async function findSaleCollection(
  conn: DbConn,
  collectionId: number,
): Promise<SaleCollection | null> {
  const row: SaleRow | undefined = await conn('collections')
    .where('id', collectionId)
    .first(...SALE_COLUMNS);
  return row ? toSale(row) : null;
}

export async function findCollectionByChatId(chatId: string): Promise<SaleCollection | null> {
  const row: SaleRow | undefined = await db('collections')
    .where('chat_id', chatId)
    .first(...SALE_COLUMNS);
  return row ? toSale(row) : null;
}

export async function hasCollectionAccess(
  conn: DbConn,
  input: { userId: number; collectionId: number },
): Promise<boolean> {
  const row = await conn('collection_access')
    .where({ user_id: input.userId, collection_id: input.collectionId })
    .first('id');
  return Boolean(row);
}

/** Записать право войти. Повторная запись ничего не меняет: первое основание остаётся. */
export async function grantCollectionAccess(
  conn: DbConn,
  input: {
    userId: number;
    collectionId: number;
    source: AccessSource;
    paymentId?: number;
    grantedBy?: number;
  },
): Promise<void> {
  await conn('collection_access')
    .insert({
      collection_id: input.collectionId,
      user_id: input.userId,
      source: input.source,
      payment_id: input.paymentId ?? null,
      granted_by: input.grantedBy ?? null,
    })
    .onConflict(['collection_id', 'user_id'])
    .ignore();
}

export async function markCollectionJoined(input: {
  userId: number;
  collectionId: number;
}): Promise<void> {
  await db('collection_access')
    .where({ user_id: input.userId, collection_id: input.collectionId })
    .whereNull('joined_at')
    .update({ joined_at: db.fn.now() });
}

/** Сколько человек получили право войти, но в канал ещё не зашли: их места уже заняты. */
export async function countPendingSeats(conn: DbConn, collectionId: number): Promise<number> {
  const rows = await conn('collection_access')
    .where('collection_id', collectionId)
    .whereNull('joined_at')
    .count<{ count: string }[]>('* as count');
  return Number(rows[0]?.count ?? 0);
}

/**
 * Свободные места: потолок минус участники канала и те, кто ещё идёт. Без потолка — null.
 * Участников канала считает телеграм, поэтому число приходит снаружи.
 */
export function seatsLeft(input: {
  seatLimit: number | null;
  members: number;
  pending: number;
}): number | null {
  if (input.seatLimit === null) return null;
  return Math.max(0, input.seatLimit - input.members - input.pending);
}

export type SaleRefusal = 'not_for_sale' | 'already_owned' | 'sold_out';

/** Почему место продать нельзя; null — можно. Одна проверка для счёта, предоплаты и оплаты. */
export function saleRefusal(input: {
  collection: SaleCollection | null;
  /** Цена тем способом, которым человек платит: звёзды или рубли. */
  price: number | null;
  owned: boolean;
  left: number | null;
}): SaleRefusal | null {
  const { collection } = input;
  if (!collection?.chatId || !collection.listed || !input.price) return 'not_for_sale';
  if (input.owned) return 'already_owned';
  if (input.left !== null && input.left <= 0) return 'sold_out';
  return null;
}
