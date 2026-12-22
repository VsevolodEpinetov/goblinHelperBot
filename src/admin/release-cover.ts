import { createHash } from 'node:crypto';
import { readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

import { createCanvas, loadImage } from 'canvas';
import type { MessageEntity } from 'telegraf/types';

import { bot } from '../core/bot';
import { logger } from '../core/observability';
import { db } from '../db/client';
import { recordAudit } from '../features/audit';

import { releasePost, type ReleasePostColumns } from './data';
import { HttpError } from './http';
import { rewriteCaption } from './release-caption';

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

/** Откуда взялась новая обложка — для журнала совета. */
export type CoverSource = 'upload' | 'collage' | 'frame';

export type PostOutcome = 'replaced' | 'failed' | 'none';

export interface CoverResult {
  post: PostOutcome;
  /** Почему пост остался прежним — человеческим языком, для плашки в админке. */
  reason: string | null;
  /** Посты этого релиза в коллекциях студии: сколько поправлено и почему не вышло с остальными. */
  collections: CollectionOutcome;
}

export interface CollectionOutcome {
  replaced: number;
  failed: Array<{ title: string; reason: string }>;
}

interface ReleaseRow extends ReleasePostColumns {
  id: number;
  period: string;
  studio: string;
  pack: string | null;
  cover: string | null;
}

interface CollectionTarget {
  itemId: number;
  chatId: string;
  messageId: number;
  title: string;
}

/**
 * Посты релиза в коллекциях студии. Коллекция узнаёт релиз по имени студии (и её
 * прочим именам в логове) и месяцу; если за месяц там несколько паков — по паку.
 */
async function collectionTargets(release: ReleaseRow): Promise<CollectionTarget[]> {
  const name = JSON.stringify([release.studio]);
  const rows: Array<{
    id: number;
    message_id: number;
    pack: string | null;
    chat_id: string;
    title: string | null;
    studio: string;
  }> = await db('collection_items as item')
    .join('collections as collection', 'collection.id', 'item.collection_id')
    .whereNotNull('collection.chat_id')
    .where('item.period', release.period)
    .where((query) =>
      query
        .where('collection.studio', release.studio)
        .orWhereRaw('collection.aliases @> ?::jsonb', [name])
        .orWhereRaw('collection.lair_names @> ?::jsonb', [name]),
    )
    .select(
      'item.id',
      'item.message_id',
      'item.pack',
      'collection.chat_id',
      'collection.title',
      'collection.studio',
    );
  const samePack = rows.filter((row) => release.pack && row.pack?.trim() === release.pack.trim());
  const chosen = rows.length > 1 && samePack.length > 0 ? samePack : rows;
  return chosen.map((row) => ({
    itemId: Number(row.id),
    chatId: row.chat_id,
    messageId: Number(row.message_id),
    title: row.title ?? row.studio,
  }));
}

async function forEachCollectionPost(
  release: ReleaseRow,
  edit: (target: CollectionTarget) => Promise<void>,
): Promise<CollectionOutcome> {
  const outcome: CollectionOutcome = { replaced: 0, failed: [] };
  for (const target of await collectionTargets(release)) {
    try {
      await edit(target);
      outcome.replaced += 1;
    } catch (err) {
      logger.warn(
        { err, releaseId: release.id, chatId: target.chatId },
        'admin: пост коллекции не поправлен',
      );
      outcome.failed.push({ title: target.title, reason: collectionRefusalReason(err) });
    }
  }
  return outcome;
}

async function findRelease(releaseId: number): Promise<ReleaseRow> {
  const row: ReleaseRow | undefined = await db('releases')
    .where('id', releaseId)
    .first(
      'id',
      'period',
      'studio',
      'pack',
      'cover',
      'chat_id',
      'message_id',
      'plus_chat_id',
      'plus_message_id',
    );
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

/**
 * «chat not found» у коллекции — про канал, а не про личку админа: бот состоит не во всех
 * коллекциях, и такие посты правит Гоблин Шеф (collection-edits.mjs на машине Гоблина).
 */
export function collectionRefusalReason(err: unknown): string {
  const text = err instanceof Error ? err.message : String(err);
  if (/chat not found|bot is not a member|bot was kicked|CHANNEL_PRIVATE/i.test(text)) {
    return 'бота нет в этом канале — пост поправит Гоблин Шеф при ближайшем обходе';
  }
  return refusalReason(err);
}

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

async function swapPhoto(input: {
  chatId: string;
  messageId: number;
  image: Buffer;
  filename: string;
  actorId: number;
}): Promise<void> {
  const post = await readPostCaption({
    chatId: input.chatId,
    messageId: input.messageId,
    actorId: input.actorId,
  });
  await bot.telegram.editMessageMedia(input.chatId, input.messageId, undefined, {
    type: 'photo',
    media: { source: input.image, filename: input.filename },
    caption: post.caption,
    caption_entities: post.entities,
    has_spoiler: post.spoiler,
  });
}

async function replacePostPhoto(input: {
  release: ReleaseRow;
  image: Buffer;
  filename: string;
  actorId: number;
}): Promise<Omit<CoverResult, 'collections'>> {
  const { release } = input;
  const target = releasePost(release);
  if (!target) return { post: 'none', reason: null };
  try {
    await swapPhoto({ ...input, chatId: target.chatId, messageId: Number(target.messageId) });
    return { post: 'replaced', reason: null };
  } catch (err) {
    logger.warn({ err, releaseId: release.id }, 'admin: фото в посте релиза не заменено');
    return { post: 'failed', reason: refusalReason(err) };
  }
}

/** Та же обложка в постах коллекций: архивариус меняет её в месяце, а коллекция отставала. */
async function replaceCollectionPhotos(input: {
  release: ReleaseRow;
  image: Buffer;
  filename: string;
  actorId: number;
  cover: string;
}): Promise<CollectionOutcome> {
  return forEachCollectionPost(input.release, async (target) => {
    await swapPhoto({ ...input, chatId: target.chatId, messageId: target.messageId });
    await db('collection_items').where('id', target.itemId).update({ cover: input.cover });
  });
}

async function applyCover(input: {
  actorId: number;
  release: ReleaseRow;
  cover: string;
  postImage: Buffer;
  source: CoverSource;
}): Promise<CoverResult> {
  const { release, cover } = input;
  const filename = `cover.${cover.split('.')[1]}`;
  const post = await replacePostPhoto({
    release,
    image: input.postImage,
    filename,
    actorId: input.actorId,
  });
  const collections = await replaceCollectionPhotos({
    release,
    image: input.postImage,
    filename,
    actorId: input.actorId,
    cover,
  });
  const result: CoverResult = { ...post, collections };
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
      collections: collections.replaced,
    },
  });
  return result;
}

