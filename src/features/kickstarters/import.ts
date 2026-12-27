import type { Context, MiddlewareFn } from 'telegraf';
import type { Message } from 'telegraf/types';
import { z } from 'zod';

import { logger } from '../../core/observability';
import { db } from '../../db/client';
import type { DbConn } from '../../db/client';

import { createKickstarter } from './repo';

/**
 * Silent kickstarter import from a trusted account (KS_IMPORTER_IDS).
 *
 * The account forwards a batch to the bot's DM: "#ksimport begin <key>", the documents and
 * one cover photo, then "#ksimport commit <key>" with a JSON card. The batch is the range of
 * message ids between begin and commit, so it does not depend on the order Telegraf handles
 * updates in. Nothing is posted to the group: the catalog gets its own announcement later.
 * Replies are protocol lines for the importer script, not texts for members.
 */

const COMMAND = /^#ksimport (begin|commit) ([\w.:-]{1,128})(?:\n([\s\S]*))?$/;

export type ImportCommand =
  | { kind: 'begin'; key: string }
  | { kind: 'commit'; key: string; card: ImportCard };

export const ImportCardSchema = z.object({
  name: z.string().trim().min(1).max(255),
  creator: z.string().trim().min(1).max(255).nullable().default(null),
  link: z.string().url().max(1000).nullable().default(null),
  cost: z.number().int().positive(),
  pledgeName: z.string().trim().min(1).max(255).nullable().default(null),
  pledgeCost: z.number().int().positive().nullable().default(null),
  files: z.number().int().min(1),
  photos: z.number().int().min(0).max(1),
  source: z.record(z.string(), z.unknown()).nullable().default(null),
});

export type ImportCard = z.infer<typeof ImportCardSchema>;

export class ImportCommandError extends Error {}

/** null — not an import command; throws ImportCommandError on a malformed one. */
export function parseImportCommand(text: string): ImportCommand | null {
  if (!text.startsWith('#ksimport ')) return null;
  const match = COMMAND.exec(text.trim());
  if (!match) throw new ImportCommandError('bad command');
  const [, kind, key = '', body] = match;
  if (kind === 'begin') return { kind: 'begin', key };
  let json: unknown;
  try {
    json = JSON.parse(body ?? '');
  } catch {
    throw new ImportCommandError('commit body is not JSON');
  }
  const parsed = ImportCardSchema.safeParse(json);
  if (!parsed.success) {
    const where = parsed.error.issues.map((issue) => issue.path.join('.') || 'card').join(',');
    throw new ImportCommandError(`bad card: ${where}`);
  }
  return { kind: 'commit', key, card: parsed.data };
}

interface ImportItem {
  kind: 'document' | 'photo';
  fileId: string;
  fileUniqueId: string;
  fileName: string | null;
  fileSize: number | null;
}

export function itemFromMessage(message: Message): ImportItem | null {
  if ('document' in message && message.document) {
    const { document } = message;
    return {
      kind: 'document',
      fileId: document.file_id,
      fileUniqueId: document.file_unique_id,
      fileName: document.file_name ?? null,
      fileSize: document.file_size ?? null,
    };
  }
  const largest = 'photo' in message ? message.photo?.at(-1) : undefined;
  if (largest) {
    return {
      kind: 'photo',
      fileId: largest.file_id,
      fileUniqueId: largest.file_unique_id,
      fileName: null,
      fileSize: largest.file_size ?? null,
    };
  }
  return null;
}

export function byFileName(left: string | null, right: string | null): number {
  return (left ?? '').localeCompare(right ?? '', 'en', { numeric: true });
}

async function hasOpenImport(conn: DbConn, importerId: number): Promise<boolean> {
  const row = await conn('kickstarter_imports')
    .where({ importer_id: importerId })
    .whereNull('committed_at')
    .first('id');
  return !!row;
}

async function begin(importerId: number, key: string, messageId: number): Promise<string> {
  const existing = await db('kickstarter_imports').where({ import_key: key }).first();
  if (existing?.committed_at) return `#ksimport exists ${key} ${existing.kickstarter_id}`;
  if (existing) {
    await db('kickstarter_imports')
      .where({ id: existing.id })
      .update({ importer_id: importerId, begin_message_id: messageId });
  } else {
    await db('kickstarter_imports').insert({
      import_key: key,
      importer_id: importerId,
      begin_message_id: messageId,
    });
  }
  return `#ksimport begun ${key}`;
}

