import { z } from 'zod';

import { bot } from '../core/bot';
import { logger } from '../core/observability';
import { db } from '../db/client';
import { getRolesForUser } from '../db/repos/user-roles';
import { recordAudit } from '../features/audit';
import { isStaff } from '../shared/user-status';

import { setRole } from './actions';
import { HttpError } from './http';

/**
 * Изгнание: человека убирают из всех чатов логова, где Гоблин Шеф владелец или админ, и бот
 * перестаёт ему отвечать. Бот выгоняет сразу там, где он сам админ; остальные чаты ждут
 * агента пайплайна (см. roster-cli.ts, режимы --expel-queue и --expel-done).
 */

export type ExpulsionAction = 'ban' | 'unban';

export interface ExpulsionState {
  id: number;
  at: string;
  /** Сколько чатов в работе всего и чем кончилось по каждому. */
  total: number;
  done: number;
  queued: number;
  failed: Array<{ title: string; note: string | null }>;
}

const BOT_PAUSE_MS = 80;
const pause = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

async function activeExpulsion(userId: number): Promise<{ id: number; created_at: Date } | null> {
  const row = await db('expulsions')
    .where('user_id', userId)
    .whereNull('lifted_at')
    .orderBy('id', 'desc')
    .first('id', 'created_at');
  return row ?? null;
}

export async function readExpulsion(userId: number): Promise<ExpulsionState | null> {
  const active = await activeExpulsion(userId);
  if (!active) return null;
  const rows: Array<{ status: string; note: string | null; title: string | null }> = await db(
    'expulsion_chats as work',
  )
    .leftJoin('chat_rosters as roster', 'roster.chat_id', 'work.chat_id')
    .where('work.expulsion_id', active.id)
    .select('work.status', 'work.note', 'roster.title');
  return {
    id: active.id,
    at: new Date(active.created_at).toISOString(),
    total: rows.length,
    done: rows.filter((row) => row.status === 'done').length,
    queued: rows.filter((row) => row.status === 'queued').length,
    failed: rows
      .filter((row) => row.status === 'failed')
      .map((row) => ({ title: row.title ?? 'чат', note: row.note })),
  };
}

/**
 * Бот пробует сам, не дожидаясь агента: там, где он админ с правом банить, человек вылетает
 * в ту же минуту. Где не вышло, строка остаётся в очереди агента.
 */
async function tryWithBot(input: {
  expulsionId: number;
  userId: number;
  action: ExpulsionAction;
}): Promise<void> {
  const rows: Array<{ id: number; chat_id: string }> = await db('expulsion_chats')
    .where({ expulsion_id: input.expulsionId, status: 'queued', action: input.action })
    .select('id', 'chat_id');
  for (const row of rows) {
    try {
      if (input.action === 'ban') await bot.telegram.banChatMember(row.chat_id, input.userId);
      else await bot.telegram.unbanChatMember(row.chat_id, input.userId, { only_if_banned: true });
      await markDone({ id: row.id, via: 'bot' });
    } catch {
      // Бот в этом чате не админ или не состоит: чат остаётся агенту.
    }
    await pause(BOT_PAUSE_MS);
  }
}

async function markDone(input: { id: number; via: 'bot' | 'chef' }): Promise<void> {
  const [row]: Array<{ expulsion_id: number; chat_id: string; action: string }> = await db(
    'expulsion_chats',
  )
    .where({ id: input.id, status: 'queued' })
    .update({ status: 'done', via: input.via, note: null, done_at: db.fn.now() })
    .returning(['expulsion_id', 'chat_id', 'action']);
  if (!row || row.action !== 'ban') return;
  // Состав перечитывается раз в сутки; выгнанного убираем из него сразу.
  const expulsion = await db('expulsions').where('id', row.expulsion_id).first('user_id');
  await db('chat_members')
    .where({ chat_id: row.chat_id, user_id: expulsion.user_id })
    .whereNull('gone_at')
    .update({ gone_at: db.fn.now() });
}

export async function expel(input: { actorId: number; userId: number }): Promise<ExpulsionState> {
  const { actorId, userId } = input;
  if (actorId === userId) throw new HttpError(403, 'self', 'Себя выгнать нельзя');
  const [roles, owner, known] = await Promise.all([
    getRolesForUser(db, userId),
    db('chat_members').where({ user_id: userId, role: 'creator' }).whereNull('gone_at').first('id'),
    db('users').where('id', userId).first('id'),
  ]);
  if (isStaff(roles)) throw new HttpError(403, 'staff', 'Совет не выгоняют: сначала сними роль');
  if (owner) throw new HttpError(403, 'owner', 'Это владелец одного из чатов логова');
  if (await activeExpulsion(userId)) throw new HttpError(409, 'expelled', 'Он уже выгнан');
  const chats: Array<{ chat_id: string }> = await db('chat_rosters')
    .where('readable', true)
    .select('chat_id');
  if (!chats.length) throw new HttpError(409, 'no_rosters', 'Составы чатов ещё не прочитаны');

  // Блокировка в боте идёт той же дорогой, что кнопка «Заблокировать»: с проверкой рангов.
  if (known && !roles.includes('banned')) {
    await setRole({ actorId, userId, role: 'banned', grant: true });
  }
  const expulsionId = await db.transaction(async (trx) => {
    const [created]: Array<{ id: number }> = await trx('expulsions')
      .insert({ user_id: userId, actor_id: actorId })
      .returning('id');
    if (!created) throw new Error('expulsion row was not created');
    await trx('expulsion_chats').insert(
      chats.map((chat) => ({ expulsion_id: created.id, chat_id: chat.chat_id, action: 'ban' })),
    );
    return created.id;
  });
  await recordAudit({
    actorId,
    kind: 'roles',
    action: 'member.expel',
    target: { type: 'member', id: userId },
    detail: { chats: chats.length },
  });
  void tryWithBot({ expulsionId, userId, action: 'ban' }).catch((err: unknown) =>
    logger.error({ err, expulsionId }, 'expulsion: bot pass failed'),
  );
  const state = await readExpulsion(userId);
  if (!state) throw new Error('expulsion vanished');
  return state;
}

