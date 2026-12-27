import type { Telegraf } from 'telegraf';

import { logger } from '../../core/observability';
import { db } from '../../db/client';

import { closedNoticeText, openNoticeText } from './autoclose-texts';
import { reopensAt } from './deadline';

/**
 * Тема голосований между голосованиями. После публикации итогов бот закрывает тему и пишет,
 * когда она откроется, а 1-го числа открывает её и правит своё объявление. Опросы и
 * предложения он не удаляет: Bot API отказывает для сообщений старше 48 часов даже админу.
 * Их убирает скрипт под аккаунтом владельца по списку из vote_topic_posts.
 */

export type TopicTelegram = Pick<
  Telegraf['telegram'],
  'sendMessage' | 'editMessageText' | 'closeForumTopic' | 'reopenForumTopic'
>;

interface FinishedRound {
  id: number;
  period: string;
  chat_id: string;
  topic_id: number;
  opened_at: Date;
  topic_closed_at: Date | null;
  notice_message_id: number | null;
}

const ALREADY_DONE = /TOPIC_NOT_MODIFIED|message is not modified|message to edit not found/i;

/** Пропускаем только «уже сделано». Любой другой отказ — ошибка: шаг повторится. */
async function settle(action: () => Promise<unknown>): Promise<void> {
  try {
    await action();
  } catch (err) {
    const { description } = (err as { response?: { description?: string } }).response ?? {};
    if (!description || !ALREADY_DONE.test(description)) throw err;
  }
}

async function close(telegram: TopicTelegram, round: FinishedRound): Promise<void> {
  const { chat_id: chatId, topic_id: topicId, period } = round;
  await settle(() => telegram.closeForumTopic(chatId, topicId));
  if (!round.notice_message_id) {
    const notice = await telegram.sendMessage(chatId, closedNoticeText(period), {
      message_thread_id: topicId,
    });
    await db('vote_rounds')
      .where({ id: round.id })
      .update({ notice_message_id: notice.message_id });
  }
  await db('vote_rounds').where({ id: round.id }).update({ topic_closed_at: db.fn.now() });
  logger.info({ period }, 'voting: topic closed');
}

async function reopen(telegram: TopicTelegram, round: FinishedRound): Promise<void> {
  const { chat_id: chatId, topic_id: topicId, period, notice_message_id: noticeId } = round;
  await settle(() => telegram.reopenForumTopic(chatId, topicId));
  if (noticeId) {
    await settle(() =>
      telegram.editMessageText(chatId, noticeId, undefined, openNoticeText(period)),
    );
  }
  await db('vote_rounds').where({ id: round.id }).update({ reopened_at: db.fn.now() });
  logger.info({ period }, 'voting: topic reopened');
}

export async function runTopicUpkeep(input: { telegram: TopicTelegram; now: Date }): Promise<void> {
  const rounds: FinishedRound[] = await db('vote_rounds')
    .whereNotNull('announced_at')
    .whereNotNull('topic_id')
    .whereNull('reopened_at')
    .orderBy('period');
  for (const round of rounds) {
    try {
      if (!round.topic_closed_at) await close(input.telegram, round);
      if (input.now >= reopensAt(round.period)) await reopen(input.telegram, round);
    } catch (err) {
      logger.error({ err, period: round.period }, 'voting: topic step failed, will retry');
    }
  }
}