async function commit(
  importerId: number,
  command: { key: string; card: ImportCard },
  commitMessageId: number,
): Promise<string> {
  const { key, card } = command;
  return db.transaction(async (trx) => {
    const batch = await trx('kickstarter_imports').where({ import_key: key }).forUpdate().first();
    if (!batch) return `#ksimport error ${key} no begin`;
    if (batch.committed_at) return `#ksimport exists ${key} ${batch.kickstarter_id}`;
    if (Number(batch.importer_id) !== importerId) return `#ksimport error ${key} other importer`;

    const items: Array<{ kind: string; file_id: string; file_name: string | null }> = await trx(
      'kickstarter_import_items',
    )
      .where({ importer_id: importerId })
      .where('message_id', '>', batch.begin_message_id)
      .where('message_id', '<', commitMessageId)
      .orderBy('message_id', 'asc')
      .select('kind', 'file_id', 'file_name');
    // Telegram delivers a forwarded batch in the source chat's order, so archive parts can
    // arrive as .002 before .001; the card lists them by name.
    const files = items
      .filter((item) => item.kind === 'document')
      .sort((left, right) => byFileName(left.file_name, right.file_name))
      .map((item) => item.file_id);
    const photos = items.filter((item) => item.kind === 'photo').map((item) => item.file_id);
    if (files.length !== card.files || photos.length !== card.photos) {
      return `#ksimport pending ${key} files=${files.length}/${card.files} photos=${photos.length}/${card.photos}`;
    }

    const kickstarterId = await createKickstarter(trx, {
      name: card.name,
      creator: card.creator,
      cost: card.cost,
      pledgeName: card.pledgeName,
      pledgeCost: card.pledgeCost,
      link: card.link,
      photoFileIds: photos,
      fileFileIds: files,
    });
    await trx('kickstarter_imports')
      .where({ id: batch.id })
      .update({
        kickstarter_id: kickstarterId,
        source: card.source === null ? null : JSON.stringify(card.source),
        committed_at: trx.fn.now(),
      });
    return `#ksimport ok ${key} ${kickstarterId}`;
  });
}

async function handle(
  ctx: Context,
  importerId: number,
  message: Message,
): Promise<'consumed' | 'pass'> {
  const text = 'text' in message ? message.text : undefined;
  if (text !== undefined) {
    let command: ImportCommand | null;
    try {
      command = parseImportCommand(text);
    } catch (err) {
      await ctx.reply(`#ksimport error ${(err as Error).message}`);
      return 'consumed';
    }
    if (!command) return 'pass';
    const reply =
      command.kind === 'begin'
        ? await begin(importerId, command.key, message.message_id)
        : await commit(importerId, command, message.message_id);
    await ctx.reply(reply);
    return 'consumed';
  }

  const item = itemFromMessage(message);
  if (!item || !(await hasOpenImport(db, importerId))) return 'pass';
  await db('kickstarter_import_items')
    .insert({
      importer_id: importerId,
      message_id: message.message_id,
      kind: item.kind,
      file_id: item.fileId,
      file_unique_id: item.fileUniqueId,
      file_name: item.fileName,
      file_size: item.fileSize,
    })
    .onConflict(['importer_id', 'message_id'])
    .ignore();
  return 'consumed';
}

/** Runs before sessions and scenes, so an importer's batch never reaches a wizard. */
export function createKickstarterImportMiddleware(
  importerIds: readonly number[],
): MiddlewareFn<Context> {
  const allowed = new Set(importerIds);
  return async (ctx, next) => {
    const message = ctx.message;
    if (!message || ctx.chat?.type !== 'private' || !ctx.from || !allowed.has(ctx.from.id)) {
      return next();
    }
    try {
      if ((await handle(ctx, ctx.from.id, message)) === 'consumed') return;
    } catch (err) {
      logger.error({ err, importerId: ctx.from.id }, 'kickstarter import failed');
      await ctx.reply('#ksimport error internal').catch(() => undefined);
      return;
    }
    return next();
  };
}
