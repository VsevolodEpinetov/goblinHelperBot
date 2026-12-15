import { z } from 'zod';

import { db } from '../db/client';
import { recordAudit } from '../features/audit';

import { COLLECTION_STATUSES, fillsInOrder, readCollection } from './collections';

/**
 * Вход агента пайплайна в учёт коллекций. Агент читает каналы под аккаунтом Гоблин Шефа
 * и копирует в них релизы, а сюда приносит результат:
 *
 *   ssh <сервер> 'docker exec -i <контейнер> node dist/admin/collections-cli.js --state'
 *   … --sync  < json   каналы, их посты и новые задачи автопополнения
 *   … --fills < json   чем кончилось копирование месяцев
 *   … --build < json   чем кончилась сборка новой коллекции
 *
 * Учёт (статус, архивариус, имена) ведёт совет в админке: после первого заведения
 * коллекции `--sync` эти поля не трогает.
 */

const PERIOD = z.string().regex(/^\d{4}_(0[1-9]|1[0-2])$/);
const CHAT = z.string().regex(/^-100\d+$/);
const MEDIA = z.string().regex(/^[0-9a-f]{16}\.(webp|jpg)$/);

export const SyncInput = z.object({
  collections: z
    .array(
      z.object({
        studio: z.string().trim().min(1).max(200),
        title: z.string().max(255).nullish(),
        chatId: CHAT.nullish(),
        subscribers: z.number().int().nonnegative().nullish(),
        lairRole: z.enum(['creator', 'admin', 'member', 'none']).default('none'),
        canPost: z.boolean().default(false),
        lairNames: z.array(z.string().max(200)).max(50).default([]),
        /** Только для первого заведения: что стояло в листе «Полные коллекции». */
        status: z.enum(COLLECTION_STATUSES).optional(),
        archivist: z.string().max(100).nullish(),
        scanned: z.boolean().default(false),
        /** Месяцы, в которые студия есть в источниках; нет поля — прежний список не трогаем. */
        sourcePeriods: z.array(PERIOD).max(600).optional(),
      }),
    )
    .default([]),
  items: z
    .array(
      z.object({
        /** Чей пост: либо канал из этой же пачки, либо id коллекции. */
        chatId: CHAT.optional(),
        collectionId: z.number().int().positive().optional(),
        period: PERIOD.nullable(),
        pack: z.string().max(255).nullable(),
        messageId: z.number().int().positive(),
        cover: MEDIA.nullable(),
        publishedAt: z.string().datetime(),
      }),
    )
    .default([]),
  fills: z
    .array(z.object({ collectionId: z.number().int().positive(), period: PERIOD }))
    .default([]),
});
export type SyncInputT = z.infer<typeof SyncInput>;

export const FillResults = z.array(
  z.object({
    id: z.number().int().positive(),
    status: z.enum(['copying', 'done', 'failed']),
    note: z.string().max(250).nullish(),
  }),
);

export const BuildResult = z.object({
  id: z.number().int().positive(),
  status: z.enum(['building', 'done', 'failed']),
  note: z.string().max(250).nullish(),
  chatId: CHAT.optional(),
  title: z.string().max(255).optional(),
  lairNames: z.array(z.string().max(200)).max(50).optional(),
});

interface CollectionRow {
  id: number;
  studio: string;
  aliases: string[];
  lair_names: string[];
  title: string | null;
  chat_id: string | null;
  status: string;
  can_post: boolean;
  auto_fill: boolean;
  auto_since: Date | null;
  build_status: string | null;
}