/**
 * Снять изгнание: запреты в чатах снимаются, бот снова отвечает. В чаты человек сам не
 * вернётся — ему заново нужны ключи.
 */
export async function pardon(input: { actorId: number; userId: number }): Promise<void> {
  const { actorId, userId } = input;
  const active = await activeExpulsion(userId);
  if (!active) throw new HttpError(409, 'not_expelled', 'Он не выгнан');
  const roles = await getRolesForUser(db, userId);
  if (roles.includes('banned')) await setRole({ actorId, userId, role: 'banned', grant: false });
  await db.transaction(async (trx) => {
    await trx('expulsions')
      .where('id', active.id)
      .update({ lifted_at: trx.fn.now(), lifted_by: actorId });
    // До чего агент не дошёл, того и снимать не надо.
    await trx('expulsion_chats').where({ expulsion_id: active.id, status: 'queued' }).delete();
    await trx('expulsion_chats')
      .where({ expulsion_id: active.id })
      .update({ action: 'unban', status: 'queued', via: null, note: null, done_at: null });
  });
  await recordAudit({
    actorId,
    kind: 'roles',
    action: 'member.pardon',
    target: { type: 'member', id: userId },
    detail: {},
  });
  void tryWithBot({ expulsionId: active.id, userId, action: 'unban' }).catch((err: unknown) =>
    logger.error({ err, expulsionId: active.id }, 'expulsion: bot unban pass failed'),
  );
}

// ── очередь агента ───────────────────────────────────────────────────────────

export interface QueueEntry {
  id: number;
  chatId: string;
  userId: number;
  action: ExpulsionAction;
  /** По нему агент находит человека в телеграме, если тот не встретился ему в чатах. */
  username: string | null;
  /** Чат, где человека видели: агент читает его участников, чтобы получить доступ к аккаунту. */
  seenIn: string | null;
}

export async function expulsionQueue(): Promise<QueueEntry[]> {
  const rows: Array<{ id: number; chat_id: string; user_id: string; action: ExpulsionAction }> =
    await db('expulsion_chats as work')
      .join('expulsions as expulsion', 'expulsion.id', 'work.expulsion_id')
      .where('work.status', 'queued')
      .orderBy('work.id')
      .select('work.id', 'work.chat_id', 'expulsion.user_id', 'work.action');
  const userIds = [...new Set(rows.map((row) => Number(row.user_id)))];
  const seen: Array<{
    user_id: string;
    chat_id: string;
    username: string | null;
    gone_at: Date | null;
  }> = userIds.length
    ? await db('chat_members as member')
        .join('chat_rosters as roster', 'roster.chat_id', 'member.chat_id')
        .whereIn('member.user_id', userIds)
        .where('roster.readable', true)
        .orderBy('member.seen_at', 'desc')
        .select('member.user_id', 'member.chat_id', 'member.username', 'member.gone_at')
    : [];
  // Сначала чаты, где человек сидит прямо сейчас: оттуда его надо убрать первым делом.
  const sitting = new Set(
    seen.filter((row) => row.gone_at === null).map((row) => `${row.user_id}|${row.chat_id}`),
  );
  rows.sort(
    (left, right) =>
      Number(sitting.has(`${right.user_id}|${right.chat_id}`)) -
      Number(sitting.has(`${left.user_id}|${left.chat_id}`)),
  );
  const hint = new Map<number, { seenIn: string; username: string | null }>();
  for (const row of seen) {
    const userId = Number(row.user_id);
    if (!hint.has(userId)) hint.set(userId, { seenIn: row.chat_id, username: row.username });
  }
  return rows.map((row) => ({
    id: row.id,
    chatId: row.chat_id,
    userId: Number(row.user_id),
    action: row.action,
    username: hint.get(Number(row.user_id))?.username ?? null,
    seenIn: hint.get(Number(row.user_id))?.seenIn ?? null,
  }));
}

export const QueueReport = z.object({
  results: z
    .array(
      z.object({
        id: z.number().int().positive(),
        ok: z.boolean(),
        note: z.string().max(200).nullable(),
      }),
    )
    .max(2000),
});

export async function recordQueueReport(input: z.infer<typeof QueueReport>): Promise<string> {
  let done = 0;
  let failed = 0;
  for (const result of input.results) {
    if (result.ok) {
      await markDone({ id: result.id, via: 'chef' });
      done += 1;
    } else {
      failed += await db('expulsion_chats')
        .where({ id: result.id, status: 'queued' })
        .update({ status: 'failed', via: 'chef', note: result.note, done_at: db.fn.now() });
    }
  }
  return `expulsions: done ${done}, failed ${failed}`;
}
