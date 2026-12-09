import type { DbConn } from '../../db/client';

import { autopilotConfig, isQuietHour, type Surface } from './config';
import { countPostedSince, getState, lastPostedAt, logEvent, spendSince, setState } from './repo';

/**
 * Гварды живут в коде, а не в промпте. Промпт можно уговорить, лимит — нельзя.
 * Каждый отказ пишется в `autopilot_events`: иначе тишина от сработавшего
 * лимита неотличима от тишины из-за поломки.
 */

export type MuteScope = 'all' | 'chat' | 'posts';

interface MuteState {
  scope: MuteScope;
  until: string; // ISO
}

const MUTE_KEY = 'mute';

export async function setMute(conn: DbConn, scope: MuteScope, until: Date): Promise<void> {
  await setState(conn, MUTE_KEY, { scope, until: until.toISOString() } satisfies MuteState);
}

export async function clearMute(conn: DbConn): Promise<void> {
  await setState(conn, MUTE_KEY, { scope: 'all', until: new Date(0).toISOString() });
}

export async function activeMute(conn: DbConn, now = new Date()): Promise<MuteState | null> {
  const state = await getState<MuteState>(conn, MUTE_KEY);
  if (!state) return null;
  return new Date(state.until) > now ? state : null;
}

export interface GuardResult {
  ok: boolean;
  reason?: string;
}

const allow: GuardResult = { ok: true };

async function block(
  conn: DbConn,
  reason: string,
  surface: Surface | undefined,
  detail: Record<string, unknown> = {},
): Promise<GuardResult> {
  await logEvent(conn, { kind: 'guard_block', surface, summary: reason, detail });
  return { ok: false, reason };
}

/** Общая проверка расхода — применяется до любого вызова модели. */
export async function canSpend(conn: DbConn, now = new Date()): Promise<GuardResult> {
  const cfg = autopilotConfig();
  const dayAgo = new Date(now.getTime() - 24 * 3600_000);
  const spent = await spendSince(conn, dayAgo);
  if (spent >= cfg.dailyUsdLimit) {
    return block(conn, `суточный лимит расхода исчерпан: $${spent.toFixed(2)}`, undefined, {
      spent,
      limit: cfg.dailyUsdLimit,
    });
  }
  return allow;
}

/** Можно ли публиковать пост на эту поверхность прямо сейчас. */
export async function canPublish(
  conn: DbConn,
  surface: Surface,
  now = new Date(),
): Promise<GuardResult> {
  const cfg = autopilotConfig();

  if (!cfg.enabled) return block(conn, 'автопилот выключен флагом', surface);

  const mute = await activeMute(conn, now);
  if (mute && (mute.scope === 'all' || mute.scope === 'posts')) {
    return block(conn, `глушилка активна до ${mute.until}`, surface, { mute });
  }

  if (isQuietHour(now, cfg)) {
    return block(conn, 'окно тишины: группа спит', surface);
  }

  const dayAgo = new Date(now.getTime() - 24 * 3600_000);
  const weekAgo = new Date(now.getTime() - 7 * 24 * 3600_000);
  const [perDay, perWeek, last] = await Promise.all([
    countPostedSince(conn, surface, dayAgo),
    countPostedSince(conn, surface, weekAgo),
    lastPostedAt(conn, surface),
  ]);

  if (perDay >= cfg.maxPostsPerDay[surface]) {
    return block(conn, `дневной потолок постов исчерпан (${perDay})`, surface, { perDay });
  }
  if (perWeek >= cfg.maxPostsPerWeek[surface]) {
    return block(conn, `недельный потолок постов исчерпан (${perWeek})`, surface, { perWeek });
  }
  if (last) {
    const minutes = (now.getTime() - last.getTime()) / 60_000;
    if (minutes < cfg.minMinutesBetweenPosts) {
      return block(
        conn,
        `слишком рано после прошлого поста (${Math.round(minutes)} мин)`,
        surface,
        { minutesSinceLast: Math.round(minutes) },
      );
    }
  }

  return canSpend(conn, now);
}

/**
 * Можно ли ответить в чате. Отдельно от постов: болтовню часто хочется
 * заглушить, не останавливая публикации.
 */
export async function canChat(
  conn: DbConn,
  counters: { repliesLastHour: number; repliesToday: number },
  now = new Date(),
): Promise<GuardResult> {
  const cfg = autopilotConfig();

  if (!cfg.persona.enabled) return { ok: false, reason: 'persona выключена' };

  const mute = await activeMute(conn, now);
  if (mute && (mute.scope === 'all' || mute.scope === 'chat')) {
    return block(conn, `глушилка болтовни активна до ${mute.until}`, 'group', { mute });
  }

  if (isQuietHour(now, cfg)) {
    return block(conn, 'окно тишины: ночью персона не пишет', 'group');
  }

  if (counters.repliesLastHour >= cfg.persona.maxRepliesPerHour) {
    return block(conn, `часовой лимит реплик исчерпан (${counters.repliesLastHour})`, 'group');
  }
  if (counters.repliesToday >= cfg.persona.maxRepliesPerDay) {
    return block(conn, `дневной лимит реплик исчерпан (${counters.repliesToday})`, 'group');
  }

  return canSpend(conn, now);
}
