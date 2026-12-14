import { Markup, type Telegram } from 'telegraf';

import { logger } from '../../core/observability';
import { router } from '../../core/router';
import { db } from '../../db/client';
import { recordAudit } from '../audit';
import { grantCollectionAccess, hasCollectionAccess } from '../collections/access';
import { deliverCollectionKey } from '../collections/keys';
import { XP_FOR_KICKSTARTER_PURCHASE } from '../kickstarters/service';
import { dispatchNotifications, grantXpInTrx } from '../loyalty';
import { homeButton } from '../onboarding/menus';
import { grantPlusScrollInTrx } from '../scrolls/rewards';
import { subscriptionsCallback } from '../subscriptions/schemas';

import { deliverAccessKeys } from './invite-delivery';
import { entitledTiers, xpForSubscriptionPayment } from './service';

/**
 * Решение по переводу СБП — одно на бот и админку: кнопки в чате совета и
 * админка зовут эти функции, поэтому след у решения одинаковый (ключи, опыт,
 * сообщение человеку, запись в журнал).
 */

type Tier = 'regular' | 'plus';

type DecidedStatus = 'already_completed' | 'already_rejected' | 'already_closed' | 'not_found';

export type SbpConfirmResult =
  | { status: 'confirmed'; userId: number; period: string | null; tier: Tier | null }
  | { status: 'already_owned'; userId: number; period: string | null }
  | { status: DecidedStatus };

export type SbpRejectResult =
  | { status: 'rejected'; userId: number; period: string | null }
  | { status: DecidedStatus };

export type SbpCloseResult = { status: 'closed'; userId: number } | { status: DecidedStatus };

interface ClaimedRow {
  user_id: number;
  period: string | null;
  subscription_type: Tier | null;
  collection_id: number | null;
}

/** За что заявка — для журнала: месяц с уровнем или коллекция. */
async function subjectOf(row: ClaimedRow): Promise<Record<string, unknown>> {
  if (!row.collection_id) return { period: row.period, tier: row.subscription_type };
  const collection = await db('collections').where('id', row.collection_id).first('studio');
  return { collection: collection?.studio ?? `№${row.collection_id}` };
}

/**
 * Зачёт перевода за коллекцию: право войти и ключ в личку. Строка уже захвачена и стоит
 * в completed; если доступ у человека есть, возвращаем её в failed — перевод вернёт совет.
 */
async function confirmCollectionSbp(input: {
  paymentId: number;
  actorId: number;
  telegram: Telegram;
  userId: number;
  collectionId: number;
  amount: number;
}): Promise<SbpConfirmResult> {
  const { paymentId, userId, collectionId } = input;
  const collection = await db('collections').where('id', collectionId).first('studio');
  const studio: string = collection?.studio ?? `№${collectionId}`;
  const owned = await hasCollectionAccess(db, { userId, collectionId });
  if (owned || !collection) {
    await db('payment_tracking').where('id', paymentId).update({ status: 'failed' });
    await recordAudit({
      actorId: input.actorId,
      kind: 'sbp',
      action: 'sbp.already_owned',
      target: { type: 'member', id: userId },
      detail: { paymentId, collection: studio },
    });
    try {
      await input.telegram.sendMessage(
        userId,
        `🪙 Совет глянул твой скрин за коллекцию «${studio}» — а доступ у тебя уже есть. Второй раз в книгу не запишу. Насчёт перевода совет сам с тобой свяжется — жди.`,
        Markup.inlineKeyboard([[homeButton()]]),
      );
    } catch (dmErr) {
      logger.warn({ dmErr, paymentId, userId }, 'sbp confirm: DM failed');
    }
    return { status: 'already_owned', userId, period: null };
  }
  // Доступ и опыт — одной транзакцией, как у покупки за звёзды.
  const xp = await db.transaction(async (trx) => {
    await grantCollectionAccess(trx, { userId, collectionId, source: 'sbp', paymentId });
    return grantXpInTrx(trx, {
      userId,
      amount: XP_FOR_KICKSTARTER_PURCHASE,
      source: 'payment_col',
      externalId: `sbp:${paymentId}`,
      description: `SBP коллекция #${collectionId}`,
    });
  });
  dispatchNotifications(userId, xp, 'payment_col');
  await recordAudit({
    actorId: input.actorId,
    kind: 'sbp',
    action: 'sbp.confirm',
    target: { type: 'member', id: userId },
    detail: { paymentId, collection: studio, amount: input.amount },
  });
  await deliverCollectionKey({ telegram: input.telegram, userId, collectionId });
  return { status: 'confirmed', userId, period: null, tier: null };
}

