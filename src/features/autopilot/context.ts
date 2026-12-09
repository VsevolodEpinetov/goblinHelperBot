import type { Context, MiddlewareFn } from 'telegraf';

import { featureConfig } from '../../core/config';
import { logger } from '../../core/observability';
import { db } from '../../db/client';

import type { Surface } from './config';

/**
 * Контекст для мозга: что происходит в логове и что происходит в чате.
 *
 * Оба источника — настоящие данные из БД, а не пересказ. Модели запрещено
 * выдумывать факты о логове, поэтому всё, что она может упомянуть, должно
 * приехать сюда запросом.
 */

const CHAT_LOG_RETENTION_DAYS = 14;

interface ChatLogRow {
  from_name: string | null;
  text: string | null;
  sent_at: Date;
  reply_to_message_id: string | null;
}

/**
 * Middleware, пишущий сообщения главного чата в лёгкий лог. Только текст,
 * только главная группа, с коротким сроком хранения: это рабочая память для
 * пересмотра и персоны, а не архив.
 */
export function chatLogMiddleware(): MiddlewareFn<Context> {
  return async (ctx, next) => {
    const fc = featureConfig();
    const msg = ctx.message as
      | {
          message_id: number;
          text?: string;
          message_thread_id?: number;
          from?: { id: number; first_name?: string; username?: string };
          reply_to_message?: { message_id: number };
          date: number;
        }
      | undefined;

    const chatId = ctx.chat?.id;
    if (msg?.text && chatId !== undefined && fc.mainGroupId && String(chatId) === fc.mainGroupId) {
      try {
        await db('chat_log')
          .insert({
            chat_id: chatId,
            message_id: msg.message_id,
            topic_id: msg.message_thread_id ?? null,
            from_id: msg.from?.id ?? null,
            from_name: msg.from?.username ?? msg.from?.first_name ?? null,
            text: msg.text.slice(0, 4000),
            reply_to_message_id: msg.reply_to_message?.message_id ?? null,
            sent_at: new Date(msg.date * 1000),
          })
          .onConflict(['chat_id', 'message_id'])
          .ignore();
      } catch (err) {
        // Лог чата — вспомогательный: его падение не должно ломать обработку
        // сообщения, ради которой пользователь вообще писал.
        logger.warn({ err }, 'chat_log insert failed');
      }
    }
    return next();
  };
}

export async function pruneChatLog(): Promise<number> {
  const cutoff = new Date(Date.now() - CHAT_LOG_RETENTION_DAYS * 24 * 3600_000);
  return db('chat_log').where('sent_at', '<', cutoff).del();
}

/** Сводка последних часов чата — для пересмотра поста перед публикацией. */
export async function recentChatDigest(hours = 8, limit = 60): Promise<string> {
  const since = new Date(Date.now() - hours * 3600_000);
  const rows = (await db('chat_log')
    .where('sent_at', '>=', since)
    .orderBy('sent_at', 'desc')
    .limit(limit)
    .select('from_name', 'text', 'sent_at', 'reply_to_message_id')) as ChatLogRow[];

  return rows
    .reverse()
    .map((r) => `${r.from_name ?? 'кто-то'}: ${(r.text ?? '').replace(/\s+/g, ' ').slice(0, 200)}`)
    .join('\n');
}

/** Тред вокруг сообщения — контекст для ответа персоны. */
export async function threadContext(
  chatId: string | number,
  aroundMessageId: number,
  depth = 12,
): Promise<string> {
  const rows = (await db('chat_log')
    .where('chat_id', chatId)
    .where('message_id', '<=', aroundMessageId)
    .orderBy('message_id', 'desc')
    .limit(depth)
    .select('from_name', 'text', 'sent_at', 'reply_to_message_id')) as ChatLogRow[];

  return rows
    .reverse()
    .map((r) => `${r.from_name ?? 'кто-то'}: ${(r.text ?? '').replace(/\s+/g, ' ').slice(0, 300)}`)
    .join('\n');
}

/**
 * События логова за последние дни — фактура для поста. Берём из настоящих
 * таблиц бота: рейды, кикстартеры, подписки, новые гоблины.
 */
export async function collectEventBrief(surface: Surface, days = 7): Promise<string> {
  const since = new Date(Date.now() - days * 24 * 3600_000);
  const lines: string[] = [];

  const safe = async (label: string, fn: () => Promise<string | null>): Promise<void> => {
    try {
      const value = await fn();
      if (value) lines.push(value);
    } catch (err) {
      // Схема могла разойтись с ожиданиями — брифу это не смертельно.
      logger.debug({ err, label }, 'autopilot: event brief part unavailable');
    }
  };

  await safe('raids', async () => {
    const rows = (await db('raids')
      .where('created_at', '>=', since)
      .orderBy('created_at', 'desc')
      .limit(10)
      .select('title', 'status')) as { title: string; status: string }[];
    if (!rows.length) return null;
    return `Рейды за период: ${rows.map((r) => `${r.title} (${r.status})`).join('; ')}`;
  });

  await safe('kickstarters', async () => {
    const rows = (await db('kickstarters')
      .where('created_at', '>=', since)
      .orderBy('created_at', 'desc')
      .limit(10)
      .select('title')) as { title: string }[];
    if (!rows.length) return null;
    return `Новые кикстартеры: ${rows.map((r) => r.title).join('; ')}`;
  });

  await safe('members', async () => {
    const row = (await db('users')
      .where('created_at', '>=', since)
      .count<{ count: string }[]>('id as count')) as { count: string }[];
    const n = Number(row[0]?.count ?? 0);
    return n > 0 ? `Новых гоблинов за период: ${n}` : null;
  });

  await safe('chat', async () => {
    const row = (await db('chat_log')
      .where('sent_at', '>=', since)
      .count<{ count: string }[]>('id as count')) as { count: string }[];
    const n = Number(row[0]?.count ?? 0);
    return `Сообщений в чате за период: ${n}`;
  });

  if (surface === 'group') {
    await safe('hot', async () => {
      const rows = (await db('chat_log')
        .where('sent_at', '>=', new Date(Date.now() - 2 * 24 * 3600_000))
        .whereNotNull('text')
        .orderBy('id', 'desc')
        .limit(25)
        .select('from_name', 'text')) as ChatLogRow[];
      if (!rows.length) return null;
      return `О чём говорили последние двое суток:\n${rows
        .reverse()
        .map((r) => `- ${r.from_name ?? 'кто-то'}: ${(r.text ?? '').slice(0, 120)}`)
        .join('\n')}`;
    });
  }

  return lines.length ? lines.join('\n') : '(за период ничего заметного не произошло)';
}
