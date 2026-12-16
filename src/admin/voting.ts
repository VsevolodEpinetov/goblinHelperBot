import { bot } from '../core/bot';
import { featureConfig } from '../core/config';
import { db } from '../db/client';
import { recordAudit } from '../features/audit';
import { addDynamicStudio, listCoreStudios, listDynamicStudios } from '../features/polls/repo';
import { EMPTY_OPTION, buildPollChunks } from '../features/polls/service';

import { HttpError } from './http';
import { readPlan, type PlanView } from './month-plan';

/**
 * Голосование за студии месяца. Кандидатов набирают в чате («+» в ответ на пост студии,
 * /add) и в админке; запуск рассылает телеграм-опросы в тему опросов общего чата, голоса
 * приходят боту и пишутся в vote_answers. Закрытие останавливает опросы, утверждение
 * переносит выбранных победителей в план месяца.
 *
 * Число победителей — половина участников общего чата, но не меньше пятидесяти:
 * так решил совет 2026-12-16. Галочки предлагаются по этому правилу, решает человек.
 */

export const MIN_WINNERS = 50;
export const ROUND_STATUSES = ['open', 'counting', 'approved'] as const;
export type RoundStatus = (typeof ROUND_STATUSES)[number];

export const winnersFor = (members: number): number =>
  Math.max(MIN_WINNERS, Math.floor(members / 2));

export interface Tally {
  studio: string;
  votes: number;
}

/**
 * Предложенные победители: первые N по голосам. Ничья на границе пропускает всех,
 * кто набрал столько же, сколько N-й: отрезать одного из равных — решать за совет.
 */
export function proposeWinners(input: { tally: readonly Tally[]; count: number }): Set<string> {
  const sorted = [...input.tally].filter((row) => row.votes > 0).sort((a, b) => b.votes - a.votes);
  if (sorted.length <= input.count) return new Set(sorted.map((row) => row.studio));
  const edge = sorted[input.count - 1]!.votes;
  return new Set(sorted.filter((row) => row.votes >= edge).map((row) => row.studio));
}

interface PollOption {
  text: string;
  /** Итог из остановленного опроса; до закрытия null — считаем по голосам. */
  votes: number | null;
}

interface RoundRow {
  id: number;
  period: string;
  status: RoundStatus;
  members: number | null;
  chat_id: string | null;
  topic_id: number | null;
  opened_at: Date;
  closed_at: Date | null;
  approved_at: Date | null;
}

interface PollRow {
  id: number;
  round_id: number;
  part: number;
  chat_id: string;
  message_id: number;
  poll_id: string;
  options: PollOption[];
}

interface AnswerRow {
  poll_id: string;
  user_id: string;
  option_ids: number[];
}

/** Подсчёт по опросам голосования: голоса по студиям и число проголосовавших людей. */
export function tallyPolls(input: { polls: readonly PollRow[]; answers: readonly AnswerRow[] }): {
  tally: Tally[];
  voters: number;
} {
  const votes = new Map<string, number>();
  const voters = new Set<string>();
  for (const poll of input.polls) {
    const counted = poll.options.every((option) => option.votes !== null);
    const answers = input.answers.filter((answer) => answer.poll_id === poll.poll_id);
    poll.options.forEach((option, index) => {
      if (option.text === EMPTY_OPTION) return;
      const live = answers.filter((answer) => answer.option_ids.includes(index)).length;
      votes.set(option.text, (votes.get(option.text) ?? 0) + (counted ? option.votes! : live));
    });
    for (const answer of answers) if (answer.option_ids.length > 0) voters.add(answer.user_id);
  }
  const tally = [...votes.entries()]
    .map(([studio, count]) => ({ studio, votes: count }))
    .sort((a, b) => b.votes - a.votes || a.studio.localeCompare(b.studio));
  return { tally, voters: voters.size };
}

export interface VotingView {
  period: string;
  /** Кандидаты на следующий запуск: основной и динамический списки бота. */
  candidates: { name: string; list: 'core' | 'chat' }[];
  round: {
    status: RoundStatus;
    openedAt: string;
    closedAt: string | null;
    approvedAt: string | null;
    members: number | null;
    voters: number;
    polls: number;
    winners: number | null;
    tally: (Tally & { proposed: boolean })[];
    link: string | null;
  } | null;
  rounds: { period: string; status: RoundStatus }[];
  plan: PlanView;
}

const chatLink = (input: { chatId: string; messageId: number }): string =>
  `https://t.me/c/${input.chatId.replace(/^-100/, '')}/${input.messageId}`;

