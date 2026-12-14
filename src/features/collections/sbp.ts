/**
 * Перевод по СБП за доступ в коллекцию. В мини-апке чата нет, поэтому кнопка там ведёт
 * в бота по ссылке `?start=colsbp_<id>`: здесь проверяем право и открываем ту же сцену,
 * что принимает скрины за месяцы.
 */

import { Markup, type Context, type Scenes } from 'telegraf';

import { featureConfig } from '../../core/config';
import { db } from '../../db/client';
import { canPayViaSbp } from '../../shared/achievements';
import { getUserAchievements } from '../achievements/service';
import { homeButton } from '../onboarding/menus';
import { SBP_SCENE_ID, type SbpDraft } from '../payments/sbp-scene';

import {
  countPendingSeats,
  findSaleCollection,
  hasCollectionAccess,
  saleRefusal,
  seatsLeft,
} from './access';

const REFUSALS = {
  not_for_sale: '🌑 Эта коллекция за рубли не продаётся.',
  already_owned:
    '🔑 Доступ в эту коллекцию у тебя уже есть. Ключ ждёт в логове, во вкладке «Коллекции».',
  sold_out: '🌑 Места в этой коллекции кончились.',
} as const;

export async function startCollectionSbp(ctx: Context, collectionId: number): Promise<void> {
  if (!ctx.from) return;
  const userId = ctx.from.id;
  const homeKb = Markup.inlineKeyboard([[homeButton()]]);
  const achievements = (await getUserAchievements(userId)).map((entry) => entry.type);
  if (!canPayViaSbp(achievements)) {
    await ctx.reply(
      '🌑 Перевод по СБП открывает трофей «Знаток людских банков». Пока плати звёздами.',
      homeKb,
    );
    return;
  }
  const adminChatId = featureConfig().adminNotificationsChat;
  if (!adminChatId) {
    await ctx.reply('🌑 Перевод по СБП сейчас не настроен. Плати звёздами.', homeKb);
    return;
  }
  const collection = await findSaleCollection(db, collectionId);
  const owned = await hasCollectionAccess(db, { userId, collectionId });
  const left =
    collection?.chatId && collection.seatLimit !== null
      ? seatsLeft({
          seatLimit: collection.seatLimit,
          members: await ctx.telegram.getChatMembersCount(collection.chatId),
          pending: await countPendingSeats(db, collection.id),
        })
      : null;
  const refusal = saleRefusal({ collection, price: collection?.priceRub ?? null, owned, left });
  if (refusal || !collection?.priceRub) {
    await ctx.reply(REFUSALS[refusal ?? 'not_for_sale'], homeKb);
    return;
  }
  const draft: SbpDraft = {
    collectionId: collection.id,
    collectionStudio: collection.studio,
    amount: collection.priceRub,
    adminChatId,
  };
  await (ctx as unknown as Scenes.SceneContext).scene.enter(SBP_SCENE_ID, draft as object);
}
