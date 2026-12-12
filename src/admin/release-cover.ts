import { createHash } from 'node:crypto';
import { readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

import { createCanvas, loadImage } from 'canvas';
import type { MessageEntity } from 'telegraf/types';

import { bot } from '../core/bot';
import { logger } from '../core/observability';
import { db } from '../db/client';
import { recordAudit } from '../features/audit';

import { HttpError } from './http';

/**
 * Замена обложки релиза, который уже ушёл в канал.
 *
 * Обложка живёт в двух местах: файл в каталоге медиа (его показывает Логово)
 * и фото в посте канала. Пост отправлен аккаунтом владельца, но бот с правом
 * редактирования может заменить в нём фото. Подпись при замене телеграм
 * стирает, а прочитать чужой пост Bot API не даёт — поэтому бот сперва
 * бесшумно пересылает пост в личку тому, кто нажал кнопку, забирает подпись
 * с разметкой из ответа и тут же удаляет пересланное.
 *
 * Пост не получилось заменить — Логово всё равно получает новую обложку,
 * а у релиза остаётся отметка `cover_post_stale`: админка предложит повторить.
 */

const MEDIA_NAME = /^[0-9a-f]{16}\.(webp|jpg)$/;
const LAIR_COVER_WIDTH = 800;
const LAIR_COVER_QUALITY = 0.82;
const HASH_LENGTH = 16;

let mediaDir = '/media';

export function configureReleaseMedia(dir: string): void {
  mediaDir = dir;
}

export const isMediaName = (name: string): boolean => MEDIA_NAME.test(name);

export async function readReleaseMedia(
  name: string,
): Promise<{ body: Buffer; contentType: string } | null> {
  if (!isMediaName(name)) return null;
  try {
    return {
      body: await readFile(join(mediaDir, name)),
      contentType: name.endsWith('.jpg') ? 'image/jpeg' : 'image/webp',
    };
  } catch {
    return null;
  }
}

export type PostOutcome = 'replaced' | 'failed' | 'none';

export interface CoverResult {
  post: PostOutcome;
  /** Почему пост остался прежним — человеческим языком, для плашки в админке. */
  reason: string | null;
}

interface ReleaseRow {
  id: number;
  period: string;
  studio: string;
  cover: string | null;
  chat_id: string | null;
  message_id: string | null;
}

async function findRelease(releaseId: number): Promise<ReleaseRow> {
  const row: ReleaseRow | undefined = await db('releases')
    .where('id', releaseId)
    .first('id', 'period', 'studio', 'cover', 'chat_id', 'message_id');
  if (!row) throw new HttpError(404, 'not_found', 'Релиз не найден');
  return row;
}

/** Уменьшенная копия для Логова; имя — хеш содержимого, как у картинок пайплайна. */
async function storeLairCover(image: Buffer): Promise<string> {
  let source;
  try {
    source = await loadImage(image);
  } catch {
    throw new HttpError(415, 'not_image', 'Файл не читается как картинка — нужен JPEG или PNG');
  }
  const scale = Math.min(1, LAIR_COVER_WIDTH / source.width);
  const canvas = createCanvas(
    Math.max(1, Math.round(source.width * scale)),
    Math.max(1, Math.round(source.height * scale)),
  );
  canvas.getContext('2d').drawImage(source, 0, 0, canvas.width, canvas.height);
  const body = canvas.toBuffer('image/jpeg', { quality: LAIR_COVER_QUALITY });
  const name = `${createHash('sha256').update(body).digest('hex').slice(0, HASH_LENGTH)}.jpg`;
  await writeFile(join(mediaDir, name), body);
  return name;
}

interface PostCaption {
  caption: string | undefined;
  entities: MessageEntity[] | undefined;
  spoiler: boolean;
}

async function readPostCaption(input: {
  chatId: string;
  messageId: number;
  actorId: number;
}): Promise<PostCaption> {
  const copy = await bot.telegram.forwardMessage(input.actorId, input.chatId, input.messageId, {
    disable_notification: true,
  });
  try {
    if (!('photo' in copy)) throw new PostRefusal('Пост релиза в канале — не фото с подписью');
    return {
      caption: copy.caption,
      entities: copy.caption_entities,
      spoiler: Boolean(copy.has_media_spoiler),
    };
  } finally {
    await bot.telegram
      .deleteMessage(input.actorId, copy.message_id)
      .catch((err: unknown) =>
        logger.warn({ err, actorId: input.actorId }, 'admin: пересланный пост не удалился'),
      );
  }
}

class PostRefusal extends Error {}

function refusalReason(err: unknown): string {
  if (err instanceof PostRefusal) return err.message;
  const text = err instanceof Error ? err.message : String(err);
  if (/can't be edited|not enough rights|CHAT_ADMIN_REQUIRED/i.test(text)) {
    return 'боту не выдано право редактировать посты в этом канале';
  }
  if (/message to (forward|edit) not found|message not found|MESSAGE_ID_INVALID/i.test(text)) {
    return 'пост не найден — возможно, его удалили';
  }
  if (/can't be forwarded|protected/i.test(text)) {
    return 'в канале запрещена пересылка, бот не может прочитать подпись поста';
  }
  if (/bot was blocked|chat not found|can't initiate/i.test(text)) {
    return 'бот не может написать тебе в личку — открой с ним чат и повтори';
  }
  return `телеграм отказал (${text})`;
}

async function replacePostPhoto(input: {
  release: ReleaseRow;
  image: Buffer;
  filename: string;
  actorId: number;
}): Promise<CoverResult> {
  const { release } = input;
  if (!release.chat_id || !release.message_id) return { post: 'none', reason: null };
  const messageId = Number(release.message_id);
  try {
    const post = await readPostCaption({
      chatId: release.chat_id,
      messageId,
      actorId: input.actorId,
    });
    await bot.telegram.editMessageMedia(release.chat_id, messageId, undefined, {
      type: 'photo',
      media: { source: input.image, filename: input.filename },
      caption: post.caption,
      caption_entities: post.entities,
      has_spoiler: post.spoiler,
    });
    return { post: 'replaced', reason: null };
  } catch (err) {
    logger.warn({ err, releaseId: release.id }, 'admin: фото в посте релиза не заменено');
    return { post: 'failed', reason: refusalReason(err) };
  }
}

async function applyCover(input: {
  actorId: number;
  release: ReleaseRow;
  cover: string;
  postImage: Buffer;
  source: 'upload' | 'preview';
}): Promise<CoverResult> {
  const { release, cover } = input;
  const result = await replacePostPhoto({
    release,
    image: input.postImage,
    filename: `cover.${cover.split('.')[1]}`,
    actorId: input.actorId,
  });
  await db('releases')
    .where('id', release.id)
    .update({
      cover,
      cover_manual: true,
      cover_post_stale: result.post === 'failed',
      updated_at: db.fn.now(),
    });
  await recordAudit({
    actorId: input.actorId,
    kind: 'releases',
    action: 'release.cover',
    target: { type: 'release', id: release.id },
    detail: {
      period: release.period,
      studio: release.studio,
      source: input.source,
      cover,
      previous: release.cover,
      post: result.post,
    },
  });
  return result;
}

export async function replaceCoverWithUpload(input: {
  actorId: number;
  releaseId: number;
  image: Buffer;
}): Promise<CoverResult> {
  const release = await findRelease(input.releaseId);
  const cover = await storeLairCover(input.image);
  return applyCover({
    actorId: input.actorId,
    release,
    cover,
    postImage: input.image,
    source: 'upload',
  });
}

export async function replaceCoverWithPreview(input: {
  actorId: number;
  releaseId: number;
  previewId: number;
}): Promise<CoverResult> {
  const release = await findRelease(input.releaseId);
  const preview: { image: string } | undefined = await db('release_previews')
    .where({ id: input.previewId, release_id: release.id })
    .first('image');
  const media = preview ? await readReleaseMedia(preview.image) : null;
  if (!preview || !media) throw new HttpError(404, 'not_found', 'Превью не найдено');
  if (preview.image === release.cover) {
    throw new HttpError(409, 'same', 'Эта картинка уже стоит обложкой');
  }
  return applyCover({
    actorId: input.actorId,
    release,
    cover: preview.image,
    postImage: media.body,
    source: 'preview',
  });
}

/** Повтор для поста: в Логове обложка уже новая, в канале осталась прежняя. */
export async function retryPostCover(input: {
  actorId: number;
  releaseId: number;
}): Promise<CoverResult> {
  const release = await findRelease(input.releaseId);
  const media = release.cover ? await readReleaseMedia(release.cover) : null;
  if (!release.cover || !media) throw new HttpError(409, 'no_cover', 'У релиза нет обложки');
  const result = await replacePostPhoto({
    release,
    image: media.body,
    filename: `cover.${release.cover.split('.')[1]}`,
    actorId: input.actorId,
  });
  await db('releases')
    .where('id', release.id)
    .update({ cover_post_stale: result.post === 'failed', updated_at: db.fn.now() });
  await recordAudit({
    actorId: input.actorId,
    kind: 'releases',
    action: 'release.cover_post',
    target: { type: 'release', id: release.id },
    detail: { period: release.period, studio: release.studio, post: result.post },
  });
  return result;
}
