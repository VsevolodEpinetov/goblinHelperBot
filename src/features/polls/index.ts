import type { Telegraf } from 'telegraf';

import { recordPollAnswer } from '../../admin/voting';
import { logger } from '../../core/observability';

import { registerAdminRoutes } from './admin-routes';
import { registerUserRoutes } from './routes';
import { registerThreadRoutes } from './thread';

export function register(bot: Telegraf): void {
  registerUserRoutes(bot);
  registerAdminRoutes(bot);
  registerThreadRoutes(bot);
  // Голоса за студии месяца: Телеграм шлёт ответ на каждое изменение в неанонимном опросе,
  // который отправил этот бот. Опросы голосования шлёт админка от имени того же бота.
  bot.on('poll_answer', async (ctx) => {
    const answer = ctx.pollAnswer;
    if (!answer.user) return;
    try {
      await recordPollAnswer({
        pollId: answer.poll_id,
        userId: answer.user.id,
        optionIds: answer.option_ids,
      });
    } catch (err) {
      logger.warn({ err }, 'voting: poll answer not recorded');
    }
  });
}
