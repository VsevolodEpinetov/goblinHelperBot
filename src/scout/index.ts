import 'dotenv/config';

import { TelegramClient } from 'telegram';
import { StringSession } from 'telegram/sessions';

import { logger } from '../core/observability';
import { db } from '../db/client';
import { autopilotConfig } from '../features/autopilot/config';
import {
  insertFindIfNew,
  listEnabledSources,
  logEvent,
  saveOutcome,
  touchSource,
} from '../features/autopilot/repo';

/**
 * Разведка внешних источников.
 *
 * Отдельный аккаунт на отдельном номере, и он ТОЛЬКО ЧИТАЕТ. В этом файле нет
 * ни одного вызова отправки — ни sendMessage, ни sendFile, ни реакций. Это
 * проверяется тестом `scout.readonly.test.ts`, который грепает исходники.
 *
 * Читаем поллингом раз в N минут, а не realtime-подпиской: спокойнее по
 * нагрузке и меньше похоже на бота.
 */

const MESSAGES_PER_SOURCE = 15;

export async function createScoutClient(): Promise<TelegramClient> {
  const cfg = autopilotConfig();
  const { apiId, apiHash } = cfg.persona; // api_id/hash общие для приложения
  const session = cfg.scout.session;
  if (!apiId || !apiHash || !session) {
    throw new Error(
      'scout: TELEGRAM_API_ID, TELEGRAM_API_HASH и SCOUT_SESSION обязательны — сначала прогони npm run mtproto:login scout',
    );
  }
  const client = new TelegramClient(new StringSession(session), apiId, apiHash, {
    connectionRetries: 5,
  });
  await client.connect();
  return client;
}

export async function sweepOnce(client: TelegramClient): Promise<number> {
  const sources = await listEnabledSources(db);
  let found = 0;

  for (const source of sources) {
    if (source.kind !== 'tg_channel') continue;
    try {
      const messages = await client.getMessages(source.ref, { limit: MESSAGES_PER_SOURCE });
      for (const m of messages) {
        const text = m.message ?? '';
        if (!text || text.length < 40) continue;
        const id = await insertFindIfNew(db, source.id, String(m.id), {
          text: text.slice(0, 4000),
          sourceTitle: source.title ?? source.ref,
          date: m.date ? new Date(m.date * 1000).toISOString() : null,
        });
        if (id) found += 1;
      }
      await touchSource(db, source.id);
    } catch (err) {
      const msg = String(err);
      // FLOOD_WAIT уважаем буквально: сервер сказал сколько ждать — столько и ждём.
      const flood = msg.match(/FLOOD_WAIT_(\d+)/);
      if (flood) {
        const wait = Number(flood[1]);
        logger.warn({ source: source.ref, wait }, 'scout: FLOOD_WAIT, ждём');
        await new Promise((r) => setTimeout(r, (wait + 2) * 1000));
      } else {
        logger.error({ err, source: source.ref }, 'scout: source sweep failed');
      }
    }
    // Между источниками — пауза: ровный поток запросов выглядит как робот.
    await new Promise((r) => setTimeout(r, 3_000 + Math.random() * 5_000));
  }

  if (found) {
    await logEvent(db, { kind: 'decision', summary: `разведка принесла ${found} новых находок` });
  }
  return found;
}

/**
 * Просмотры и форварды постов канала.
 *
 * Bot API их не отдаёт вовсе, поэтому единственный способ узнать, сколько людей
 * увидело пост, — прочитать канал по MTProto. Это по-прежнему чтение: ничего
 * никуда не отправляется.
 */
export async function measureChannelReach(client: TelegramClient): Promise<number> {
  const channelId = autopilotConfig().channelId;
  if (!channelId) return 0;

  const posts = (await db('autopilot_posts as p')
    .leftJoin('autopilot_outcomes as o', 'o.post_id', 'p.id')
    .where('p.surface', 'channel')
    .where('p.status', 'posted')
    .whereNotNull('p.posted_message_id')
    .where('p.posted_at', '>=', new Date(Date.now() - 14 * 24 * 3600_000))
    .select('p.id', 'p.posted_message_id', 'o.reactions', 'o.replies')) as {
    id: number;
    posted_message_id: string;
    reactions: number | null;
    replies: number | null;
  }[];
  if (!posts.length) return 0;

  const ids = posts.map((p) => Number(p.posted_message_id));
  const messages = await client.getMessages(channelId, { ids });
  let updated = 0;

  for (const m of messages) {
    if (!m) continue;
    const post = posts.find((p) => Number(p.posted_message_id) === m.id);
    if (!post) continue;
    await saveOutcome(db, post.id, {
      reactions: post.reactions ?? 0,
      replies: post.replies ?? 0,
      views: m.views ?? undefined,
      forwards: m.forwards ?? undefined,
      detail: { source: 'scout', measuredAt: new Date().toISOString() },
    });
    updated += 1;
  }

  if (updated) {
    await logEvent(db, {
      kind: 'decision',
      surface: 'channel',
      summary: `охват канала снят по ${updated} постам`,
    });
  }
  return updated;
}

export async function runScout(): Promise<void> {
  const cfg = autopilotConfig();
  if (!cfg.scout.enabled) {
    logger.info('scout: disabled (SCOUT_ENABLED=false)');
    return;
  }
  const client = await createScoutClient();
  logger.info('scout online (read-only)');

  const loop = async (): Promise<void> => {
    try {
      const n = await sweepOnce(client);
      const reach = await measureChannelReach(client);
      logger.info({ found: n, reach }, 'scout sweep done');
    } catch (err) {
      logger.error({ err }, 'scout sweep failed');
    }
  };

  await loop();
  setInterval(() => void loop(), cfg.scout.pollMinutes * 60_000);
}

if (require.main === module) {
  runScout().catch((err) => {
    logger.fatal({ err }, 'scout failed');
    process.exit(1);
  });
}
