import type { Context, Telegraf } from 'telegraf';

import {
  accessFor,
  configureAuthNamespace,
  createLoginToken,
  loginLinkText,
} from '../../admin/auth';
import { logger } from '../../core/observability';

/**
 * /login в личке — ссылка входа в админку совета. Кто не в совете, получает
 * тишину, как на любую незнакомую команду: иначе по ответу видно состав совета.
 * Адрес админки берётся из ADMIN_URL; без него ссылку собрать не из чего.
 */
export async function handleLogin(ctx: Context, adminUrl: string | undefined): Promise<void> {
  if (ctx.chat?.type !== 'private' || !ctx.from) return;
  const roles: string[] = ctx.state.roles ?? [];
  if (!accessFor(roles)) return;
  if (!adminUrl) {
    logger.warn({ userId: ctx.from.id }, 'admin: /login без ADMIN_URL');
    await ctx.reply('Адрес админки не настроен — нужен ADMIN_URL в окружении бота.');
    return;
  }
  configureAuthNamespace(ctx.botInfo.id);
  const token = await createLoginToken(ctx.from.id);
  await ctx.reply(loginLinkText(adminUrl, token), { link_preview_options: { is_disabled: true } });
}

export function registerAdminLogin(bot: Telegraf): void {
  bot.command('login', (ctx) => handleLogin(ctx, process.env.ADMIN_URL));
}
