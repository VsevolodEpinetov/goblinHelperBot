import { Markup } from 'telegraf';

import { bot } from '../core/bot';
import { logger } from '../core/observability';
import { db } from '../db/client';
import { getRolesForUser } from '../db/repos/user-roles';
import {
  adminGrantAchievement,
  adminGrantRole,
  adminRemoveRole,
  adminGrantScroll,
  isKnownRole,
} from '../features/admin/service';
import { recordAudit } from '../features/audit';
import { sendTrophyNotification } from '../features/loyalty/notifications';
import { homeRow } from '../features/onboarding/menus';
import { approve, reject } from '../features/onboarding/service';
import { deliverAccessKeys } from '../features/payments/invite-delivery';
import { closeSbp, confirmSbp, rejectSbp } from '../features/payments/sbp-review';
import { entitledTiers } from '../features/payments/service';
import { grantMonth, revokeMonth } from '../features/subscriptions/repo';

import { HttpError } from './http';

/**
 * Действия совета из админки. Каждое — вызов того же сервиса, что у кнопки
 * в боте, плюс запись в журнал. Своих сообщений людям админка не пишет.
 */

type Tier = 'regular' | 'plus';

const ALREADY_DECIDED = 'Решение уже вынесено — обнови страницу';

export async function decideApplication(input: {
  actorId: number;
  id: number;
  verdict: 'approve' | 'reject';
}): Promise<void> {
  const result =
    input.verdict === 'approve'
      ? await approve(input.id, input.actorId)
      : await reject(input.id, input.actorId);
  if (result === 'not_found') throw new HttpError(404, 'not_found', 'Заявка не найдена');
  if (result === 'not_pending') throw new HttpError(409, 'decided', ALREADY_DECIDED);
}

export async function decideSbp(input: {
  actorId: number;
  id: number;
  verdict: 'confirm' | 'reject' | 'close';
}): Promise<{ alreadyOwned: boolean }> {
  const args = { paymentId: input.id, actorId: input.actorId, telegram: bot.telegram };
  const result =
    input.verdict === 'confirm'
      ? await confirmSbp(args)
      : input.verdict === 'reject'
        ? await rejectSbp(args)
        : await closeSbp(args);
  if (result.status === 'not_found') throw new HttpError(404, 'not_found', 'Перевод не найден');
  if (
    result.status === 'already_completed' ||
    result.status === 'already_rejected' ||
    result.status === 'already_closed'
  ) {
    throw new HttpError(409, 'decided', ALREADY_DECIDED);
  }
  return { alreadyOwned: result.status === 'already_owned' };
}

async function actorParty(actorId: number) {
  return { id: actorId, roles: await getRolesForUser(db, actorId) };
}

/** Ошибки политики ролей бот пишет для чата — с эмодзи и «указом совета». Сюда — суть. */
function roleRefusal(err: unknown): never {
  const text = err instanceof Error ? err.message : '';
  if (text.includes('Свои роли')) throw new HttpError(403, 'self', 'Свои роли менять нельзя');
  if (text.includes('не ниже твоей')) throw new HttpError(403, 'rank', 'Эта роль не ниже твоей');
  if (text.includes('рангом не ниже'))
    throw new HttpError(403, 'rank', 'Этот человек рангом не ниже тебя');
  throw err;
}

export async function setRole(input: {
  actorId: number;
  userId: number;
  role: string;
  grant: boolean;
}): Promise<void> {
  if (!isKnownRole(input.role)) throw new HttpError(400, 'role', 'Такой роли нет');
  const actor = await actorParty(input.actorId);
  let changed: boolean;
  try {
    changed = input.grant
      ? await adminGrantRole(actor, input.userId, input.role)
      : await adminRemoveRole(actor, input.userId, input.role);
  } catch (err) {
    roleRefusal(err);
  }
  if (!changed) return;
  await recordAudit({
    actorId: input.actorId,
    kind: 'roles',
    action: input.grant ? 'role.grant' : 'role.remove',
    target: { type: 'member', id: input.userId },
    detail: { role: input.role },
  });
}

export async function setMonth(input: {
  actorId: number;
  userId: number;
  period: string;
  tier: Tier;
  grant: boolean;
}): Promise<{ keysSent: boolean }> {
  if (!input.grant) {
    const removed = await revokeMonth(db, input.userId, input.period, input.tier);
    if (removed) {
      await recordAudit({
        actorId: input.actorId,
        kind: 'months',
        action: 'month.revoke',
        target: { type: 'member', id: input.userId },
        detail: { period: input.period, tier: input.tier },
      });
    }
    return { keysSent: false };
  }
  // Расширенный открывает и обычный — как при оплате.
  const granted: Tier[] = [];
  for (const tier of entitledTiers(input.tier)) {
    if (await grantMonth(db, input.userId, input.period, tier)) granted.push(tier);
  }
  if (granted.length === 0) throw new HttpError(409, 'owned', 'Этот месяц у человека уже открыт');
  await recordAudit({
    actorId: input.actorId,
    kind: 'months',
    action: 'month.grant',
    target: { type: 'member', id: input.userId },
    detail: { period: input.period, tier: input.tier, granted },
  });
  await deliverAccessKeys({
    telegram: bot.telegram,
    userId: input.userId,
    period: input.period,
    types: granted,
  });
  return { keysSent: true };
}

export const SCROLL_GRANT_MAX = 10;

export async function grantScroll(input: {
  actorId: number;
  userId: number;
  kind: 'common' | 'rare';
  amount: number;
}): Promise<{ balance: number }> {
  if (!Number.isInteger(input.amount) || input.amount < 1 || input.amount > SCROLL_GRANT_MAX) {
    throw new HttpError(400, 'amount', `Можно от 1 до ${SCROLL_GRANT_MAX}`);
  }
  const balance = await adminGrantScroll(input.userId, input.kind, input.amount);
  await recordAudit({
    actorId: input.actorId,
    kind: 'scrolls',
    action: 'scroll.grant',
    target: { type: 'member', id: input.userId },
    detail: { kind: input.kind, amount: input.amount, balance },
  });
  // Тот же текст, что у выдачи из бота: свитки иначе невидимы.
  try {
    await bot.telegram.sendMessage(
      input.userId,
      `📜 Совет отсыпал тебе свитков: +${input.amount}, всего в запасе ${balance}. Трать на кикстартеры — добыча сама себя не заберёт.`,
      Markup.inlineKeyboard([homeRow()]),
    );
  } catch (err) {
    logger.warn({ err, userId: input.userId }, 'admin: сообщение о свитках не доставлено');
  }
  return { balance };
}

/** Руками выдаются только эти два; остальные трофеи бот вешает сам по порогам. */
export const MANUAL_TROPHIES = ['sbp_payment', 'years_of_service'] as const;

export async function grantTrophy(input: {
  actorId: number;
  userId: number;
  key: (typeof MANUAL_TROPHIES)[number];
}): Promise<void> {
  const result = await adminGrantAchievement(input.userId, input.key);
  if (result.alreadyHad) throw new HttpError(409, 'owned', 'Этот трофей у человека уже есть');
  await recordAudit({
    actorId: input.actorId,
    kind: 'trophies',
    action: 'trophy.grant',
    target: { type: 'member', id: input.userId },
    detail: { key: input.key },
  });
  await sendTrophyNotification(input.userId, input.key);
}
