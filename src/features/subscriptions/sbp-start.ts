/**
 * Перевод по СБП за месяц. Начинается двумя путями: кнопкой на экране покупки в боте
 * и ссылкой `?start=monsbp_<YYYY_MM>_<tier>` из мини-апки (в ней чата нет, скрин
 * принимает бот). Проверки и черновик сцены у обоих путей общие — здесь.
 */

import { Markup, type Context, type Scenes } from 'telegraf';

import { featureConfig } from '../../core/config';
import { db } from '../../db/client';
import { canPayViaSbp, hasYearsOfService } from '../../shared/achievements';
import { isHistoricalPeriod, parsePeriod } from '../../shared/period';
import { getUserAchievements } from '../achievements/service';
import { homeButton } from '../onboarding/menus';
import { SBP_SCENE_ID, type SbpDraft } from '../payments';

import { sbpAmountRub } from './pricing';
import { getSubscriptionStatus } from './repo';

export type MonthSbpRefusal = 'not_allowed' | 'owned' | 'not_configured';

export type MonthSbpPlan = { ok: true; draft: SbpDraft } | { ok: false; refusal: MonthSbpRefusal };

export async function planMonthSbp(input: {
  userId: number;
  period: string;
  tier: 'regular' | 'plus';
}): Promise<MonthSbpPlan> {
  // Спрятанная кнопка — не защита: трофей проверяется на каждом входе.
  const achievements = (await getUserAchievements(input.userId)).map((entry) => entry.type);
  if (!canPayViaSbp(achievements)) return { ok: false, refusal: 'not_allowed' };
  const status = await getSubscriptionStatus(db, input.userId, input.period);
  if (status.hasPlus || (input.tier === 'regular' && status.hasRegular)) {
    return { ok: false, refusal: 'owned' };
  }
  const adminChatId = featureConfig().adminNotificationsChat;
  if (!adminChatId) return { ok: false, refusal: 'not_configured' };
  // Месяц вперёд стоит как текущий: втрое дороже только прошедшие.
  const kind = isHistoricalPeriod(parsePeriod(input.period)) ? 'old' : 'sub';
  return {
    ok: true,
    draft: {
      period: input.period,
      tier: input.tier,
      kind,
      amount: sbpAmountRub({
        tier: input.tier,
        kind,
        yearsOfService: hasYearsOfService(achievements),
        upgrade: input.tier === 'plus' && status.hasRegular,
      }),
      adminChatId,
    },
  };
}

const REFUSALS: Record<MonthSbpRefusal, string> = {
  not_allowed: '🌑 Перевод по СБП открывает трофей «Знаток людских банков». Пока плати звёздами.',
  owned: '🔥 Этот архив у тебя уже есть.',
  not_configured: '🌑 Перевод по СБП сейчас не настроен. Плати звёздами.',
};

/** Вход по ссылке из мини-апки: отказ — сообщением, иначе сразу сцена приёма скрина. */
export async function startMonthSbp(
  ctx: Context,
  input: { period: string; tier: 'regular' | 'plus' },
): Promise<void> {
  if (!ctx.from) return;
  const plan = await planMonthSbp({ userId: ctx.from.id, ...input });
  if (!plan.ok) {
    await ctx.reply(REFUSALS[plan.refusal], Markup.inlineKeyboard([[homeButton()]]));
    return;
  }
  await (ctx as unknown as Scenes.SceneContext).scene.enter(SBP_SCENE_ID, plan.draft as object);
}
