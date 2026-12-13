import { z } from 'zod';

import { db } from '../db/client';

/**
 * Запись залитого релиза в базу. Зовёт пайплайн заливки после отправки в канал:
 *
 *   ssh <сервер> 'docker exec -i <контейнер> node dist/web/record-release.js' < release.json
 *
 * Картинки к этому моменту уже лежат в каталоге медиа, здесь только их имена.
 * Повторная запись того же релиза (период + студия) обновляет его и заменяет
 * превью целиком — пайплайн можно перезапускать без дублей. Обложку, которую
 * совет заменил из админки (`cover_manual`), повторная запись не трогает.
 *
 * Кадры для выбора обложки (`frames`) заменяются, только если пришли: повторная
 * запись из уже вычищенного стейджинга не должна стереть то, что лежит в базе.
 *
 *   ... record-release.js --missing   релизы без ссылки на пост (JSON в stdout)
 *   ... record-release.js --link      [{ period, studio, chatId, messageId, tier? }] из stdin:
 *                                     проставить пост, больше ничего не трогая
 *   ... record-release.js --index     [{ period, studio, pack, cover, publishedAt, regular, plus }]
 *                                     из stdin: указатель по истории каналов. Новые релизы
 *                                     добавляет, у записанных дополняет только пустое
 *
 * Уровень (`tier`) говорит, куда ушёл пост: в обычный канал или в расширенную группу.
 * Релиз, записанный только из расширенной, виден в Логове как релиз расширенного уровня;
 * запись того же релиза из обычного канала делает его общим.
 */

const MEDIA_NAME = /^[0-9a-f]{16}\.webp$/;

export const ReleaseInput = z.object({
  period: z.string().regex(/^\d{4}_\d{2}$/),
  studio: z.string().min(1).max(255),
  pack: z.string().max(255).nullable().default(null),
  cover: z.string().regex(MEDIA_NAME).nullable().default(null),
  models: z.number().int().min(0),
  tier: z.enum(['regular', 'plus']).default('regular'),
  chatId: z.string().nullable().default(null),
  messageId: z.string().nullable().default(null),
  publishedAt: z.string().datetime().optional(),
  previews: z
    .array(z.object({ name: z.string().min(1).max(255), image: z.string().regex(MEDIA_NAME) }))
    .max(60),
  frames: z
    .array(z.object({ image: z.string().regex(MEDIA_NAME) }))
    .max(40)
    .default([]),
});

export type ReleaseInputT = z.infer<typeof ReleaseInput>;

export async function recordRelease(input: ReleaseInputT): Promise<number> {
  return db.transaction(async (trx) => {
    const fields = {
      pack: input.pack,
      cover: input.cover,
      models: input.models,
      ...(input.tier === 'plus'
        ? { plus_chat_id: input.chatId, plus_message_id: input.messageId }
        : { chat_id: input.chatId, message_id: input.messageId }),
      updated_at: trx.fn.now(),
      ...(input.publishedAt ? { published_at: input.publishedAt } : {}),
    };
    const [row] = await trx('releases')
      .insert({ period: input.period, studio: input.studio, tier: input.tier, ...fields })
      .onConflict(['period', 'studio'])
      .merge({
        ...fields,
        tier: trx.raw("case when excluded.tier = 'regular' then 'regular' else releases.tier end"),
        cover: trx.raw(
          'case when releases.cover_manual then releases.cover else excluded.cover end',
        ),
      })
      .returning('id');
    const releaseId = Number(row.id);

    await trx('release_previews').where('release_id', releaseId).delete();
    if (input.previews.length > 0) {
      await trx('release_previews').insert(
        input.previews.map((preview, order) => ({
          release_id: releaseId,
          name: preview.name,
          image: preview.image,
          ord: order,
        })),
      );
    }
    if (input.frames.length > 0) {
      await trx('release_frames').where('release_id', releaseId).delete();
      await trx('release_frames').insert(
        input.frames.map((frame, order) => ({
          release_id: releaseId,
          image: frame.image,
          ord: order,
        })),
      );
    }
    return releaseId;
  });
}

export const ReleaseLink = z.object({
  period: z.string().regex(/^\d{4}_\d{2}$/),
  studio: z.string().min(1).max(255),
  chatId: z.string().regex(/^-100\d+$/),
  messageId: z.string().regex(/^\d+$/),
  tier: z.enum(['regular', 'plus']).default('regular'),
});

