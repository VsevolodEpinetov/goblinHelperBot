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
 *   ... record-release.js --link      [{ period, studio, chatId, messageId }] из stdin:
 *                                     проставить пост, больше ничего не трогая
 */

const MEDIA_NAME = /^[0-9a-f]{16}\.webp$/;

export const ReleaseInput = z.object({
  period: z.string().regex(/^\d{4}_\d{2}$/),
  studio: z.string().min(1).max(255),
  pack: z.string().max(255).nullable().default(null),
  cover: z.string().regex(MEDIA_NAME).nullable().default(null),
  models: z.number().int().min(0),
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
      chat_id: input.chatId,
      message_id: input.messageId,
      updated_at: trx.fn.now(),
      ...(input.publishedAt ? { published_at: input.publishedAt } : {}),
    };
    const [row] = await trx('releases')
      .insert({ period: input.period, studio: input.studio, ...fields })
      .onConflict(['period', 'studio'])
      .merge({
        ...fields,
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
});

export async function linkReleases(links: Array<z.infer<typeof ReleaseLink>>): Promise<number> {
  let updated = 0;
  for (const link of links) {
    updated += await db('releases')
      .where({ period: link.period, studio: link.studio })
      .update({ chat_id: link.chatId, message_id: link.messageId, updated_at: db.fn.now() });
  }
  return updated;
}

export async function releasesWithoutPost(): Promise<Array<{ period: string; studio: string }>> {
  return db('releases')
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
