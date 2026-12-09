import { Markup } from 'telegraf';
import type { Telegraf, Telegram } from 'telegraf';

import { featureConfig } from '../../core/config';
import { logger } from '../../core/observability';
import { router } from '../../core/router';
import { db } from '../../db/client';

import { autopilotConfig } from './config';
import { activeMute, clearMute, setMute } from './guards';
import { publishPost } from './publisher';
import {
  addOwnerFeedback,
  findPostsNeedingPreview,
  getPost,
  getState,
  logEvent,
  setState,
  updatePost,
} from './repo';
import { autopilotCallback } from './schemas';
import type { AutopilotPost } from './types';

const PENDING_REWRITE_KEY = 'pending_rewrite';

/** Кому уходит превью: явный OWNER_CHAT_ID, иначе админ-чат совета. */
function ownerChat(): string | undefined {
  return autopilotConfig().ownerChatId ?? featureConfig().adminNotificationsChat;
}

function previewKeyboard(postId: number) {
  return Markup.inlineKeyboard([
    [
      Markup.button.callback(
        '✅ Пустить сейчас',
        router.encode(autopilotCallback, { a: 'apGo', p: postId }),
      ),
      Markup.button.callback(
        '✏️ Переписать',
        router.encode(autopilotCallback, { a: 'apRw', p: postId }),
      ),
    ],
    [
      Markup.button.callback(
        '⏰ Сдвинуть на сутки',
        router.encode(autopilotCallback, { a: 'apDl', p: postId }),
      ),
      Markup.button.callback(
        '🗑 Убить',
        router.encode(autopilotCallback, { a: 'apKl', p: postId }),
      ),
    ],
  ]);
}

function previewText(post: AutopilotPost): string {
  const when = post.scheduledFor.toISOString().replace('T', ' ').slice(0, 16);
  const where = post.surface === 'channel' ? 'канал' : 'группа';
  return [
    `🕯 <b>Черновик автопилота</b> · ${where} · ${when} UTC`,
    `<i>${post.kind}${post.pillar ? ` · ${post.pillar}` : ''}</i>`,
    '',
    escapeHtml(post.body),
    '',
    '<i>Промолчишь — уйдёт само в назначенное время.</i>',
  ].join('\n');
}

