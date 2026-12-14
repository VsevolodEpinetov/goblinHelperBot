/**
 * Ключ в канал коллекции: одноразовая ссылка-заявка, которую бот сам же и одобряет,
 * сверившись с записью о доступе. Ссылку нельзя передать: чужую заявку бот отклонит.
 */

import { Markup, type Telegram } from 'telegraf';

import { featureConfig } from '../../core/config';
import { logger } from '../../core/observability';
import { db } from '../../db/client';
import { escapeHtml } from '../../shared/format';
import { homeButton } from '../onboarding/menus';

import { collectionKeyName, findSaleCollection } from './access';

export async function mintCollectionKey(input: {
  telegram: Telegram;
  chatId: string;
  userId: number;
  collectionId: number;
}): Promise<string> {
  const link = await input.telegram.createChatInviteLink(input.chatId, {
    name: collectionKeyName(input),
    creates_join_request: true,
  });
  return link.invite_link;
}

/** После оплаты: прислать покупателю ключ. Доступ уже записан, поэтому сбой здесь — повод позвать совет, а не вернуть звёзды. */
export async function deliverCollectionKey(input: {
  telegram: Telegram;
  userId: number;
  collectionId: number;
}): Promise<void> {
  const { telegram, userId, collectionId } = input;
  const collection = await findSaleCollection(db, collectionId);
  try {
    if (!collection?.chatId) throw new Error('у коллекции нет канала');
    const link = await mintCollectionKey({
      telegram,
      chatId: collection.chatId,
      userId,
      collectionId,
    });
    await telegram.sendMessage(
      userId,
      `🔑 Готово, гоблин. Коллекция «${collection.studio}» твоя.\nКлюч на кнопке ниже: пустит только тебя. Потеряешь — возьми новый в логове, во вкладке «Коллекции».`,
      Markup.inlineKeyboard([[Markup.button.url('🔑 Войти в коллекцию', link)], [homeButton()]]),
    );
  } catch (err) {
    logger.error({ err, userId, collectionId }, 'collection key delivery failed');
    try {
      await telegram.sendMessage(
        userId,
        '🌑 Доступ в коллекцию за тобой записан, не переживай. А вот ключ по дороге застрял: возьми его в логове, во вкладке «Коллекции», или жди — совет уже в курсе.',
        Markup.inlineKeyboard([[homeButton()]]),
      );
    } catch (dmErr) {
      logger.error({ err: dmErr, userId }, 'collection key failure: buyer DM failed');
    }
    const adminChat = featureConfig().adminNotificationsChat;
    if (!adminChat) return;
    try {
      const buyer = await db('users').where('id', userId).first('username');
      const who = escapeHtml(buyer?.username ? `@${buyer.username}` : `id:${userId}`);
      const reason = escapeHtml(err instanceof Error ? err.message : String(err));
      await telegram.sendMessage(
        adminChat,
        `⚠️ <b>Ключ в коллекцию не доставлен</b>\nГоблин ${who} оплатил «${escapeHtml(collection?.studio ?? String(collectionId))}», доступ записан, но выдать ключ не вышло: ${reason}`,
        { parse_mode: 'HTML' },
      );
    } catch (alertErr) {
      logger.error({ err: alertErr, userId }, 'collection key failure: admin alert failed');
    }
  }
}
