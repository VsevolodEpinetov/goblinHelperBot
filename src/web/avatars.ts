import { createHash } from 'node:crypto';
import { writeFile } from 'node:fs/promises';
import { join } from 'node:path';

import { bot } from '../core/bot';
import { logger } from '../core/observability';
import { db } from '../db/client';

/**
 * Аватары — фото профиля из телеграма, скопированные к нам.
 *
 * Ссылку на файл телеграм отдаёт только с токеном бота внутри, показать её
 * в апке нельзя. Поэтому бот скачивает самое маленькое фото не меньше 160 px,
 * кладёт в каталог медиа под хешем содержимого и записывает имя.
 *
 * Скачивание идёт в фоне: доска почёта не ждёт телеграма, при первом показе
 * у новичка будут инициалы, со следующего — фото. Очередь одна на процесс,
 * по одному запросу за раз, чтобы не упереться в лимиты Bot API.
 */

const RECHECK_MS = 3 * 86_400_000;
const MIN_SIDE = 160;
const PAUSE_MS = 300;

let mediaDir: string | null = null;
const queued = new Set<number>();
let running = false;

export function configureAvatars(dir: string): void {
  mediaDir = dir;
}

export const avatarUrl = (image: string | null): string | null =>
  image ? `/media/${image}` : null;

/** Аватары для показа; устаревшие и неизвестные ставятся в очередь на скачивание. */
export async function readAvatars(userIds: number[]): Promise<Map<number, string | null>> {
  const found = new Map<number, string | null>();
  if (userIds.length === 0) return found;
  const rows: Array<{ user_id: string | number; image: string | null; checked_at: Date }> =
    await db('user_avatars').whereIn('user_id', userIds).select('user_id', 'image', 'checked_at');
  const fresh = new Set<number>();
  for (const row of rows) {
    const userId = Number(row.user_id);
    found.set(userId, avatarUrl(row.image));
    if (Date.now() - new Date(row.checked_at).getTime() < RECHECK_MS) fresh.add(userId);
  }
  for (const userId of userIds) {
    if (!fresh.has(userId)) queued.add(userId);
  }
  void drain();
  return found;
}

async function drain(): Promise<void> {
  if (running || !mediaDir) return;
  running = true;
  try {
    for (const userId of queued) {
      queued.delete(userId);
      await refreshAvatar(userId);
      await new Promise((resolve) => setTimeout(resolve, PAUSE_MS));
    }
  } finally {
    running = false;
  }
}

async function refreshAvatar(userId: number): Promise<void> {
  let image: string | null = null;
  try {
    const photos = await bot.telegram.getUserProfilePhotos(userId, 0, 1);
    const sizes = photos.photos[0] ?? [];
    const size = sizes.find((candidate) => candidate.width >= MIN_SIDE) ?? sizes[sizes.length - 1];
    if (size) {
      const link = await bot.telegram.getFileLink(size.file_id);
      const response = await fetch(link);
      if (!response.ok) throw new Error(`telegram file ${response.status}`);
      const body = Buffer.from(await response.arrayBuffer());
      image = `${createHash('sha256').update(body).digest('hex').slice(0, 16)}.jpg`;
      await writeFile(join(mediaDir as string, image), body);
    }
  } catch (err) {
    // Ссылка на файл содержит токен бота — в лог только сообщение, без деталей запроса.
    logger.warn(
      { userId, reason: err instanceof Error ? err.message : 'unknown' },
      'web: аватар не скачан',
    );
    // Неудачу тоже отмечаем, иначе каждый показ доски дёргал бы телеграм заново.
    // Прежнее фото при этом не трогаем: сбой сети не повод стирать аватар.
    await db('user_avatars')
      .insert({ user_id: userId, image: null, checked_at: db.fn.now() })
      .onConflict('user_id')
      .merge(['checked_at']);
    return;
  }
  await db('user_avatars')
    .insert({ user_id: userId, image, checked_at: db.fn.now() })
    .onConflict('user_id')
    .merge({ image, checked_at: db.fn.now() });
}