/** Всё, что агенту нужно для прохода: коллекции, релизы логова и открытые задачи. */
export async function readState(): Promise<unknown> {
  const [collections, items, fills, skips, releases] = await Promise.all([
    db('collections').orderBy('id') as Promise<CollectionRow[]>,
    db('collection_items').select('collection_id', 'period', 'message_id') as Promise<
      Array<{ collection_id: number; period: string | null; message_id: number }>
    >,
    db('collection_fills').select('id', 'collection_id', 'period', 'status', 'source'),
    db('collection_skips').select('collection_id', 'period') as Promise<
      Array<{ collection_id: number; period: string }>
    >,
    db('releases').select(
      'id',
      'period',
      'studio',
      'tier',
      'chat_id',
      'message_id',
      'plus_chat_id',
      'plus_message_id',
      'published_at',
    ),
  ]);
  return {
    collections: collections.map((row) => {
      const own = items.filter((item) => item.collection_id === row.id);
      return {
        id: row.id,
        studio: row.studio,
        aliases: row.aliases,
        lairNames: row.lair_names,
        title: row.title,
        chatId: row.chat_id,
        status: row.status,
        canPost: row.can_post,
        autoFill: row.auto_fill,
        autoSince: row.auto_since ? new Date(row.auto_since).toISOString() : null,
        buildStatus: row.build_status,
        lastMessageId: own.reduce((max, item) => Math.max(max, item.message_id), 0),
        periods: [...new Set(own.map((item) => item.period).filter(Boolean))],
        /** Месяцы с пометкой «релиза не было»: порядок докладки их не ждёт. */
        skips: skips.filter((skip) => skip.collection_id === row.id).map((skip) => skip.period),
      };
    }),
    fills,
    releases,
  };
}

export async function syncCollections(
  input: SyncInputT,
): Promise<{ added: number; updated: number; items: number; fills: number }> {
  let added = 0;
  let updated = 0;
  const idByChat = new Map<string, number>();
  for (const entry of input.collections) {
    const existing: CollectionRow | undefined =
      (entry.chatId ? await db('collections').where('chat_id', entry.chatId).first() : undefined) ??
      (await db('collections').whereRaw('lower(studio) = ?', [entry.studio.toLowerCase()]).first());
    const live = {
      title: entry.title ?? null,
      subscribers: entry.subscribers ?? null,
      lair_role: entry.lairRole,
      can_post: entry.canPost,
      lair_names: JSON.stringify(entry.lairNames),
      ...(entry.scanned ? { scanned_at: db.fn.now() } : {}),
      ...(entry.sourcePeriods
        ? {
            source_periods: JSON.stringify([...new Set(entry.sourcePeriods)].sort()),
            sources_checked_at: db.fn.now(),
          }
        : {}),
    };
    if (existing) {
      await db('collections')
        .where('id', existing.id)
        .update({
          ...live,
          title: live.title ?? existing.title,
          chat_id: existing.chat_id ?? entry.chatId ?? null,
          updated_at: db.fn.now(),
        });
      if (entry.chatId) idByChat.set(entry.chatId, existing.id);
      updated += 1;
      continue;
    }
    const status = entry.status ?? (entry.chatId ? 'kept' : 'taken');
    const auto = status === 'kept' && entry.canPost;
    const [created] = await db('collections')
      .insert({
        ...live,
        studio: entry.studio,
        chat_id: entry.chatId ?? null,
        status,
        archivist: entry.archivist ?? null,
        auto_fill: auto,
        auto_since: auto ? db.fn.now() : null,
      })
      .returning('id');
    const id = Number(typeof created === 'object' ? created.id : created);
    if (entry.chatId) idByChat.set(entry.chatId, id);
    added += 1;
  }

  const rows = input.items.flatMap((item) => {
    const collectionId = item.collectionId ?? (item.chatId ? idByChat.get(item.chatId) : undefined);
    return collectionId === undefined
      ? []
      : [
          {
            collection_id: collectionId,
            period: item.period,
            pack: item.pack,
            message_id: item.messageId,
            cover: item.cover,
            published_at: new Date(item.publishedAt),
          },
        ];
  });
  for (let offset = 0; offset < rows.length; offset += 500) {
    await db('collection_items')
      .insert(rows.slice(offset, offset + 500))
      .onConflict(['collection_id', 'message_id'])
      .merge({
        period: db.raw('excluded.period'),
        pack: db.raw('excluded.pack'),
        cover: db.raw('coalesce(excluded.cover, collection_items.cover)'),
      });
  }

  // Новый месяц тянет за собой месяцы логова перед ним: в коллекцию они идут только подряд.
  const asked = new Map<number, string[]>();
  for (const fill of input.fills) {
    asked.set(fill.collectionId, [...(asked.get(fill.collectionId) ?? []), fill.period]);
  }
  let fills = 0;
  for (const [collectionId, periods] of asked) {
    const card = await readCollection(collectionId);
    if (!card) continue;
    for (const period of fillsInOrder({ card, periods })) {
      const inserted = await db('collection_fills')
        .insert({ collection_id: collectionId, period, status: 'queued', source: 'auto' })
        .onConflict(['collection_id', 'period'])
        .ignore()
        .returning('id');
      fills += inserted.length;
    }
  }
  return { added, updated, items: rows.length, fills };
}