export async function linkReleases(links: Array<z.infer<typeof ReleaseLink>>): Promise<number> {
  let updated = 0;
  for (const link of links) {
    updated += await db('releases')
      .where({ period: link.period, studio: link.studio })
      .update({
        ...(link.tier === 'plus'
          ? { plus_chat_id: link.chatId, plus_message_id: link.messageId }
          : { chat_id: link.chatId, message_id: link.messageId }),
        updated_at: db.fn.now(),
      });
  }
  return updated;
}

const Post = z.object({
  chatId: z.string().regex(/^-100\d+$/),
  messageId: z.string().regex(/^\d+$/),
});

export const IndexEntry = z
  .object({
    period: z.string().regex(/^\d{4}_\d{2}$/),
    studio: z.string().min(1).max(255),
    pack: z.string().max(255).nullable().default(null),
    cover: z.string().regex(MEDIA_NAME).nullable().default(null),
    publishedAt: z.string().datetime(),
    regular: Post.nullable().default(null),
    plus: Post.nullable().default(null),
  })
  .refine((entry) => entry.regular !== null || entry.plus !== null, 'release without a post');

interface IndexedRow {
  id: number;
  tier: string;
  pack: string | null;
  cover: string | null;
  chat_id: string | null;
  message_id: string | null;
  plus_chat_id: string | null;
  plus_message_id: string | null;
}

/**
 * Указатель по истории каналов. Записанное пайплайном главнее: у существующего
 * релиза заполняется только пустое, превью и счёт моделей не трогаются.
 */
export async function indexReleases(
  entries: Array<z.infer<typeof IndexEntry>>,
): Promise<{ added: number; updated: number }> {
  let added = 0;
  let updated = 0;
  await db.transaction(async (trx) => {
    for (const entry of entries) {
      const key = { period: entry.period, studio: entry.studio };
      const existing: IndexedRow | undefined = await trx('releases').where(key).first();
      if (!existing) {
        await trx('releases').insert({
          ...key,
          tier: entry.regular ? 'regular' : 'plus',
          pack: entry.pack,
          cover: entry.cover,
          models: 0,
          chat_id: entry.regular?.chatId ?? null,
          message_id: entry.regular?.messageId ?? null,
          plus_chat_id: entry.plus?.chatId ?? null,
          plus_message_id: entry.plus?.messageId ?? null,
          published_at: entry.publishedAt,
        });
        added += 1;
        continue;
      }
      const regularKnown = existing.message_id !== null;
      const plusKnown = existing.plus_message_id !== null;
      await trx('releases')
        .where('id', existing.id)
        .update({
          tier: existing.tier === 'regular' || entry.regular ? 'regular' : 'plus',
          pack: existing.pack ?? entry.pack,
          cover: existing.cover ?? entry.cover,
          chat_id: regularKnown ? existing.chat_id : (entry.regular?.chatId ?? null),
          message_id: regularKnown ? existing.message_id : (entry.regular?.messageId ?? null),
          plus_chat_id: plusKnown ? existing.plus_chat_id : (entry.plus?.chatId ?? null),
          plus_message_id: plusKnown ? existing.plus_message_id : (entry.plus?.messageId ?? null),
          updated_at: trx.fn.now(),
        });
      updated += 1;
    }
  });
  return { added, updated };
}

export async function releasesWithoutPost(): Promise<Array<{ period: string; studio: string }>> {
  return db('releases')
    .where('tier', 'regular')
    .whereNull('message_id')
    .orderBy(['period', 'studio'])
    .select('period', 'studio');
}

async function readStdin(): Promise<string> {
  const chunks: Buffer[] = [];
  for await (const chunk of process.stdin) chunks.push(chunk as Buffer);
  return Buffer.concat(chunks).toString('utf8');
}

async function main(): Promise<string> {
  if (process.argv.includes('--missing')) return JSON.stringify(await releasesWithoutPost());
  const text = await readStdin();
  if (process.argv.includes('--link')) {
    const updated = await linkReleases(z.array(ReleaseLink).parse(JSON.parse(text)));
    return `linked ${updated}`;
  }
  if (process.argv.includes('--index')) {
    const result = await indexReleases(z.array(IndexEntry).parse(JSON.parse(text)));
    return `indexed: added ${result.added}, updated ${result.updated}`;
  }
  const releaseId = await recordRelease(ReleaseInput.parse(JSON.parse(text)));
  return `release ${releaseId} recorded`;
}

if (require.main === module) {
  main()
    .then((reply) => {
      console.log(reply);
      return db.destroy();
    })
    .catch(async (err: unknown) => {
      console.error(err instanceof Error ? err.message : err);
      await db.destroy();
      process.exit(1);
    });
}
