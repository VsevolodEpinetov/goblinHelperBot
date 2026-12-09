import { Markup } from 'telegraf';
import type { Telegraf } from 'telegraf';

import { logger } from '../../core/observability';
import { requireRoles } from '../../core/permissions';
import { router } from '../../core/router';
import { db } from '../../db/client';

import { autopilotConfig } from './config';
import { chatLogMiddleware, pruneChatLog } from './context';
import { clearMute } from './guards';
import { registerModeration } from './moderation';
import { registerReactionTracking } from './outcomes';
import { registerPreviewRoutes, statusText } from './preview';
import { addSource, listEnabledSources } from './repo';
import { startScheduler } from './scheduler';
import { autopilotCallback } from './schemas';

export { chatLogMiddleware } from './context';
export { autopilotConfig } from './config';

const ADMIN_ROLES = ['admin', 'adminPlus', 'super'] as const;

function controlMenu() {
  const enc = (p: Parameters<typeof router.encode<typeof autopilotCallback>>[1]): string =>
    router.encode(autopilotCallback, p);
  return Markup.inlineKeyboard([
    [Markup.button.callback('📋 Очередь', enc({ a: 'apQueue' }))],
    [
      Markup.button.callback('🔇 Молчать сутки', enc({ a: 'apMute', s: 'all', h: 24 })),
      Markup.button.callback('💬 Только не болтать', enc({ a: 'apMute', s: 'chat', h: 24 })),
    ],
    [Markup.button.callback('🔊 Снять глушилку', enc({ a: 'apUnmute' }))],
  ]);
}

/**
 * Регистрация автопилота в боте.
 *
 * Разделено намеренно: `register` вешает обработчики и всегда безопасен,
 * `start` поднимает петлю и требует ключа модели. Бот обязан подниматься и
 * с выключенным автопилотом — логово важнее автоматики.
 */
export function register(bot: Telegraf): void {
  // Лог чата нужен и пересмотру постов, и персоне. Вешаем всегда: без истории
  // обе функции работают вслепую.
  bot.use(chatLogMiddleware());
  registerReactionTracking(bot);
  registerPreviewRoutes(bot);
  // Модерация и встреча новичков — функции админа, поэтому идут через Bot API,
  // а не через персону: терять их вместе с userbot-аккаунтом нельзя.
  registerModeration(bot);

  bot.command('autopilot', requireRoles(...ADMIN_ROLES), async (ctx) => {
    await ctx.reply(await statusText(), controlMenu());
  });

  bot.command('autopilot_on', requireRoles(...ADMIN_ROLES), async (ctx) => {
    await clearMute(db);
    await ctx.reply('🔊 Глушилка снята.');
  });

  bot.command('autopilot_sources', requireRoles(...ADMIN_ROLES), async (ctx) => {
    const text = (ctx.message as { text?: string }).text ?? '';
    const arg = text.split(/\s+/).slice(1).join(' ').trim();
    if (arg) {
      const ref = arg.startsWith('@') || arg.startsWith('http') ? arg : `@${arg}`;
      await addSource(db, ref.startsWith('http') ? 'rss' : 'tg_channel', ref);
      await ctx.reply(`📜 Источник добавлен: <code>${ref}</code>`, { parse_mode: 'HTML' });
      return;
    }
    const sources = await listEnabledSources(db);
    await ctx.reply(
      sources.length
        ? `Источники разведки:\n${sources.map((s) => `• ${s.ref}${s.title ? ` — ${s.title}` : ''}`).join('\n')}`
        : 'Источников нет. Добавь: /autopilot_sources @channel',
    );
  });
}

let scheduler: { stop: () => void } | undefined;

export function start(bot: Telegraf): void {
  const cfg = autopilotConfig();
  if (!cfg.enabled) {
    logger.info('autopilot: disabled (AUTOPILOT_ENABLED=false) — scheduler not started');
    return;
  }
  if (!cfg.anthropicApiKey) {
    logger.warn('autopilot: ANTHROPIC_API_KEY missing — scheduler not started');
    return;
  }
  scheduler = startScheduler(bot.telegram);

  // Лог чата — рабочая память на две недели, не архив.
  setInterval(() => {
    void pruneChatLog().catch((err) => logger.warn({ err }, 'chat_log prune failed'));
  }, 6 * 3600_000).unref();
}

export function stop(): void {
  scheduler?.stop();
  scheduler = undefined;
}