export async function readVoting(period: string): Promise<VotingView> {
  const [core, dynamic, round, rounds, plan] = await Promise.all([
    listCoreStudios(db),
    listDynamicStudios(db),
    db('vote_rounds').where({ period }).first() as Promise<RoundRow | undefined>,
    db('vote_rounds').select('period', 'status').orderBy('period', 'desc') as Promise<
      { period: string; status: RoundStatus }[]
    >,
    readPlan(period),
  ]);
  const candidates = [
    ...core.map((row) => ({ name: row.name, list: 'core' as const })),
    ...dynamic.map((row) => ({ name: row.name, list: 'chat' as const })),
  ].sort((a, b) => a.name.toLowerCase().localeCompare(b.name.toLowerCase()));
  return { period, candidates, round: round ? await roundView(round) : null, rounds, plan };
}

async function roundView(round: RoundRow): Promise<NonNullable<VotingView['round']>> {
  const polls: PollRow[] = await db('vote_polls').where({ round_id: round.id }).orderBy('part');
  const answers: AnswerRow[] = polls.length
    ? await db('vote_answers').whereIn(
        'poll_id',
        polls.map((poll) => poll.poll_id),
      )
    : [];
  const { tally, voters } = tallyPolls({ polls, answers });
  const winners = round.members === null ? null : winnersFor(round.members);
  const proposed = winners === null ? new Set<string>() : proposeWinners({ tally, count: winners });
  const first = polls[0];
  return {
    status: round.status,
    openedAt: new Date(round.opened_at).toISOString(),
    closedAt: round.closed_at ? new Date(round.closed_at).toISOString() : null,
    approvedAt: round.approved_at ? new Date(round.approved_at).toISOString() : null,
    members: round.members,
    voters,
    polls: polls.length,
    winners,
    tally: tally.map((row) => ({ ...row, proposed: proposed.has(row.studio) })),
    link: first ? chatLink({ chatId: String(first.chat_id), messageId: first.message_id }) : null,
  };
}

async function roundOf(period: string): Promise<RoundRow> {
  const round: RoundRow | undefined = await db('vote_rounds').where({ period }).first();
  if (!round) throw new HttpError(404, 'not_found', 'Голосования за этот месяц нет');
  return round;
}

export async function addCandidate(input: {
  actorId: number;
  name: string;
  period: string;
}): Promise<VotingView> {
  const name = input.name.trim();
  if ((await addDynamicStudio(db, name)) === 'duplicate') {
    throw new HttpError(409, 'candidate_exists', 'Эта студия уже в кандидатах');
  }
  await recordAudit({
    actorId: input.actorId,
    kind: 'voting',
    action: 'voting.candidate_add',
    detail: { name },
  });
  return readVoting(input.period);
}

export async function removeCandidate(input: {
  actorId: number;
  name: string;
  period: string;
}): Promise<VotingView> {
  const removed =
    (await db('polls_studios').where({ name: input.name }).delete()) +
    (await db('polls_core_studios').where({ name: input.name }).delete());
  if (removed === 0) throw new HttpError(404, 'not_found', 'Такого кандидата нет');
  await recordAudit({
    actorId: input.actorId,
    kind: 'voting',
    action: 'voting.candidate_remove',
    detail: { name: input.name },
  });
  return readVoting(input.period);
}

/**
 * Запуск: опросы уходят в тему опросов общего чата. Динамический список после запуска
 * пустеет — кандидаты этого голосования уже в опросах, а «+» копит следующих.
 */
export async function launchRound(input: { actorId: number; period: string }): Promise<VotingView> {
  const { mainGroupId, pollsTopicId } = featureConfig();
  if (!mainGroupId)
    throw new HttpError(409, 'no_group', 'Общий чат не настроен — опросы слать некуда');
  if (await db('vote_rounds').where({ period: input.period }).first('id')) {
    throw new HttpError(409, 'round_exists', 'Голосование за этот месяц уже запускали');
  }
  const names = (await readVoting(input.period)).candidates.map((row) => row.name);
  if (names.length === 0)
    throw new HttpError(409, 'no_candidates', 'Кандидатов нет — голосовать не за кого');

  const chunks = buildPollChunks(names);
  const sent: Omit<PollRow, 'id' | 'round_id'>[] = [];
  for (const [index, options] of chunks.entries()) {
    const message = await bot.telegram.sendPoll(
      mainGroupId,
      `Голосование за ${monthTitle(input.period)}. Часть ${index + 1}`,
      options,
      { is_anonymous: false, allows_multiple_answers: true, message_thread_id: pollsTopicId },
    );
    sent.push({
      part: index + 1,
      chat_id: String(mainGroupId),
      message_id: message.message_id,
      poll_id: message.poll.id,
      options: options.map((text) => ({ text, votes: null })),
    });
  }
  await db.transaction(async (trx) => {
    const [round] = await trx('vote_rounds')
      .insert({
        period: input.period,
        status: 'open',
        chat_id: mainGroupId,
        topic_id: pollsTopicId ?? null,
        opened_by: input.actorId,
      })
      .returning('id');
    const roundId = Number(typeof round === 'object' ? round.id : round);
    await trx('vote_polls').insert(
      sent.map((poll) => ({ ...poll, round_id: roundId, options: JSON.stringify(poll.options) })),
    );
    await trx('polls_studios').delete();
  });
  await recordAudit({
    actorId: input.actorId,
    kind: 'voting',
    action: 'voting.launch',
    detail: { period: input.period, candidates: names.length, polls: chunks.length },
  });
  return readVoting(input.period);
}

