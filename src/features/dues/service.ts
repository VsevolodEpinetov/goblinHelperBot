import { featureConfig } from '../../core/config';
import { logger } from '../../core/observability';
import { db } from '../../db/client';
import { hasAllArchiveAccess, isApprovedMember } from '../../shared/user-status';

import { reminderNow, type ReminderStage } from './schedule';

/**
 * Неоплаченный месяц. Должник — тот, кто сидит в общей группе и не взял текущий месяц:
 * с ушедших и новичков спрашивать нечего. Совет и друзья логова считаются оплатившими.
 */

export type ReminderStatus = 'sending' | 'sent' | 'failed';

export interface ReminderTrace {
  stage: ReminderStage;
  status: ReminderStatus;
  note: string | null;
  at: string;
}

export interface Debtor {
  userId: number;
  /** Последний оплаченный месяц не позже текущего. */
  lastPeriod: string | null;
  /** Перевод по СБП за этот месяц ждёт решения совета. */
  transferPending: boolean;
  /** Отсрочка действует по этот месяц включительно; истёкших здесь нет. */
  deferredUntil: string | null;
  reminders: ReminderTrace[];
}

const PAUSE_MS = 60; // ниже лимита Bot API в 30 сообщений в секунду

export async function listDebtors(period: string): Promise<Debtor[]> {
  const mainGroupId = featureConfig().mainGroupId;
  if (!mainGroupId) return [];
  const members: Array<{ user_id: string }> = await db('chat_members')
    .where({ chat_id: mainGroupId, is_bot: false })
    .whereNull('gone_at')
    .select('user_id');
  const ids = members.map((row) => Number(row.user_id));
  const [roles, groups, transfers, deferrals, reminders] = await Promise.all([
    db('user_roles').whereIn('user_id', ids).select('user_id', 'role'),
    db('user_groups').whereIn('user_id', ids).select('user_id', 'period'),
    db('payment_tracking')
      .whereIn('user_id', ids)
      .where({ source: 'sbp', status: 'pending', period })
      .select('user_id'),
    db('due_deferrals')
      .whereIn('user_id', ids)
      .where('until_period', '>=', period)
      .select('user_id', 'until_period'),
    db('due_reminders').where({ period }).orderBy('at').select(),
  ]);
  const rowsOf = <Row extends { user_id: string }>(rows: Row[], userId: number): Row[] =>
    rows.filter((row) => Number(row.user_id) === userId);

  return ids.flatMap((userId) => {
    const own = rowsOf(roles as Array<{ user_id: string; role: string }>, userId).map(
      (row) => row.role,
    );
    const periods = rowsOf(groups as Array<{ user_id: string; period: string }>, userId).map(
      (row) => row.period,
    );
    if (!isApprovedMember(own) || hasAllArchiveAccess(own) || own.includes('banned')) return [];
    if (periods.includes(period)) return [];
    const deferral = rowsOf(
      deferrals as Array<{ user_id: string; until_period: string }>,
      userId,
    )[0];
    return [
      {
        userId,
        lastPeriod:
          periods
            .filter((paid) => paid < period)
            .sort()
            .pop() ?? null,
        transferPending: rowsOf(transfers as Array<{ user_id: string }>, userId).length > 0,
        deferredUntil: deferral?.until_period ?? null,
        reminders: rowsOf(
          reminders as Array<{
            user_id: string;
            stage: ReminderStage;
            status: ReminderStatus;
            note: string | null;
            at: Date;
          }>,
          userId,
        ).map((row) => ({
          stage: row.stage,
          status: row.status,
          note: row.note,
          at: new Date(row.at).toISOString(),
        })),
      },
    ];
  });
}

export async function readDeferral(userId: number, period: string): Promise<string | null> {
  const row = await db('due_deferrals')
    .where('user_id', userId)
    .where('until_period', '>=', period)
    .first('until_period');
  return row?.until_period ?? null;
}

export async function setDeferral(input: {
  actorId: number;
  userId: number;
  until: string | null;
}): Promise<void> {
  if (!input.until) {
    await db('due_deferrals').where('user_id', input.userId).delete();
    return;
  }
  await db('due_deferrals')
    .insert({ user_id: input.userId, until_period: input.until, actor_id: input.actorId })
    .onConflict('user_id')
    .merge({ until_period: input.until, actor_id: input.actorId, at: db.fn.now() });
}

export async function remindersOn(): Promise<boolean> {
  const row = await db('due_settings').where('id', 1).first('reminders_on');
  return Boolean(row?.reminders_on);
}

export async function switchReminders(on: boolean): Promise<void> {
  await db('due_settings').insert({ id: 1, reminders_on: on }).onConflict('id').merge();
}

/** Месяц продаётся, когда у него есть обычный канал: до этого звать платить некуда. */
export async function isOnSale(period: string): Promise<boolean> {
  const row = await db('months')
    .where({ period, type: 'regular' })
    .whereNotNull('chat_id')
    .first('chat_id');
  return Boolean(row);
}

/** Кому уйдёт напоминание: без отсрочки, без перевода на проверке и ещё не получал его. */
export const awaitsReminder = (debtor: Debtor, stage: ReminderStage): boolean =>
  !debtor.deferredUntil &&
  !debtor.transferPending &&
  !debtor.reminders.some((trace) => trace.stage === stage);

/** Почему телеграм не принял сообщение навсегда; null — сбой временный, можно повторить. */
function refusalNote(err: unknown): string | null {
  const code = (err as { response?: { error_code?: number } }).response?.error_code;
  if (code === 403) return 'заблокировал бота';
  if (code === 400) return 'телеграм не нашёл с ним переписки';
  return null;
}

export type SendReminder = (input: { userId: number; text: string }) => Promise<unknown>;

export async function sendDueReminders(input: {
  send: SendReminder;
  now?: Date;
}): Promise<{ sent: number; failed: number }> {
  const result = { sent: 0, failed: 0 };
  const due = reminderNow(input.now ?? new Date());
  if (!due || !(await remindersOn())) return result;
  const { period, reminder } = due;
  if (!(await isOnSale(period))) {
    logger.warn({ period }, 'dues: у месяца нет канала, напоминания ждут');
    return result;
  }
  const debtors = (await listDebtors(period)).filter((debtor) =>
    awaitsReminder(debtor, reminder.stage),
  );
  for (const { userId } of debtors) {
    const key = { user_id: userId, period, stage: reminder.stage };
    // Строка занимается до отправки: упавший посередине бот не напомнит человеку дважды.
    const claimed = await db('due_reminders')
      .insert({ ...key, status: 'sending' })
      .onConflict(['user_id', 'period', 'stage'])
      .ignore()
      .returning('user_id');
    if (!claimed.length) continue;
    try {
      await input.send({ userId, text: reminder.text });
    } catch (err) {
      const note = refusalNote(err);
      if (!note) {
        await db('due_reminders').where(key).delete();
        logger.warn({ err, userId }, 'dues: телеграм не ответил, остальным напомним позже');
        break;
      }
      await db('due_reminders').where(key).update({ status: 'failed', note });
      result.failed += 1;
      continue;
    }
    await db('due_reminders').where(key).update({ status: 'sent', at: db.fn.now() });
    result.sent += 1;
    await new Promise((resolve) => setTimeout(resolve, PAUSE_MS));
  }
  if (result.sent || result.failed) {
    logger.info({ period, stage: reminder.stage, ...result }, 'dues: напоминания отправлены');
  }
  return result;
}
