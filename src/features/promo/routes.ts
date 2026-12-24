import { Markup } from 'telegraf';
import type { Context, Telegraf } from 'telegraf';

import { logger } from '../../core/observability';
import { ensureApprovedMember } from '../../core/permissions';
import { router } from '../../core/router';
import { db } from '../../db/client';
import { homeButton } from '../onboarding/menus';

import { getActiveCooldown, pickPromoFileForUser, recordPromoUsage } from './repo';
import { promoCallback } from './schemas';
import { computeCooldownUntil, formatTimeRemaining } from './service';

const NO_PROMOS = '🌑 Сундук с гостинцами пуст — всё растащили. Загляни позже.';

/**
 * Выдать гостинец. Приходят двумя путями: кнопкой старого меню (отказ — всплывашкой)
 * и ссылкой `?start=gift` из мини-апки (отказ — сообщением).
 */
export async function giveGift(ctx: Context): Promise<void> {
  if (!ctx.from) return;
  const refuse = async (text: string): Promise<void> => {
    if (ctx.callbackQuery) await ctx.answerCbQuery(text, { show_alert: true });
    else await ctx.reply(text, Markup.inlineKeyboard([[homeButton()]]));
  };
  let answered = false;
  try {
    const cooldown = await getActiveCooldown(db, ctx.from.id);
    if (cooldown) {
      await refuse(`Рано пришёл — гостинец ты уже брал. Жди ещё ${formatTimeRemaining(cooldown)}.`);
      return;
    }
    const file = await pickPromoFileForUser(db, ctx.from.id);
    if (!file) {
      await refuse(NO_PROMOS);
      return;
    }
    if (ctx.callbackQuery) await ctx.answerCbQuery();
    answered = true;
    switch (file.file_type) {
      case 'photo':
        await ctx.replyWithPhoto(file.file_id);
        break;
      case 'video':
        await ctx.replyWithVideo(file.file_id);
        break;
      case 'document':
        await ctx.replyWithDocument(file.file_id);
        break;
      case 'animation':
        await ctx.replyWithAnimation(file.file_id);
        break;
      case 'sticker':
        await ctx.replyWithSticker(file.file_id);
        break;
    }
    await recordPromoUsage(db, ctx.from.id, file.id, computeCooldownUntil());
    await ctx.reply('🪙 Держи гостинец и иди с миром. ', Markup.inlineKeyboard([[homeButton()]]));
  } catch (err) {
    logger.error({ err }, 'promo: delivery failed');
    const sorry = '🕯 Добыча выскользнула из лап — не донёс. Попробуй ещё раз чуть позже.';
    try {
      if (answered) await ctx.reply(sorry);
      else await refuse(sorry);
    } catch {
      /* best effort */
    }
  }
}

export function register(_bot: Telegraf): void {
  router.on(promoCallback, async (ctx) => {
    if (!ctx.from) {
      await ctx.answerCbQuery?.();
      return;
    }
    if (!(await ensureApprovedMember(ctx as unknown as Context))) return;
    await giveGift(ctx as unknown as Context);
  });
}
