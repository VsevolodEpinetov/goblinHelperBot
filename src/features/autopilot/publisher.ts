import type { Telegram } from 'telegraf';

import { featureConfig } from '../../core/config';
import { logger } from '../../core/observability';
import { db } from '../../db/client';

import { autopilotConfig, type Surface } from './config';
import { canPublish } from './guards';
import { logEvent, updatePost } from './repo';
import type { AutopilotPost } from './types';

export interface Target {
  chatId: string;
  topicId: number | undefined;
}

/** Куда идёт пост для этой поверхности. Null — поверхность не настроена. */
export function resolveTarget(surface: Surface): Target | null {
  const cfg = autopilotConfig();
  const fc = featureConfig();
  if (surface === 'channel') {
    return cfg.channelId ? { chatId: cfg.channelId, topicId: undefined } : null;
  }
  return fc.mainGroupId ? { chatId: fc.mainGroupId, topicId: cfg.groupTopicId } : null;
}

/**
 * Публикация одного поста. Идемпотентна по статусу: пост, уже помеченный
 * `posted`, второй раз не уходит — важно, потому что планировщик может
 * пересечься сам с собой при долгом ответе Telegram.
 */
export async function publishPost(
  telegram: Telegram,
  post: AutopilotPost,
): Promise<{ published: boolean; reason?: string }> {
  if (post.status === 'posted') return { published: false, reason: 'уже опубликован' };
  if (post.status === 'killed') return { published: false, reason: 'снят владельцем' };

  const guard = await canPublish(db, post.surface);
  if (!guard.ok) return { published: false, reason: guard.reason };

  const target = resolveTarget(post.surface);
  if (!target) {
    await logEvent(db, {
      kind: 'error',
      surface: post.surface,
      postId: post.id,
      summary: `поверхность ${post.surface} не настроена — публиковать некуда`,
    });
    return { published: false, reason: 'поверхность не настроена' };
  }

  try {
    const thread = target.topicId ? { message_thread_id: target.topicId } : {};
    // Подпись к фото у Telegram ограничена 1024 символами. Длинный пост с
    // картинкой уходит текстом — обрезать текст ради картинки неправильно.
    const asPhoto = post.imageRef && post.body.length <= 1024;
    const sent = asPhoto
      ? await telegram.sendPhoto(
          target.chatId,
          { source: post.imageRef as string },
          { ...thread, caption: post.body },
        )
      : await telegram.sendMessage(target.chatId, post.body, {
          ...thread,
          link_preview_options: { is_disabled: false },
        });
    await updatePost(db, post.id, {
      status: 'posted',
      postedAt: new Date(),
      postedMessageId: String(sent.message_id),
    });
    await logEvent(db, {
      kind: 'publish',
      surface: post.surface,
      postId: post.id,
      summary: `опубликован в ${post.surface}`,
      detail: { chatId: target.chatId, messageId: sent.message_id },
    });
    return { published: true };
  } catch (err) {
    logger.error({ err, postId: post.id }, 'autopilot: publish failed');
    await logEvent(db, {
      kind: 'error',
      surface: post.surface,
      postId: post.id,
      summary: 'публикация упала',
      detail: { err: String(err) },
    });
    return { published: false, reason: String(err) };
  }
}