export async function replaceCoverWithUpload(input: {
  actorId: number;
  releaseId: number;
  image: Buffer;
  source: CoverSource;
}): Promise<CoverResult> {
  const release = await findRelease(input.releaseId);
  const cover = await storeLairCover(input.image);
  return applyCover({
    actorId: input.actorId,
    release,
    cover,
    postImage: input.image,
    source: input.source,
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
  const filename = `cover.${release.cover.split('.')[1]}`;
  const post = await replacePostPhoto({
    release,
    image: media.body,
    filename,
    actorId: input.actorId,
  });
  const collections = await replaceCollectionPhotos({
    release,
    image: media.body,
    filename,
    actorId: input.actorId,
    cover: release.cover,
  });
  const result: CoverResult = { ...post, collections };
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

export interface CaptionResult {
  post: PostOutcome;
  reason: string | null;
  collections: CollectionOutcome;
}

async function rewritePostCaption(input: {
  chatId: string;
  messageId: number;
  actorId: number;
  before: { studio: string; pack: string | null };
  after: { studio: string; pack: string | null };
}): Promise<void> {
  const post = await readPostCaption({
    chatId: input.chatId,
    messageId: input.messageId,
    actorId: input.actorId,
  });
  const next = rewriteCaption({
    text: post.caption ?? '',
    oldStudio: input.before.studio,
    newStudio: input.after.studio,
    oldPack: input.before.pack,
    newPack: input.after.pack,
  });
  await bot.telegram.editMessageCaption(input.chatId, input.messageId, undefined, next.text, {
    caption_entities: next.entities,
  });
}

/**
 * Правка имени студии и названия пака: в Логове, в посте месяца и в постах коллекций.
 * Имя студии — ключ релиза в месяце, поэтому второй релиз с тем же именем в том же
 * месяце не допускаем.
 */
export async function renameRelease(input: {
  actorId: number;
  releaseId: number;
  studio: string;
  pack: string | null;
}): Promise<CaptionResult> {
  const release = await findRelease(input.releaseId);
  const studio = input.studio.trim();
  const pack = input.pack?.trim() || null;
  if (!studio) throw new HttpError(400, 'bad_request', 'Имя студии не может быть пустым');
  if (studio === release.studio && pack === release.pack) {
    throw new HttpError(409, 'unchanged', 'Ничего не поменялось');
  }
  if (studio !== release.studio) {
    const clash = await db('releases')
      .where({ period: release.period, studio })
      .whereNot('id', release.id)
      .first('id');
    if (clash) throw new HttpError(409, 'clash', `В этом месяце уже есть релиз «${studio}»`);
  }
  const before = { studio: release.studio, pack: release.pack };
  const after = { studio, pack };
  // Коллекции ищем по старому имени — до того, как запись релиза переименована.
  const collections = await forEachCollectionPost(release, async (target) => {
    await rewritePostCaption({
      chatId: target.chatId,
      messageId: target.messageId,
      actorId: input.actorId,
      before,
      after,
    });
    await db('collection_items').where('id', target.itemId).update({ pack });
  });
  let post: PostOutcome = 'none';
  let reason: string | null = null;
  const target = releasePost(release);
  if (target) {
    try {
      await rewritePostCaption({
        chatId: target.chatId,
        messageId: Number(target.messageId),
        actorId: input.actorId,
        before,
        after,
      });
      post = 'replaced';
    } catch (err) {
      logger.warn({ err, releaseId: release.id }, 'admin: подпись поста релиза не поправлена');
      post = 'failed';
      reason = refusalReason(err);
    }
  }
  await db('releases').where('id', release.id).update({ studio, pack, updated_at: db.fn.now() });
  await recordAudit({
    actorId: input.actorId,
    kind: 'releases',
    action: 'release.rename',
    target: { type: 'release', id: release.id },
    detail: { period: release.period, before, after, post, collections: collections.replaced },
  });
  return { post, reason, collections };
}