async function decidedStatus(paymentId: number): Promise<DecidedStatus> {
  const existing = await db('payment_tracking').where('id', paymentId).first('status');
  if (!existing) return 'not_found';
  if (existing.status === 'completed') return 'already_completed';
  return existing.status === 'closed' ? 'already_closed' : 'already_rejected';
}

/**
 * Перевод, который совет провёл руками: убрать из ждущих, ничего не выдавая
 * и ничего не сообщая человеку. Месяц, если надо, выдают отдельно.
 */
export async function closeSbp(input: {
  paymentId: number;
  actorId: number;
}): Promise<SbpCloseResult> {
  const { paymentId } = input;
  const claimed = await db('payment_tracking')
    .where({ id: paymentId, status: 'pending' })
    .update({ status: 'closed' })
    .returning(['user_id', 'period', 'subscription_type', 'collection_id']);
  if (claimed.length === 0) return { status: await decidedStatus(paymentId) };

  const row = claimed[0] as ClaimedRow;
  const userId = Number(row.user_id);
  await recordAudit({
    actorId: input.actorId,
    kind: 'sbp',
    action: 'sbp.close',
    target: { type: 'member', id: userId },
    detail: { paymentId, ...(await subjectOf(row)) },
  });
  return { status: 'closed', userId };
}

export async function confirmSbp(input: {
  paymentId: number;
  actorId: number;
  telegram: Telegram;
}): Promise<SbpConfirmResult> {
  const { paymentId } = input;
  const result = await db.transaction(async (trx) => {
    // Стабильный chargeId на строку: частичный UNIQUE (миграция 019) страхует захват ниже.
    const chargeId = `sbp:${paymentId}`;

    // Атомарный захват: из двух одновременных решений проходит первое.
    const claimed = await trx('payment_tracking')
      .where({ id: paymentId, status: 'pending' })
      .update({
        status: 'completed',
        telegram_payment_charge_id: chargeId,
        completed_at: trx.fn.now(),
      })
      .returning(['user_id', 'period', 'subscription_type', 'type', 'amount', 'collection_id']);

    if (claimed.length === 0) return { ok: false as const, reason: 'decided' as const };
    const collectionId = (claimed[0] as { collection_id: number | null }).collection_id;
    if (collectionId) {
      return {
        ok: false as const,
        reason: 'collection' as const,
        userId: Number((claimed[0] as { user_id: number }).user_id),
        collectionId,
        amount: Number((claimed[0] as { amount: number | string }).amount),
      };
    }

    const row = claimed[0] as {
      user_id: number;
      period: string;
      subscription_type: Tier;
      type: string;
      amount: number | string;
    };

    // Заявка может висеть днями, а человек тем временем купит тот же месяц
    // звёздами. Второй раз не выдаём: строка в failed, совет возвращает перевод.
    const ownedRows = await trx('user_groups')
      .where({ user_id: row.user_id, period: row.period })
      .select('type');
    const ownedTypes = new Set(ownedRows.map((owned: { type: string }) => owned.type));
    if (
      ownedTypes.has('plus') ||
      (row.subscription_type === 'regular' && ownedTypes.has('regular'))
    ) {
      await trx('payment_tracking').where('id', paymentId).update({ status: 'failed' });
      return {
        ok: false as const,
        reason: 'already_owned' as const,
        userId: Number(row.user_id),
        period: row.period,
        tier: row.subscription_type,
      };
    }

    // Расширенный включает обычный — как и при оплате звёздами в payments/service.ts.
    const grantTiers = entitledTiers(row.subscription_type);
    await trx('user_groups')
      .insert(grantTiers.map((type) => ({ user_id: row.user_id, period: row.period, type })))
      .onConflict(['user_id', 'period', 'type'])
      .ignore();
    await trx('months')
      .where({ period: row.period, type: row.subscription_type })
      .increment('counter_paid', 1);

    const xp = await grantXpInTrx(trx, {
      userId: Number(row.user_id),
      amount: xpForSubscriptionPayment(row.type, row.subscription_type),
      source: 'payment_sub_sbp',
      externalId: chargeId,
      description: `SBP ${row.type === 'old' ? 'старый архив' : 'подписка'} ${row.subscription_type} за ${row.period}`,
    });
    const plusScrolls =
      row.subscription_type === 'plus'
        ? await grantPlusScrollInTrx(trx, { userId: Number(row.user_id), period: row.period })
        : [];
    return {
      ok: true as const,
      userId: Number(row.user_id),
      period: row.period,
      tier: row.subscription_type,
      amount: Number(row.amount),
      xp: { ...xp, scrolls: [...(xp.scrolls ?? []), ...plusScrolls] },
    };
  });

  if (!result.ok && result.reason === 'decided') {
    return { status: await decidedStatus(paymentId) };
  }
  if (!result.ok && result.reason === 'collection') {
    return confirmCollectionSbp({
      paymentId,
      actorId: input.actorId,
      telegram: input.telegram,
      userId: result.userId,
      collectionId: result.collectionId,
      amount: result.amount,
    });
  }

  if (!result.ok) {
    await recordAudit({
      actorId: input.actorId,
      kind: 'sbp',
      action: 'sbp.already_owned',
      target: { type: 'member', id: result.userId },
      detail: { paymentId, period: result.period, tier: result.tier },
    });
    try {
      await input.telegram.sendMessage(
        result.userId,
        `🪙 Совет глянул твой скрин за ${result.period} — а этот архив у тебя уже есть, звёздами взят. Второй раз в книгу не запишу. Насчёт перевода совет сам с тобой свяжется — жди.`,
        Markup.inlineKeyboard([[homeButton()]]),
      );
    } catch (dmErr) {
      logger.warn({ dmErr, paymentId, userId: result.userId }, 'sbp confirm: DM failed');
    }
    return { status: 'already_owned', userId: result.userId, period: result.period };
  }

  dispatchNotifications(result.userId, result.xp, 'payment_sub_sbp');
  await recordAudit({
    actorId: input.actorId,
    kind: 'sbp',
    action: 'sbp.confirm',
    target: { type: 'member', id: result.userId },
    detail: { paymentId, period: result.period, tier: result.tier, amount: result.amount },
  });
  // Ключи от архива (и от общей группы при первой оплате) — та же доставка, что у звёзд.
  await deliverAccessKeys({
    telegram: input.telegram,
    userId: result.userId,
    period: result.period,
    types: entitledTiers(result.tier),
  });
  return { status: 'confirmed', userId: result.userId, period: result.period, tier: result.tier };
}