const studioOf = async (id: number): Promise<string | null> =>
  (await db('collections').where('id', id).first('studio'))?.studio ?? null;

export async function recordFills(results: z.infer<typeof FillResults>): Promise<number> {
  for (const result of results) {
    const fill = await db('collection_fills').where('id', result.id).first();
    if (!fill) continue;
    await db('collection_fills')
      .where('id', result.id)
      .update({ status: result.status, note: result.note ?? null, updated_at: db.fn.now() });
    if (result.status === 'copying') continue;
    await recordAudit({
      actorId: null,
      kind: 'collections',
      action: result.status === 'done' ? 'collection.filled' : 'collection.fill_failed',
      target: { type: 'collection', id: fill.collection_id },
      detail: {
        studio: await studioOf(fill.collection_id),
        period: fill.period,
        note: result.note ?? null,
      },
    });
  }
  return results.length;
}

export async function recordBuild(result: z.infer<typeof BuildResult>): Promise<string> {
  const row = await db('collections').where('id', result.id).first();
  if (!row) throw new Error(`коллекции ${result.id} нет`);
  if (result.status !== 'done') {
    await db('collections')
      .where('id', result.id)
      .update({
        build_status: result.status,
        build_note: result.note ?? null,
        updated_at: db.fn.now(),
      });
    return `build ${result.status}`;
  }
  if (!result.chatId) throw new Error('у собранной коллекции нет chatId');
  await db('collections')
    .where('id', result.id)
    .update({
      chat_id: result.chatId,
      title: result.title ?? row.studio,
      status: 'kept',
      lair_role: 'creator',
      can_post: true,
      auto_fill: true,
      auto_since: db.fn.now(),
      build_status: 'done',
      build_note: null,
      ...(result.lairNames ? { lair_names: JSON.stringify(result.lairNames) } : {}),
      updated_at: db.fn.now(),
    });
  // Канал пуст: в очередь уходят все месяцы студии, которые есть в логове.
  const card = await readCollection(result.id);
  const periods = (card?.months ?? []).filter((month) => month.lair).map((month) => month.period);
  if (periods.length > 0) {
    await db('collection_fills')
      .insert(
        periods.map((period) => ({
          collection_id: result.id,
          period,
          status: 'queued',
          source: 'build',
        })),
      )
      .onConflict(['collection_id', 'period'])
      .ignore();
  }
  await recordAudit({
    actorId: null,
    kind: 'collections',
    action: 'collection.built',
    target: { type: 'collection', id: result.id },
    detail: { studio: row.studio, months: periods.length },
  });
  return `build done, queued ${periods.length}`;
}

function readStdin(): Promise<string> {
  return new Promise((resolve, reject) => {
    let text = '';
    process.stdin.setEncoding('utf8');
    process.stdin.on('data', (chunk) => (text += chunk));
    process.stdin.on('end', () => resolve(text));
    process.stdin.on('error', reject);
  });
}

async function main(): Promise<string> {
  if (process.argv.includes('--state')) return JSON.stringify(await readState());
  const payload: unknown = JSON.parse(await readStdin());
  if (process.argv.includes('--sync')) {
    const result = await syncCollections(SyncInput.parse(payload));
    return `synced: added ${result.added}, updated ${result.updated}, items ${result.items}, fills ${result.fills}`;
  }
  if (process.argv.includes('--fills')) {
    return `fills ${await recordFills(FillResults.parse(payload))}`;
  }
  if (process.argv.includes('--build')) return recordBuild(BuildResult.parse(payload));
  throw new Error('нужен режим: --state, --sync, --fills или --build');
}

if (require.main === module) {
  main()
    .then(async (reply) => {
      await db.destroy();
      // Ответ --state занимает мегабайты: выходим только после того, как он ушёл в трубу.
      process.stdout.write(reply + '\n', () => process.exit(0));
    })
    .catch(async (err: unknown) => {
      console.error(err instanceof Error ? err.message : err);
      await db.destroy();
      process.exit(1);
    });
}
