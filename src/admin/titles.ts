import { bot } from '../core/bot';
import { logger } from '../core/observability';

/**
 * Названия каналов месяцев. В базе лежит только id чата, а совету нужно видеть,
 * что это за канал. Спрашиваем у телеграма и помним час: названия меняются редко.
 */

const TTL_MS = 60 * 60 * 1000;
const cache = new Map<string, { title: string | null; at: number }>();

export async function chatTitles(
  chatIds: Array<string | null>,
): Promise<Map<string, string | null>> {
  const result = new Map<string, string | null>();
  const unique = [...new Set(chatIds.filter((id): id is string => Boolean(id)))];
  await Promise.all(
    unique.map(async (chatId) => {
      const hit = cache.get(chatId);
      if (hit && Date.now() - hit.at < TTL_MS) {
        result.set(chatId, hit.title);
        return;
      }
      let title: string | null = null;
      try {
        const chat = await bot.telegram.getChat(chatId);
        title = 'title' in chat ? chat.title : null;
      } catch (err) {
        // Бот не в чате или чат удалён — это видно и без названия: покажем id.
        logger.debug({ err, chatId }, 'admin: название чата не получено');
      }
      cache.set(chatId, { title, at: Date.now() });
      result.set(chatId, title);
    }),
  );
  return result;
}
