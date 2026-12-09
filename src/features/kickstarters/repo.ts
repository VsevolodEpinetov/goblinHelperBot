import type { DbConn } from '../../db/client';

export interface KickstarterRow {
  id: number;
  name: string;
  creator: string | null;
  cost: number;
  pledgeName: string | null;
  pledgeCost: number | null;
  link: string | null;
  createdAt: Date;
}

export interface KickstarterAsset {
  ord: number;
  fileId: string;
}

function rowToKickstarter(row: Record<string, unknown> | undefined): KickstarterRow | undefined {
  if (!row) return undefined;
  return {
    // int8 ids come back as strings from node-postgres — coerce to the number contract.
    id: Number(row.id),
    name: row.name as string,
    creator: (row.creator as string | null) ?? null,
    cost: Number(row.cost),
    pledgeName: (row.pledge_name as string | null) ?? null,
    pledgeCost: row.pledge_cost == null ? null : Number(row.pledge_cost),
    link: (row.link as string | null) ?? null,
    createdAt: row.created_at as Date,
  };
}

export async function listKickstarters(
  conn: DbConn,
  opts: { limit?: number; offset?: number; excludeIds?: readonly number[] } = {},
): Promise<KickstarterRow[]> {
  const q = conn('kickstarters').orderBy('created_at', 'desc');
  if (opts.excludeIds && opts.excludeIds.length > 0) q.whereNotIn('id', [...opts.excludeIds]);
  if (opts.limit !== undefined) q.limit(opts.limit);
  if (opts.offset !== undefined) q.offset(opts.offset);
  const rows = await q;
  return rows.map(rowToKickstarter) as KickstarterRow[];
}

/** Case-insensitive name search (LIKE wildcards in the query are escaped). */
export async function searchKickstarters(
  conn: DbConn,
  query: string,
  limit = 20,
): Promise<KickstarterRow[]> {
  const safe = query.replace(/[\\%_]/g, (c) => `\\${c}`);
  const rows = await conn('kickstarters')
    .where('name', 'ilike', `%${safe}%`)
    .orderBy('created_at', 'desc')
    .limit(limit);
  return rows.map(rowToKickstarter) as KickstarterRow[];
}

export async function getKickstarterById(
  conn: DbConn,
  id: number,
): Promise<KickstarterRow | undefined> {
  const row = await conn('kickstarters').where('id', id).first();
  return rowToKickstarter(row);
}

export async function getKickstarterPhotos(
  conn: DbConn,
  kickstarterId: number,
): Promise<KickstarterAsset[]> {
  const rows = await conn('kickstarter_photos')
    .where('kickstarter_id', kickstarterId)
    .orderBy('ord', 'asc');
  return rows.map((r: { ord: number; file_id: string }) => ({ ord: r.ord, fileId: r.file_id }));
}

/**
 * Replace the kickstarter's card photo. The card and the group promo carry
 * exactly ONE photo (a media group can't hold the buy button — see the add
 * wizard's photo step), so this wipes whatever was there, including the several
 * photos a legacy row may still carry, and leaves a single row at ord 1.
 *
 * Two statements, so callers pass a transaction — otherwise a concurrent reader
 * could catch the card with no photo at all.
 */
export async function replaceKickstarterPhoto(
  conn: DbConn,
  kickstarterId: number,
  fileId: string,
): Promise<void> {
  await conn('kickstarter_photos').where('kickstarter_id', kickstarterId).delete();
  await conn('kickstarter_photos').insert({
    kickstarter_id: kickstarterId,
    ord: 1,
    file_id: fileId,
  });
}

export async function getKickstarterFiles(
  conn: DbConn,
  kickstarterId: number,
): Promise<KickstarterAsset[]> {
  const rows = await conn('kickstarter_files')
    .where('kickstarter_id', kickstarterId)
    .orderBy('ord', 'asc');
  return rows.map((r: { ord: number; file_id: string }) => ({ ord: r.ord, fileId: r.file_id }));
}

export interface CreateKickstarterInput {
  name: string;
  creator: string | null;
  cost: number;
  pledgeName: string | null;
  pledgeCost: number | null;
  link: string | null;
  photoFileIds: string[];
  fileFileIds: string[];
}

/** Create kickstarter + its photos and files. Returns the new id. */
export async function createKickstarter(
  conn: DbConn,
  input: CreateKickstarterInput,
): Promise<number> {
  const [row] = await conn('kickstarters')
    .insert({
      name: input.name,
      creator: input.creator,
      cost: input.cost,
      pledge_name: input.pledgeName,
      pledge_cost: input.pledgeCost,
      link: input.link,
    })
    .returning('id');
  const id = Number(row.id);

  if (input.photoFileIds.length > 0) {
    await conn('kickstarter_photos').insert(
      input.photoFileIds.map((fileId, idx) => ({
        kickstarter_id: id,
        ord: idx + 1,
        file_id: fileId,
      })),
    );
  }
  if (input.fileFileIds.length > 0) {
    await conn('kickstarter_files').insert(
      input.fileFileIds.map((fileId, idx) => ({
        kickstarter_id: id,
        ord: idx + 1,
        file_id: fileId,
      })),
    );
  }
  return id;
}

/** Allowed field updates (whitelist to prevent SQL-via-column-name shenanigans). */
export type EditableField = 'name' | 'creator' | 'cost' | 'pledge_name' | 'pledge_cost' | 'link';

const EDITABLE_FIELDS: ReadonlySet<EditableField> = new Set([
  'name',
  'creator',
  'cost',
  'pledge_name',
  'pledge_cost',
  'link',
]);

export async function updateKickstarterField(
  conn: DbConn,
  id: number,
  field: EditableField,
  value: string | number | null,
): Promise<void> {
  if (!EDITABLE_FIELDS.has(field)) throw new Error(`Field "${field}" is not editable`);
  await conn('kickstarters')
    .where('id', id)
    .update({ [field]: value });
}

export async function hasUserPurchased(
  conn: DbConn,
  userId: number,
  kickstarterId: number,
): Promise<boolean> {
  const row = await conn('user_kickstarters')
    .where({ user_id: userId, kickstarter_id: kickstarterId })
    .first();
  return !!row;
}

/** Insert into user_kickstarters; returns true on insert, false if user already had it. */
export async function recordPurchase(
  conn: DbConn,
  userId: number,
  kickstarterId: number,
): Promise<boolean> {
  try {
    await conn('user_kickstarters').insert({ user_id: userId, kickstarter_id: kickstarterId });
    return true;
  } catch (err) {
    if ((err as { code?: string }).code === '23505') return false;
    throw err;
  }
}

export async function listUserKickstarters(
  conn: DbConn,
  userId: number,
): Promise<KickstarterRow[]> {
  const rows = await conn('kickstarters as k')
    .innerJoin('user_kickstarters as uk', 'uk.kickstarter_id', 'k.id')
    .where('uk.user_id', userId)
    .orderBy('k.created_at', 'desc')
    .select('k.*');
  return rows.map(rowToKickstarter) as KickstarterRow[];
}