function escapeHtml(s: string): string {
  return s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

/** Рассылка превью тем черновикам, у которых подошло окно вмешательства. */
export async function sendDuePreviews(telegram: Telegram, now = new Date()): Promise<number> {
  const cfg = autopilotConfig();
  const chat = ownerChat();
  if (!chat) return 0;

  const horizon = new Date(now.getTime() + cfg.previewLeadHours * 3600_000);
  const posts = await findPostsNeedingPreview(db, horizon);
  let sent = 0;

  for (const post of posts) {
    try {
      await telegram.sendMessage(chat, previewText(post), {
        parse_mode: 'HTML',
        ...previewKeyboard(post.id),
      });
      await updatePost(db, post.id, { status: 'previewed', previewSentAt: now });
      await logEvent(db, {
        kind: 'preview',
        surface: post.surface,
        postId: post.id,
        summary: 'превью отправлено владельцу',
      });
      sent += 1;
    } catch (err) {
      logger.error({ err, postId: post.id }, 'autopilot: preview send failed');
    }
  }
  return sent;
}

export function registerPreviewRoutes(bot: Telegraf): void {
  router.on(autopilotCallback, async (ctx, payload) => {
    switch (payload.a) {
      case 'apGo': {
        const post = await getPost(db, payload.p);
        if (!post) return void (await ctx.answerCbQuery?.('Пост исчез'));
        const result = await publishPost(bot.telegram, post);
        await ctx.answerCbQuery?.(result.published ? 'Ушло' : (result.reason ?? 'Не вышло'));
        if (result.published) {
          await ctx.editMessageText(`${previewText(post)}\n\n✅ <b>Опубликовано вручную</b>`, {
            parse_mode: 'HTML',
          });
        }
        break;
      }

      case 'apRw': {
        // Комментарий забираем force_reply-ответом: отдельная сцена ради одного
        // текстового поля не окупается, а превью может прийти в любой момент.
        await setState(db, PENDING_REWRITE_KEY, {
          postId: payload.p,
          at: new Date().toISOString(),
        });
        await ctx.answerCbQuery?.('Что поправить?');
        await ctx.reply(
          `✏️ Что не так с постом #${payload.p}? Ответь на это сообщение — перепишу и учту на будущее.`,
          { reply_markup: { force_reply: true } },
        );
        break;
      }

      case 'apDl': {
        const post = await getPost(db, payload.p);
        if (!post) return void (await ctx.answerCbQuery?.('Пост исчез'));
        const moved = new Date(post.scheduledFor.getTime() + 24 * 3600_000);
        await updatePost(db, post.id, {
          scheduledFor: moved,
          status: 'draft',
          recheckVerdict: undefined,
        });
        await addOwnerFeedback(db, { postId: post.id, verdict: 'reschedule' });
        await ctx.answerCbQuery?.('Сдвинул на сутки');
        break;
      }

      case 'apKl': {
        await updatePost(db, payload.p, { status: 'killed' });
        await addOwnerFeedback(db, { postId: payload.p, verdict: 'kill' });
        await ctx.answerCbQuery?.('Снял');
        await ctx.editMessageText('🗑 Снято владельцем.');
        break;
      }

      case 'apMenu':
      case 'apQueue': {
        await ctx.answerCbQuery?.();
        await ctx.reply(await statusText());
        break;
      }

      case 'apMute': {
        const until = new Date(Date.now() + payload.h * 3600_000);
        await setMute(db, payload.s, until);
        await ctx.answerCbQuery?.(`Замолчал на ${payload.h} ч`);
        break;
      }

      case 'apUnmute': {
        await clearMute(db);
        await ctx.answerCbQuery?.('Снова говорю');
        break;
      }
    }
  });

  // Ответ на force_reply с правкой.
  bot.on('message', async (ctx, next) => {
    const msg = ctx.message as { text?: string; reply_to_message?: { text?: string } } | undefined;
    const replyText = msg?.reply_to_message?.text ?? '';
    if (!msg?.text || !replyText.startsWith('✏️ Что не так с постом')) return next();

    const pending = await getState<{ postId: number }>(db, PENDING_REWRITE_KEY);
    if (!pending) return next();

    await addOwnerFeedback(db, {
      postId: pending.postId,
      verdict: 'rewrite',
      comment: msg.text,
    });
    await setState(db, PENDING_REWRITE_KEY, null);
    // Черновик возвращается в очередь: пересмотр перед публикацией перепишет
    // его с учётом замечания, а замечание навсегда останется в промпте.
    await updatePost(db, pending.postId, {
      status: 'draft',
      recheckVerdict: undefined,
      recheckReason: null,
    });
    await ctx.reply('📜 Записал. Перепишу с учётом этого — и впредь буду помнить.');
  });
}

export async function statusText(): Promise<string> {
  const cfg = autopilotConfig();
  const mute = await activeMute(db);
  const queued = await db('autopilot_posts')
    .whereIn('status', ['draft', 'previewed', 'scheduled'])
    .count<{ count: string }[]>('id as count');
  const posted = await db('autopilot_posts')
    .where('status', 'posted')
    .where('posted_at', '>=', new Date(Date.now() - 7 * 24 * 3600_000))
    .count<{ count: string }[]>('id as count');
  const lastEvent = await db('autopilot_events')
    .orderBy('created_at', 'desc')
    .select('kind', 'summary', 'created_at')
    .first();

  return [
    `⚙️ Автопилот: ${cfg.enabled ? 'включён' : 'ВЫКЛЮЧЕН'}`,
    `Персона: ${cfg.persona.enabled ? 'болтает' : 'молчит'} · Разведка: ${cfg.scout.enabled ? 'ищет' : 'спит'}`,
    mute ? `🔇 Глушилка «${mute.scope}» до ${mute.until}` : '🔊 Глушилки нет',
    `В очереди: ${queued[0]?.count ?? 0} · За неделю опубликовано: ${posted[0]?.count ?? 0}`,
    lastEvent
      ? `Последнее событие: [${lastEvent.kind}] ${lastEvent.summary}`
      : 'Событий пока не было',
  ].join('\n');
}
