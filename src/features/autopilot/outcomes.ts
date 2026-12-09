import type { Telegraf, Telegram } from 'telegraf';

import { logger } from '../../core/observability';
import { db } from '../../db/client';

import { postsAwaitingMeasurement, saveOutcome, setState, getState } from './repo';

/**
 * Замер результата поста через сутки.
 *
 * Ответы считаются точно — по `chat_log`. Реакции приходят апдейтом
 * `message_reaction_count`, который Telegram шлёт только если он явно указан в
 * `allowed_updates` при запуске бота (см. `registerReactionTracking`). Если
 * апдейт не подключён, реакции останутся нулями — это видно в отчёте и лучше,
 * чем выдуманное число.
 *
 * Просмотры и форварды канала Bot API не отдаёт вовсе: их можно снять только
 * через MTProto, поэтому они остаются null до подключения scout'а.
 */

const REACTION_KEY = (chatId: string | number, messageId: string | number): string =>
  `reactions:${chatId}:${messageId}`;

export function registerReactionTracking(bot: Telegraf): void {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  (bot as any).on('message_reaction_count', async (ctx: any) => {
    try {
      const upd = ctx.messageReactionCount ?? ctx.update?.message_reaction_count;
      if (!upd) return;
      const total = (upd.reactions ?? []).reduce(
        (s: number, r: { total_count: number }) => s + r.total_count,
        0,
      );
      await setState(db, REACTION_KEY(upd.chat.id, upd.message_id), {
        total,
        detail: upd.reactions,
      });
    } catch (err) {
      logger.warn({ err }, 'autopilot: reaction tracking failed');
    }
  });
}

export async function measureOutcomes(_telegram: Telegram, now = new Date()): Promise<number> {
  const dayAgo = new Date(now.getTime() - 24 * 3600_000);
  const posts = await postsAwaitingMeasurement(db, dayAgo);
  let measured = 0;

  for (const post of posts) {
    if (!post.postedMessageId) continue;
    try {
      const repliesRow = (await db('chat_log')
        .where('reply_to_message_id', post.postedMessageId)
        .count<{ count: string }[]>('id as count')) as { count: string }[];
      const replies = Number(repliesRow[0]?.count ?? 0);

      const chatId = post.chatId ?? '';
      const stored = await getState<{ total: number; detail: unknown }>(
        db,
        REACTION_KEY(chatId, post.postedMessageId),
      );

      await saveOutcome(db, post.id, {
        reactions: stored?.total ?? 0,
        replies,
        detail: { reactionDetail: stored?.detail ?? null, measuredAt: now.toISOString() },
      });
      measured += 1;
    } catch (err) {
      logger.error({ err, postId: post.id }, 'autopilot: outcome measurement failed');
    }
  }
  return measured;
}
