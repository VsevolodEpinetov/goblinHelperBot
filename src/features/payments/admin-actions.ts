import { Markup } from 'telegraf';
import type { Context, Telegraf } from 'telegraf';

import { logger } from '../../core/observability';
import { requireAdmin } from '../../core/permissions';
import { db } from '../../db/client';
import { backToHubKeyboard, backToUserKeyboard } from '../admin/menus';

import { listForUser, listPendingSbp } from './repo';
import { confirmSbp, rejectSbp } from './sbp-review';

const SBP_QUEUE_LIMIT = 10;

const DECIDED_ANSWER = {
  already_completed: 'Уже подтверждён',
  already_rejected: 'Уже отклонён — приговор записан',
  already_closed: 'Уже закрыт в админке без сообщения',
  not_found: 'Не найден',
} as const;

/** After a verdict the card's confirm/reject buttons are gone — leave a path
 * back into the rest of the queue. */
const queueKb = Markup.inlineKeyboard([[Markup.button.callback('🪙 К очереди СБП', 'sbp:queue')]]);

/** The original review caption + the verdict + who decided — context stays in the chat. */
function verdictCaption(ctx: Context, paymentId: number, verdict: string): string {
  const original = (ctx.callbackQuery?.message as { caption?: string } | undefined)?.caption;
  const admin = ctx.from?.username
    ? `@${ctx.from.username}`
    : (ctx.from?.first_name ?? `id:${ctx.from?.id ?? '—'}`);
  const line = `${verdict} — ${admin}`;
  return original ? `${original}\n\n${line}` : `SBP #${paymentId}\n\n${line}`;
}

