import { join } from 'node:path';

import { getConfig } from '../core/config';
import { logger } from '../core/observability';
import { connectRedis, redis } from '../core/redis';
import { db } from '../db/client';

import { buildRoutes } from './api';
import { configureAvatars } from './avatars';
import { parseDirectOrigin } from './direct';
import { loadBotIdentity } from './effects';
import { startServer } from './http';
import { parseViewerIds } from './view-as';

/**
 * Веб-процесс логова: мини-апка и её API.
 *
 * Запускается отдельно от бота и из того же каталога — общие миграции,
 * репозитории и конфиг, но разные процессы: падение веба не роняет бота.
 * Апдейтов от телеграма веб не слушает. Отправка в телеграм — только через
 * effects.ts, теми же функциями, что у кнопок бота.
 */

const PORT = Number(process.env.WEB_PORT ?? 3020);
const MEDIA_DIR = process.env.WEB_MEDIA_DIR ?? '/media';
const PUBLIC_DIR = process.env.WEB_PUBLIC_DIR ?? join(__dirname, '..', '..', 'web-public');

async function main(): Promise<void> {
  const cfg = getConfig();

  await connectRedis();
  await db.raw('select 1');
  await loadBotIdentity();
  configureAvatars(MEDIA_DIR);

  const server = startServer({
    routes: buildRoutes(cfg.botToken, parseViewerIds(process.env.LAIR_VIEW_AS_IDS)),
    publicDir: PUBLIC_DIR,
    mediaDir: MEDIA_DIR,
    port: PORT,
    directOrigin: parseDirectOrigin(process.env.WEB_DIRECT_ORIGIN),
    onError: (err, path) => logger.error({ err, path }, 'web: запрос упал'),
  });

  logger.info({ port: PORT, publicDir: PUBLIC_DIR }, 'web: логово слушает');

  const stop = (signal: string) => {
    logger.info({ signal }, 'web: останавливаюсь');
    server.close(() => {
      void Promise.allSettled([redis.quit(), db.destroy()]).then(() => process.exit(0));
    });
    // Если соединения висят, не ждём их дольше пяти секунд.
    setTimeout(() => process.exit(0), 5000).unref();
  };

  process.on('SIGTERM', () => stop('SIGTERM'));
  process.on('SIGINT', () => stop('SIGINT'));
}

main().catch((err: unknown) => {
  logger.fatal({ err }, 'web: не поднялся');
  process.exit(1);
});
