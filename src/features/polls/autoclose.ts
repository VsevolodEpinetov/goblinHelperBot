import type { Telegraf } from 'telegraf';

import { approveByRule, closeRound, readVoting, type RoundStatus } from '../../admin/voting';
import { featureConfig } from '../../core/config';
import { logger } from '../../core/observability';
import { db } from '../../db/client';

import { resultsText } from './autoclose-texts';
import { closesAt } from './deadline';
import { runTopicUpkeep, type TopicTelegram } from './topic';

/**
 * Голосование закрывается само: в срок бот останавливает опросы, утверждает итоги по порогу
 * и публикует их в теме прошлых голосований. Затем приводит в порядок тему
 * голосований (topic.ts). Состояние живёт в vote_rounds, поэтому после перезапуска бот продолжает
 * с того же места. Закрытое раньше срока человеком до срока не утверждает: галочки правит
 * человек. Итоги в любом случае публикует бот.
 */

const TICK_MS = 5 * 60_000;

interface PendingRound {
  id: number;
  period: string;
  status: RoundStatus;
  chat_id: string;
  topic_id: number | null;
  opened_at: Date;
}

const silentRounds = new Set<string>();

async function viewOf(period: string) {
  const { round } = await readVoting(period);
  if (!round) throw new Error(`voting: round ${period} disappeared`);
  return round;
}

async function announce(input: { telegram: TopicTelegram; round: PendingRound }): Promise<void> {
  const { telegram, round } = input;
  const view = await viewOf(round.period);
  // Прошедшие — по утверждённому, а не по порогу: человек мог поправить галочки.
  const won: { studio: string }[] = await db('vote_history')
    .where({ period: round.period, won: true })
    .select('studio');
  await telegram.sendMessage(
    round.chat_id,
    resultsText({
      period: round.period,
      voters: view.voters,
      members: view.members ?? 0,
      tally: view.tally,
      passed: new Set(won.map((row) => row.studio)),
    }),
    {
      parse_mode: 'HTML',
      message_thread_id: featureConfig().pollsResultsTopicId ?? round.topic_id ?? undefined,
    },
  );
  await db('vote_rounds').where({ id: round.id }).update({ announced_at: db.fn.now() });
}

const readPending = (): Promise<PendingRound[]> =>
  db('vote_rounds').whereNull('announced_at').orderBy('period').select();

async function advance(input: {
  telegram: TopicTelegram;
  round: PendingRound;
  now: Date;
}): Promise<void> {
  const { telegram, round, now } = input;
  const deadline = closesAt({ period: round.period, openedAt: new Date(round.opened_at) });
  if (round.status !== 'approved' && now < deadline) return;
  if (round.status === 'open') await closeRound({ actorId: null, period: round.period });
  if (round.status !== 'approved' && !(await approveByRule(round.period))) {
    if (!silentRounds.has(round.period)) {
      logger.error({ period: round.period }, 'voting: no votes, the council has to approve');
      silentRounds.add(round.period);
    }
    return;
  }
  await announce({ telegram, round });
  logger.info({ period: round.period }, 'voting: results announced');
}

/** Один проход: двигает каждое необъявленное голосование настолько, насколько пора. */
export async function runAutoclose(input: { telegram: TopicTelegram; now?: Date }): Promise<void> {
  const now = input.now ?? new Date();
  for (const round of await readPending()) {
    try {
      await advance({ telegram: input.telegram, round, now });
    } catch (err) {
      logger.error({ err, period: round.period }, 'voting: autoclose step failed, will retry');
    }
  }
  await runTopicUpkeep({ telegram: input.telegram, now });
}

let timer: NodeJS.Timeout | null = null;
let running = false;

export function start(bot: Telegraf): void {
  if (timer) return;
  const tick = async (): Promise<void> => {
    if (running) return;
    running = true;
    try {
      await runAutoclose({ telegram: bot.telegram });
    } catch (err) {
      logger.error({ err }, 'voting: autoclose pass failed');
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
