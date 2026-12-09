import type { Context, MiddlewareFn } from 'telegraf';

import { logger } from '../observability';

interface RedisLike {
  incr(key: string): Promise<number>;
  // node-redis v4 returns Promise<boolean>; legacy clients return Promise<number>.
  // The middleware doesn't use the return value, so accept anything.
  expire(key: string, seconds: number): Promise<unknown>;
}

interface Options {
  redis: RedisLike;
  grant: (userId: number, amount: number) => Promise<void>;
  dailyLimit: number;
  weeklyLimit: number;
  allowedChatIds: number[];
  xpPerMessage?: number;
}

function dayKey(userId: number): string {
  const d = new Date();
  const day = d.toISOString().slice(0, 10);
  return `xp:msg:day:${day}:${userId}`;
}

// Same UTC clock basis as dayKey: weeks are counted as whole 7-day blocks since epoch.
function weekKey(userId: number): string {
  const week = Math.floor(Date.now() / (7 * 86_400_000));
  return `xp:msg:week:${week}:${userId}`;
}

const DAY_SECONDS = 86_400;
const WEEK_SECONDS = 7 * 86_400;

/** Chat XP caps; shared with the mini-app so the rank ladder shows the real limits. */
export const CHAT_XP_LIMITS = { perMessage: 1, daily: 7, weekly: 52 } as const;

export function createXpOnMessage(opts: Options): MiddlewareFn<Context> {
  const xpPerMessage = opts.xpPerMessage ?? 1;
  const allowed = new Set(opts.allowedChatIds);
  return async (ctx, next) => {
    try {
      // Only genuine new messages earn XP — not edits, callback presses, etc.
      if (!('message' in ctx.update)) return next();
      if (!ctx.from || !ctx.chat) return next();
      if (!allowed.has(ctx.chat.id)) return next();

      const dKey = dayKey(ctx.from.id);
      const wKey = weekKey(ctx.from.id);
      const dCount = await opts.redis.incr(dKey);
      if (dCount === 1) await opts.redis.expire(dKey, DAY_SECONDS);
      const wCount = await opts.redis.incr(wKey);
      if (wCount === 1) await opts.redis.expire(wKey, WEEK_SECONDS);

      if (dCount <= opts.dailyLimit && wCount <= opts.weeklyLimit) {
        await opts.grant(ctx.from.id, xpPerMessage);
      }
    } catch (err) {
      logger.warn({ err }, 'xp-on-message: failed; continuing chain');
    }
    return next();
  };
}