/** Закрытие останавливает опросы и запоминает итог и число участников чата на этот момент. */
export async function closeRound(input: { actorId: number; period: string }): Promise<VotingView> {
  const round = await roundOf(input.period);
  if (round.status !== 'open') throw new HttpError(409, 'round_closed', 'Голосование уже закрыто');
  const polls: PollRow[] = await db('vote_polls').where({ round_id: round.id }).orderBy('part');
  for (const poll of polls) {
    const stopped = await bot.telegram.stopPoll(poll.chat_id, poll.message_id).catch(() => null);
    if (!stopped) continue;
    const options = poll.options.map((option, index) => ({
      text: option.text,
      votes: stopped.options[index]?.voter_count ?? 0,
    }));
    await db('vote_polls')
      .where({ id: poll.id })
      .update({ options: JSON.stringify(options) });
  }
  // В числе участников и сам бот: вычитаем его, как всегда делал /count.
  const members = (await bot.telegram.getChatMembersCount(round.chat_id ?? '')) - 1;
  await db('vote_rounds')
    .where({ id: round.id })
    .update({ status: 'counting', members, closed_at: db.fn.now() });
  await recordAudit({
    actorId: input.actorId,
    kind: 'voting',
    action: 'voting.close',
    detail: { period: input.period, members },
  });
  return readVoting(input.period);
}

/**
 * Утверждение: выбранные студии становятся планом месяца. Имя в опросе бывает не тем,
 * под которым студию знает шеринг (`RN Estudio Tribes`), поэтому каждой строке можно
 * передать имя для плана.
 */
export async function approveRound(input: {
  actorId: number;
  period: string;
  winners: { studio: string; as: string }[];
}): Promise<VotingView> {
  const round = await roundOf(input.period);
  if (round.status !== 'counting') {
    throw new HttpError(409, 'round_not_counting', 'Сначала закрой голосование');
  }
  const view = await roundView(round);
  const votesOf = new Map(view.tally.map((row) => [row.studio, row.votes]));
  const unknown = input.winners.find((winner) => !votesOf.has(winner.studio));
  if (unknown)
    throw new HttpError(400, 'bad_request', `«${unknown.studio}» в этом голосовании не было`);
  await db.transaction(async (trx) => {
    for (const winner of input.winners) {
      await trx('month_plan')
        .insert({
          period: input.period,
          studio: winner.as.trim() || winner.studio,
          origin: 'vote',
          votes: votesOf.get(winner.studio) ?? 0,
        })
        .onConflict(['period', 'studio'])
        .merge({ votes: votesOf.get(winner.studio) ?? 0, updated_at: trx.fn.now() });
    }
    await trx('vote_rounds')
      .where({ id: round.id })
      .update({ status: 'approved', approved_by: input.actorId, approved_at: trx.fn.now() });
  });
  await recordAudit({
    actorId: input.actorId,
    kind: 'voting',
    action: 'voting.approve',
    detail: { period: input.period, winners: input.winners.length },
  });
  return readVoting(input.period);
}

const MONTHS = [
  'январь',
  'февраль',
  'март',
  'апрель',
  'май',
  'июнь',
  'июль',
  'август',
  'сентябрь',
  'октябрь',
  'ноябрь',
  'декабрь',
];

function monthTitle(period: string): string {
  const [year, month] = period.split('_').map(Number) as [number, number];
  return `${MONTHS[month - 1]} ${year}`;
}

/** Голос из бота: последний ответ участника в опросе голосования. Чужие опросы пропускаем. */
export async function recordPollAnswer(input: {
  pollId: string;
  userId: number;
  optionIds: number[];
}): Promise<void> {
  const known = await db('vote_polls').where({ poll_id: input.pollId }).first('id');
  if (!known) return;
  await db('vote_answers')
    .insert({
      poll_id: input.pollId,
      user_id: input.userId,
      option_ids: JSON.stringify(input.optionIds),
    })
    .onConflict(['poll_id', 'user_id'])
    .merge({ option_ids: JSON.stringify(input.optionIds), answered_at: db.fn.now() });
}
