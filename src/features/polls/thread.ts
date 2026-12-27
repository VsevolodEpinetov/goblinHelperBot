import type { Telegraf } from 'telegraf';

import { featureConfig } from '../../core/config';
import { logger } from '../../core/observability';
import { db, type DbConn } from '../../db/client';
import { studioKey } from '../../shared/studio-key';

import { addDynamicStudio, listCoreStudios, listDynamicStudios } from './repo';
import { parseStudioName } from './service';

/**
 * Предложения студий в теме голосований. Шаблон — пост с картинкой (или альбом),
 * в подписи имя студии. В альбоме подпись только у одного снимка, остальные без неё
 * и сюда не попадают. Ядро Артём выкладывает в ту же тему под разделителем
 * «Превью ядра голосования»: такой пост не добавляет кандидата, а только запоминает
 * превью у студии ядра.
 */

export interface TemplatePost {
  chatId: number;
  threadId?: number;
  messageId: number;
  caption?: string;
  hasMedia: boolean;
}

interface Placed {
  post: TemplatePost;
  place: { chatId?: string; topicId?: number };
}

const inTopic = ({ post, place }: Placed): boolean =>
  Boolean(place.chatId && place.topicId) &&
  String(post.chatId) === String(place.chatId) &&
  post.threadId === place.topicId;

/** Все снимки темы, и без подписи тоже: после голосования альбом убирается целиком. */
async function rememberPost(input: {
  messageId: number;
  album?: string;
  postedAt: Date;
}): Promise<void> {
  await db('vote_topic_posts')
    .insert({ message_id: input.messageId, album: input.album ?? null, posted_at: input.postedAt })
    .onConflict('message_id')
    .ignore();
}

/** Имя студии из поста по шаблону либо undefined, если пост не про это. */
export function proposalName(input: Placed): string | undefined {
  const { post } = input;
  if (!inTopic(input)) return undefined;
  if (!post.hasMedia || !post.caption) return undefined;
  return parseStudioName(post.caption);
}

export type ProposalResult = 'added' | 'core' | 'known';

export async function recordProposal(
  conn: DbConn,
  proposal: { name: string; messageId: number; userId: number },
): Promise<ProposalResult> {
  const key = studioKey(proposal.name);
  const core = (await listCoreStudios(conn)).find((row) => studioKey(row.name) === key);
  if (core) {
    await conn('polls_core_studios')
      .where({ id: core.id })
      .update({ message_id: proposal.messageId });
    return 'core';
  }
  const known = (await listDynamicStudios(conn)).find((row) => studioKey(row.name) === key);
  if (known) {
    // Пост по шаблону важнее «+»: у кандидата появляется превью и ссылка на него.
    await conn('polls_studios')
      .where({ id: known.id })
      .update({ origin: 'thread', message_id: proposal.messageId });
    return 'known';
  }
  await addDynamicStudio(conn, {
    name: proposal.name,
    origin: 'thread',
    messageId: proposal.messageId,
    addedBy: proposal.userId,
  });
  return 'added';
}

export function registerThreadRoutes(bot: Telegraf): void {
  bot.on('message', async (ctx, next) => {
    const message = ctx.message;
    const { mainGroupId, pollsTopicId } = featureConfig();
    const post = {
      chatId: message.chat.id,
      threadId: 'message_thread_id' in message ? message.message_thread_id : undefined,
      messageId: message.message_id,
      caption: 'caption' in message ? message.caption : undefined,
      hasMedia: 'photo' in message || 'document' in message || 'video' in message,
    };
    const place = { chatId: mainGroupId, topicId: pollsTopicId };
    const name = proposalName({ post, place });
    if (post.hasMedia && inTopic({ post, place }) && !message.from.is_bot) {
      await rememberPost({
        messageId: message.message_id,
        album: 'media_group_id' in message ? message.media_group_id : undefined,
        postedAt: new Date(message.date * 1000),
      }).catch((err: unknown) => logger.warn({ err }, 'voting: topic post not remembered'));
    }
    if (name && !message.from.is_bot) {
      try {
        const result = await recordProposal(db, {
          name,
          messageId: message.message_id,
          userId: message.from.id,
        });
        await db('vote_topic_posts')
          .where({ message_id: message.message_id })
          .update({ role: result === 'core' ? 'core' : 'proposal' });
        logger.info({ name, result, messageId: message.message_id }, 'voting: studio proposed');
      } catch (err) {
        logger.warn({ err, name }, 'voting: proposal not recorded');
      }
    }
    return next();
  });
}