export async function rejectSbp(input: {
  paymentId: number;
  actorId: number;
  telegram: Telegram;
}): Promise<SbpRejectResult> {
  const { paymentId } = input;
  // Захват, как у зачёта: отклонить можно только ждущую строку, поэтому старая
  // карточка-дубль не превратит зачтённый перевод в отклонённый.
  const claimed = await db('payment_tracking')
    .where({ id: paymentId, status: 'pending' })
    .update({ status: 'failed' })
    .returning(['user_id', 'period', 'subscription_type', 'collection_id']);
  if (claimed.length === 0) return { status: await decidedStatus(paymentId) };

  const row = claimed[0] as ClaimedRow;
  const userId = Number(row.user_id);
  const subject = await subjectOf(row);
  await recordAudit({
    actorId: input.actorId,
    kind: 'sbp',
    action: 'sbp.reject',
    target: { type: 'member', id: userId },
    detail: { paymentId, ...subject },
  });
  if (row.collection_id) {
    try {
      await input.telegram.sendMessage(
        userId,
        `⚖️ Совет глянул твой скрин за коллекцию «${String(subject.collection)}» — и не зачёл. Проверь перевод и сумму, потом неси новый скрин: кнопка перевода в логове, во вкладке «Коллекции».`,
        Markup.inlineKeyboard([[homeButton()]]),
      );
    } catch (dmErr) {
      logger.warn({ dmErr, paymentId, userId }, 'sbp reject: DM failed');
    }
    return { status: 'rejected', userId, period: null };
  }
  try {
    await input.telegram.sendMessage(
      userId,
      `⚖️ Совет глянул твой скрин за ${row.period} — и не зачёл. Проверь перевод и сумму, потом неси новый скрин.`,
      Markup.inlineKeyboard([
        [
          Markup.button.callback(
            '🪙 Снова к покупке',
            router.encode(subscriptionsCallback, { a: 'subOpen' }),
          ),
        ],
        [homeButton()],
      ]),
    );
  } catch (dmErr) {
    logger.warn({ dmErr, paymentId, userId }, 'sbp reject: DM failed');
  }
  return { status: 'rejected', userId, period: row.period };
}
