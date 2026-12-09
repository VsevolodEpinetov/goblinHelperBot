import { bot } from '../core/bot';
import { logger } from '../core/observability';
import { checkTrophies, dispatchNotifications } from '../features/loyalty/notifications';
import type { GrantXpResult } from '../features/loyalty/service';
import { resyncRaidCard } from '../features/raids/group-card';

/**
 * Всё, что веб отправляет в телеграм, проходит здесь и только здесь.
 *
 * Действие из мини-апки обязано оставить тот же след, что кнопка в боте (P49):
 * файлы кикстартера в личке, свежая карточка рейда в группе, объявление об опыте.
 * Поэтому код не пишется заново — зовутся те же функции бота, что и из его кнопок.
 * Новые сообщения от лица бота отсюда не придумываются.
 */

/** Имя бота нужно кнопке-ссылке на карточке рейда. Без него кнопка просто не рисуется. */
export async function loadBotIdentity(): Promise<void> {
  try {
    bot.botInfo = await bot.telegram.getMe();
  } catch (err) {
    logger.warn({ err }, 'web: getMe не ответил, ссылки из карточек рейдов будут без кнопки');
  }
}

/**
 * Файлы кикстартера — в личку. Покупка к этому моменту уже записана, поэтому
 * сбой доставки не отменяет её: гоблин попросит файлы ещё раз. Бот пишет первым
 * только тем, кто сам начинал с ним диалог (P73), отсюда и подсчёт доставленного.
 */
export async function sendKickstarterFiles(input: {
  userId: number;
  fileIds: string[];
}): Promise<{ sent: number; total: number }> {
  let sent = 0;
  for (const fileId of input.fileIds) {
    try {
      await bot.telegram.sendDocument(input.userId, fileId);
      sent += 1;
    } catch (err) {
      logger.warn({ err, userId: input.userId, fileId }, 'web: файл кикстартера не доставлен');
    }
  }
  return { sent, total: input.fileIds.length };
}

/** Состав рейда поменялся — карточка в группе должна это показать (P50). */
export function refreshRaidCard(raidId: number): void {
  void resyncRaidCard(raidId).catch((err: unknown) =>
    logger.warn({ err, raidId }, 'web: карточка рейда не перерисовалась'),
  );
}

export function announceXp(input: { userId: number; xp: GrantXpResult; source: string }): void {
  dispatchNotifications(input.userId, input.xp, input.source);
}

/** Недельная сводка в личку. Кнопка открывает мини-апку прямо из сообщения. */
export async function sendDigest(input: {
  userId: number;
  text: string;
  appUrl: string;
}): Promise<boolean> {
  try {
    await bot.telegram.sendMessage(input.userId, input.text, {
      parse_mode: 'HTML',
      link_preview_options: { is_disabled: true },
      reply_markup: {
        inline_keyboard: [[{ text: 'Открыть логово', web_app: { url: input.appUrl } }]],
      },
    });
    return true;
  } catch (err) {
    logger.warn({ err, userId: input.userId }, 'web: сводка не доставлена');
    return false;
  }
}

/** Трофеи после выкупа свитком: опыт там не объявляется, а «Охотника» проверить надо. */
export function announceTrophies(input: { userId: number; source: string }): void {
  checkTrophies(input.userId, input.source);
}
