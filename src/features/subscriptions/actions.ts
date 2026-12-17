import type { Context, Scenes } from 'telegraf';

import { logger } from '../../core/observability';
import { ensureApprovedMember } from '../../core/permissions';
import { router } from '../../core/router';
import { db } from '../../db/client';
import { formatPeriod, isHistoricalPeriod } from '../../shared/period';
import { SBP_SCENE_ID, sendStarsInvoice } from '../payments';

import { basePrice, isTestUser, oldBasePrice, upgradeBaseDelta } from './pricing';
import { getSubscriptionStatus } from './repo';
import { openBuyScreen, openOldArchiveMonth, openOldArchivesList } from './routes';
import { planMonthSbp, type MonthSbpRefusal } from './sbp-start';
import { subscriptionsCallback } from './schemas';

const SBP_CALLBACK_REFUSALS: Record<MonthSbpRefusal, string> = {
  not_allowed: 'СБП тебе пока не открыт — плати звёздами',
  owned: 'Этот архив у тебя уже есть',
  not_configured: 'SBP не настроен',
};

export function registerSubscriptionActions(): void {
  router.on(subscriptionsCallback, async (ctx, payload) => {
    if (!ctx.from) {
      await ctx.answerCbQuery?.();
      return;
    }
    const isTest = isTestUser(ctx.from.id);

    switch (payload.a) {
      case 'subOpen':
        if (!(await ensureApprovedMember(ctx as unknown as Context))) break;
        await openBuyScreen(ctx as unknown as Context);
        await ctx.answerCbQuery?.();
        break;
      case 'subOldList':
        if (!(await ensureApprovedMember(ctx as unknown as Context))) break;
        await openOldArchivesList(ctx as unknown as Context, payload.p ?? 0);
        await ctx.answerCbQuery?.();
        break;
      case 'subOldMonth':
        if (!(await ensureApprovedMember(ctx as unknown as Context))) break;
        await openOldArchiveMonth(ctx as unknown as Context, payload.year, payload.month);
        await ctx.answerCbQuery?.();
        break;
      case 'subOldBuy': {
        if (!(await ensureApprovedMember(ctx as unknown as Context))) break;
        const period = formatPeriod({ year: payload.year, month: payload.month });
        const status = await getSubscriptionStatus(db, ctx.from.id, period);
        const owned = status.hasPlus || (payload.tier === 'regular' && status.hasRegular);
        if (owned) {
          await ctx.answerCbQuery?.('Этот архив у тебя уже есть', { show_alert: true });
          break;
        }
        try {
          await sendStarsInvoice(
            ctx,
            { t: 'old', userId: ctx.from.id, period, tier: payload.tier },
            oldBasePrice(payload.tier),
            {
              title: `Старый архив за ${period}`,
              description: payload.tier === 'plus' ? 'Расширенный' : 'Обычный',
            },
            isTest,
          );
          await ctx.answerCbQuery?.();
        } catch (err) {
          logger.error({ err }, 'subOldBuy: invoice send failed');
          await ctx.answerCbQuery?.('Не удалось создать счёт', { show_alert: true });
        }
        break;
      }
      case 'subBuy': {
        if (!(await ensureApprovedMember(ctx as unknown as Context))) break;
        // Stale buy buttons survive the month flip — past months are sold
        // through the old-archives flow at the 3x price, not the fresh one.
        if (isHistoricalPeriod({ year: payload.year, month: payload.month })) {
          await ctx.answerCbQuery?.(
            'Этот месяц уже в старых архивах — цена там втрое дороже. Веду туда.',
            {
              show_alert: true,
            },
          );
          await openOldArchiveMonth(ctx as unknown as Context, payload.year, payload.month);
          break;
        }
        const period = formatPeriod({ year: payload.year, month: payload.month });
        const buyStatus = await getSubscriptionStatus(db, ctx.from.id, period);
        if (buyStatus.hasPlus || (payload.tier === 'regular' && buyStatus.hasRegular)) {
          await ctx.answerCbQuery?.('Этот архив у тебя уже есть', { show_alert: true });
          break;
        }
        try {
          await sendStarsInvoice(
            ctx,
            { t: 'sub', userId: ctx.from.id, period, tier: payload.tier },
            basePrice(payload.tier),
            {
              title: `Месячный архив за ${period}`,
              description: payload.tier === 'plus' ? 'Расширенный' : 'Обычный',
            },
            isTest,
          );
          await ctx.answerCbQuery?.();
        } catch (err) {
          logger.error({ err }, 'subBuy: invoice send failed');
          await ctx.answerCbQuery?.('Не удалось создать счёт', { show_alert: true });
        }
        break;
      }
      case 'subUpgrade': {
        if (!(await ensureApprovedMember(ctx as unknown as Context))) break;
        const period = formatPeriod({ year: payload.year, month: payload.month });
        const upStatus = await getSubscriptionStatus(db, ctx.from.id, period);
        if (upStatus.hasPlus) {
          await ctx.answerCbQuery?.('Расширенный архив у тебя уже есть — второй не продаем', {
            show_alert: true,
          });
          break;
        }
        if (!upStatus.hasRegular) {
          await ctx.answerCbQuery?.(
            'Сначала возьми обычный архив — расширение кладётся только поверх него',
            { show_alert: true },
          );
          break;
        }
        if (isHistoricalPeriod({ year: payload.year, month: payload.month })) {
          await ctx.answerCbQuery?.(
            'Этот месяц уже в старых архивах — расширение там, цена втрое дороже. Веду туда.',
            { show_alert: true },
          );
          await openOldArchiveMonth(ctx as unknown as Context, payload.year, payload.month);
          break;
        }
        try {
          await sendStarsInvoice(
            ctx,
            { t: 'upgrade', userId: ctx.from.id, period },
            upgradeBaseDelta(),
            { title: `Расширение архива за ${period}`, description: `${period}` },
            isTest,
          );
          await ctx.answerCbQuery?.();
        } catch (err) {
          logger.error({ err }, 'subUpgrade: invoice send failed');
          await ctx.answerCbQuery?.('Ошибка', { show_alert: true });
        }
        break;
      }
      case 'subSbp': {
        if (!(await ensureApprovedMember(ctx as unknown as Context))) break;
        const plan = await planMonthSbp({
          userId: ctx.from.id,
          period: formatPeriod({ year: payload.year, month: payload.month }),
          tier: payload.tier,
        });
        if (!plan.ok) {
          await ctx.answerCbQuery?.(SBP_CALLBACK_REFUSALS[plan.refusal], { show_alert: true });
          break;
        }
        const draft = plan.draft;
        await ctx.answerCbQuery?.();
        // Drop the buy-screen buttons so they don't stay live behind the scene prompt.
        try {
          await ctx.editMessageReplyMarkup(undefined);
        } catch {
          /* message may be uneditable; ignore */
        }
        await (ctx as unknown as Scenes.SceneContext).scene.enter(SBP_SCENE_ID, draft as object);
        break;
      }
      case 'ksStars': {
        if (!(await ensureApprovedMember(ctx as unknown as Context))) break;
        const { getKickstarterById } = await import('../kickstarters/repo');
        const ks = await getKickstarterById(db, payload.id);
        if (!ks) {
          await ctx.answerCbQuery?.('Не найден');
          break;
        }
        try {
          await sendStarsInvoice(
            ctx,
            { t: 'ks', userId: ctx.from.id, kickstarterId: payload.id },
            ks.cost,
            { title: ks.name, description: `Kickstarter #${ks.id}` },
            isTest,
          );
          await ctx.answerCbQuery?.();
        } catch (err) {
          logger.error({ err, ksId: payload.id }, 'ksStars: invoice failed');
          await ctx.answerCbQuery?.('Ошибка', { show_alert: true });
        }
        break;
      }
    }
  });
}
