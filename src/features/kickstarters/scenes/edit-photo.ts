import { Markup, Scenes } from 'telegraf';

import { logger } from '../../../core/observability';
import { db } from '../../../db/client';
import { CAPTION_LIMIT } from '../constants';
import { formatKickstarterCard } from '../format';
import { adminEditKeyboard } from '../menus';
import { getKickstarterById, getKickstarterPhotos, replaceKickstarterPhoto } from '../repo';

export const KS_EDIT_PHOTO_SCENE_ID = 'ks:edit:photo';
const CANCEL_ACTION = 'ks:edit:photo:cancel';

interface EditPhotoState {
  kickstarterId?: number;
}

/**
 * Replace the picture on a kickstarter's card.
 *
 * Not a `makeEditFieldScene` like every other edit screen: those validate a
 * typed string into a `kickstarters` column, while the photo lives in
 * `kickstarter_photos` and arrives as a photo message. Entry is the same
 * though — the admin menu's ksEdit button, field `photo`.
 *
 * Cancel is handled here rather than via `registerCancel`, because the exit
 * keyboard has to carry THIS kickstarter's id (a static `extra` would leave the
 * admin on a dead end).
 */
export const editPhotoScene = new Scenes.BaseScene<Scenes.SceneContext>(KS_EDIT_PHOTO_SCENE_ID);

const cancelKb = (): ReturnType<typeof Markup.inlineKeyboard> =>
  Markup.inlineKeyboard([[Markup.button.callback('« Отмена', CANCEL_ACTION)]]);

/** Leave the scene and hand the admin back their edit menu, never a dead end. */
async function leaveToEditMenu(
  ctx: Scenes.SceneContext,
  kickstarterId: number | undefined,
  text: string,
): Promise<void> {
  ctx.scene.state = {};
  await ctx.scene.leave();
  const ks = kickstarterId ? await getKickstarterById(db, kickstarterId) : undefined;
  if (ks) await ctx.reply(text, adminEditKeyboard(ks));
  else await ctx.reply(text);
}

editPhotoScene.enter(async (ctx) => {
  const { kickstarterId } = ctx.scene.state as EditPhotoState;
  if (!kickstarterId) {
    await ctx.scene.leave();
    await ctx.reply('Не вижу, какой это кикстартер. Зайди заново через админ-меню.');
    return;
  }
  const photos = await getKickstarterPhotos(db, kickstarterId);
  if (photos[0]) {
    await ctx.replyWithPhoto(photos[0].fileId, {
      caption: 'Сейчас на карточке это. Пришли новое фото — заменю.',
      ...cancelKb(),
    });
    return;
  }
  await ctx.reply('Фото на карточке нет. Пришли — поставлю.', cancelKb());
});

editPhotoScene.command('cancel', async (ctx) => {
  const { kickstarterId } = ctx.scene.state as EditPhotoState;
  await leaveToEditMenu(ctx, kickstarterId, 'Отменено, фото оставил прежним.');
});

editPhotoScene.action(CANCEL_ACTION, async (ctx) => {
  const { kickstarterId } = ctx.scene.state as EditPhotoState;
  try {
    await ctx.answerCbQuery();
  } catch {
    /* query expired or already answered */
  }
  await leaveToEditMenu(ctx, kickstarterId, 'Отменено, фото оставил прежним.');
});

editPhotoScene.on('photo', async (ctx) => {
  const { kickstarterId } = ctx.scene.state as EditPhotoState;
  if (!kickstarterId) {
    await ctx.scene.leave();
    await ctx.reply('Не вижу, какой это кикстартер. Зайди заново через админ-меню.');
    return;
  }
  // Telegram sends the same photo in several sizes, ascending — the last is
  // the original, and that is what the card should carry.
  const largest = ctx.message.photo[ctx.message.photo.length - 1];
  if (!largest) return;

  try {
    await db.transaction((trx) => replaceKickstarterPhoto(trx, kickstarterId, largest.file_id));
  } catch (err) {
    logger.error({ err, kickstarterId }, 'ks edit photo: replace failed');
    await leaveToEditMenu(ctx, kickstarterId, 'Не вышло записать фото. Попробуй ещё раз.');
    return;
  }

  ctx.scene.state = {};
  await ctx.scene.leave();

  // Show the result: the new picture with the card, so the admin sees exactly
  // what the group will get. An over-long card can't ride as a caption.
  const ks = await getKickstarterById(db, kickstarterId);
  if (!ks) {
    await ctx.reply('✅ Фото заменил.');
    return;
  }
  const card = `✅ Фото заменил.\n\n${formatKickstarterCard(ks)}`;
  if (card.length <= CAPTION_LIMIT) {
    await ctx.replyWithPhoto(largest.file_id, {
      caption: card,
      parse_mode: 'HTML',
      ...adminEditKeyboard(ks),
    });
    return;
  }
  await ctx.replyWithPhoto(largest.file_id);
  await ctx.reply(card, { parse_mode: 'HTML', ...adminEditKeyboard(ks) });
});

editPhotoScene.on('text', async (ctx) => {
  await ctx.reply('Мне нужна картинка, а не буквы — пришли фото.', cancelKb());
});
