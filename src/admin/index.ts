import { join } from 'node:path';

import { bot } from '../core/bot';
import { logger } from '../core/observability';
import { connectRedis, redis } from '../core/redis';
import { db } from '../db/client';

import {
  ACCESS_HEADER,
  createAccessVerifier,
  readAccessDoor,
  type AccessDoorConfig,
} from './access-door';
import { UPLOAD_ROUTES, buildRoutes } from './api';
import { configureAuthNamespace } from './auth';
import { startAdminServer, type AdminServerOptions } from './http';
import { configureReleaseMedia } from './release-cover';
import { configureSharing } from './sharing';

/**
 * Админка совета: отдельный процесс рядом с ботом и мини-апкой.
 *
 * Слушает только адрес WireGuard (ADMIN_HOST), поэтому из интернета её не
 * видно вовсе: сначала VPN, потом вход ссылкой из лички. Апдейтов телеграма
 * не слушает — только шлёт через Bot API тем же токеном, что и бот.
 */

const HOST = process.env.ADMIN_HOST ?? '10.66.0.1';
const PORT = Number(process.env.ADMIN_PORT ?? 4610);
const PUBLIC_DIR = process.env.ADMIN_PUBLIC_DIR ?? join(__dirname, '..', '..', 'admin-public');
// Другие допустимые Host целиком, через запятую: имя за nginx (lair-admin.deadnode.dev).
// Имя указывает на адрес WireGuard, nginx пускает только 10.66.0.0/24 — без VPN не открыть.
const ALIASES = (process.env.ADMIN_ALIASES ?? '')
  .split(',')
  .map((name) => name.trim())
  .filter(Boolean);
const ADMIN_URL = process.env.ADMIN_URL ?? `http://${HOST}:${PORT}`;
// Вторая дверь для архивариусов: имя за Cloudflare Access. Без трёх настроек её нет.
const ACCESS_DOOR = readAccessDoor(process.env);
// Тот же каталог, из которого мини-апка отдаёт обложки и превью релизов.
const MEDIA_DIR = process.env.ADMIN_MEDIA_DIR ?? process.env.WEB_MEDIA_DIR ?? '/media';
// Сюда пайплайн кладёт снимок шеринга; в выкат каталог не входит и его переживает.
const DATA_DIR = process.env.ADMIN_DATA_DIR ?? join(process.cwd(), 'data');

function publicDoorOf(config: AccessDoorConfig): AdminServerOptions['publicDoor'] {
  const verified = createAccessVerifier({ config });
  return {
    host: config.host,
    admit: (req) => {
      const token = req.headers[ACCESS_HEADER];
      return verified(typeof token === 'string' ? token : undefined);
    },
  };
}

async function main(): Promise<void> {
  await connectRedis();
  await db.raw('select 1');
  bot.botInfo = await bot.telegram.getMe();
  configureAuthNamespace(bot.botInfo.id);
  configureReleaseMedia(MEDIA_DIR);
  configureSharing(DATA_DIR);

  const server = startAdminServer({
    routes: buildRoutes(),
    uploadRoutes: UPLOAD_ROUTES,
    publicDir: PUBLIC_DIR,
    host: HOST,
    aliases: ALIASES,
    port: PORT,
    // Порт в имени: прод и стенд на одном адресе, а куки портов не различают.
    cookieName: `lair_admin_${PORT}`,
    secureCookie: ADMIN_URL.startsWith('https://'),
    publicDoor: ACCESS_DOOR ? publicDoorOf(ACCESS_DOOR) : undefined,
    onError: (err, path) => logger.error({ err, path }, 'admin: запрос упал'),
  });
  server.on('listening', () =>
    logger.info({ host: HOST, port: PORT, bot: bot.botInfo?.username }, 'admin: совет слушает'),
  );
  server.on('error', (err) => {
    // Чаще всего — wg0 ещё не поднят и адреса нет. Падаем: docker перезапустит.
    logger.fatal({ err }, 'admin: не удалось занять адрес');
    process.exit(1);
  });

  const stop = (signal: string) => {
    logger.info({ signal }, 'admin: останавливаюсь');
    server.close(() => {
      void Promise.allSettled([redis.quit(), db.destroy()]).then(() => process.exit(0));
    });
    setTimeout(() => process.exit(0), 5000).unref();
  };
  process.on('SIGTERM', () => stop('SIGTERM'));
  process.on('SIGINT', () => stop('SIGINT'));
}

main().catch((err: unknown) => {
  logger.fatal({ err }, 'admin: не поднялся');
  process.exit(1);
});
