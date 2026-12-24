import { Markup, type Telegraf } from 'telegraf';

import { logger } from '../../core/observability';

import { sendDueReminders } from './service';

const TICK_MS = 10 * 60_000;

let timer: NodeJS.Timeout | null = null;
let running = false;

/** Раз в десять минут смотрит, не пора ли напомнить об оплате. Сам день и час — в schedule.ts. */
export function start(bot: Telegraf): void {
  const appUrl = process.env.WEB_APP_URL;
  if (!appUrl || timer) return;
  const payUrl = new URL(appUrl);
  payUrl.searchParams.set('go', 'month');
  const keyboard = Markup.inlineKeyboard([[Markup.button.webApp('Оплатить', payUrl.toString())]]);

  const tick = async (): Promise<void> => {
    if (running) return;
    running = true;
    try {
      await sendDueReminders({
        send: ({ userId, text }) => bot.telegram.sendMessage(userId, text, keyboard),
      });
    } catch (err) {
      logger.error({ err }, 'dues: проход напоминаний упал');
    } finally {
      running = false;
    }
  };
  timer = setInterval(() => void tick(), TICK_MS);
  void tick();
}

export function stop(): void {
  if (timer) clearInterval(timer);
  timer = null;
}