export function registerPaymentAdminActions(bot: Telegraf): void {
  // Queue cards (sbp:queue below) are plain text — the screenshot file_id is
  // not stored — while the scene's original cards are photos. The verdict
  // edits in the confirm/reject handlers are caption-based, so for caption-less
  // cards swap in a text edit that keeps the card body above the verdict line.
  bot.action(/^sbp:(?:confirm|reject):\d+$/, (ctx, next) => {
    const message = ctx.callbackQuery.message;
    if (message && !('caption' in message)) {
      const original = 'text' in message ? message.text : undefined;
      ctx.editMessageCaption = ((caption?: string, extra?: object) => {
        const line = caption?.split('\n\n').pop();
        return ctx.editMessageText(
          original && line ? `${original}\n\n${line}` : (caption ?? ''),
          extra,
        );
      }) as typeof ctx.editMessageCaption;
    }
    return next();
  });

  bot.action(/^sbp:confirm:(\d+)$/, requireAdmin(), async (ctx) => {
    const raw = ctx.match[1];
    if (!raw) {
      await ctx.answerCbQuery('Кривой запрос — не разобрал');
      return;
    }
    const paymentId = Number(raw);
    try {
      const result = await confirmSbp({ paymentId, actorId: ctx.from.id, telegram: ctx.telegram });
      if (result.status === 'confirmed') {
        await ctx.answerCbQuery('Подтверждено');
        await ctx.editMessageCaption(verdictCaption(ctx, paymentId, '✅ перевод зачтён'), queueKb);
      } else if (result.status === 'already_owned') {
        await ctx.answerCbQuery('За этот архив уже плачено звёздами — перевод верни руками', {
          show_alert: true,
        });
        await ctx.editMessageCaption(
          verdictCaption(
            ctx,
            paymentId,
            '⚠️ не зачтён: за этот архив уже плачено звёздами — перевод вернуть руками',
          ),
          queueKb,
        );
      } else {
        await ctx.answerCbQuery(DECIDED_ANSWER[result.status]);
      }
    } catch (err) {
      logger.error({ err, paymentId }, 'sbp confirm failed');
      await ctx.answerCbQuery('Ошибка');
    }
  });

  bot.action(/^sbp:reject:(\d+)$/, requireAdmin(), async (ctx) => {
    const raw = ctx.match[1];
    if (!raw) {
      await ctx.answerCbQuery('Кривой запрос — не разобрал');
      return;
    }
    const paymentId = Number(raw);
    try {
      const result = await rejectSbp({ paymentId, actorId: ctx.from.id, telegram: ctx.telegram });
      if (result.status !== 'rejected') {
        await ctx.answerCbQuery(DECIDED_ANSWER[result.status]);
        return;
      }
      await ctx.answerCbQuery('Отклонён');
      await ctx.editMessageCaption(verdictCaption(ctx, paymentId, '❌ перевод не зачтён'), queueKb);
    } catch (err) {
      logger.error({ err, paymentId }, 'sbp reject failed');
      await ctx.answerCbQuery('Ошибка');
    }
  });

  // Re-render pending SBP requests as actionable cards — the recovery surface
  // for a deleted/lost admin-chat card.
  bot.action('sbp:queue', requireAdmin(), async (ctx) => {
    try {
      const rows = await listPendingSbp(db, SBP_QUEUE_LIMIT);
      await ctx.answerCbQuery();
      if (rows.length === 0) {
        await ctx.reply('🧾 Очередь СБП пуста — ни одной заявки на разбор.', backToHubKeyboard());
        return;
      }
      await ctx.reply(
        rows.length === SBP_QUEUE_LIMIT
          ? `🧾 Заявок СБП набралось — выволок первые ${SBP_QUEUE_LIMIT}, старые сверху.`
          : `🧾 Заявок СБП в очереди: ${rows.length} — ждут вердикта.`,
      );
      for (const row of rows) {
        await ctx.reply(
          [
            `SBP заявка #${row.id}`,
            `Пользователь: ${row.userId} (@${row.username ?? '—'})`,
            `Период: ${row.period ?? '—'}`,
            `Тариф: ${row.subscriptionType ?? '—'}`,
            `Сумма: ${row.amount > 0 ? `${row.amount} ${row.currency}` : '—'}`,
            `Подана: ${row.createdAt.toISOString().slice(0, 10)}`,
          ].join('\n'),
          Markup.inlineKeyboard([
            [
              Markup.button.callback('✅ Подтвердить', `sbp:confirm:${row.id}`),
              Markup.button.callback('❌ Отклонить', `sbp:reject:${row.id}`),
            ],
          ]),
        );
      }
    } catch (err) {
      logger.error({ err }, 'sbp queue failed');
      await ctx.answerCbQuery('Ошибка');
    }
  });

  bot.action(/^pay:hist:(\d+)$/, requireAdmin(), async (ctx) => {
    const raw = ctx.match[1];
    if (!raw) {
      await ctx.answerCbQuery('Кривой запрос — не разобрал');
      return;
    }
    const userId = Number(raw);
    try {
      const rows = await listForUser(db, userId, 10);
      await ctx.answerCbQuery();
      if (rows.length === 0) {
        await ctx.reply(`💳 id:${userId} — в книге платежей пусто.`, backToUserKeyboard(userId));
        return;
      }
      const lines = rows.map((p) => {
        const mark = p.status === 'completed' ? '✅' : p.status === 'pending' ? '⏳' : '❌';
        const date = (p.completedAt ?? p.createdAt).toISOString().slice(0, 10);
        const tier = p.subscriptionType ? `/${p.subscriptionType}` : '';
        return `${mark} #${p.id} ${date} ${p.type}${tier} ${p.period ?? '—'} — ${p.amount} ${p.currency} (${p.source})`;
      });
      await ctx.reply(
        `💳 Книга платежей id:${userId} — последние ${rows.length}:\n${lines.join('\n')}`,
        backToUserKeyboard(userId),
      );
    } catch (err) {
      logger.error({ err, userId }, 'payment history failed');
      await ctx.answerCbQuery('Ошибка');
    }
  });
}
