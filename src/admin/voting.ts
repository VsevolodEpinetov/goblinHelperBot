import { bot } from '../core/bot';
import { featureConfig } from '../core/config';
import { logger } from '../core/observability';
import { db } from '../db/client';
import { recordAudit } from '../features/audit';
import { closesAt } from '../features/polls/deadline';
import {
  addCoreStudio,
  addDynamicStudio,
  listCoreStudios,
  listDynamicStudios,
  type CandidateOrigin,
} from '../features/polls/repo';
import { EMPTY_OPTION, buildPollChunks } from '../features/polls/service';
import { studioKey } from '../shared/studio-key';

import { HttpError } from './http';
import { readPlan, type PlanView } from './month-plan';
import { matchSharing } from './sharing';

/**
 * Голосование за студии месяца. Кандидатов набирают в чате («+» в ответ на пост студии,
 * /add) и в админке; запуск рассылает телеграм-опросы в тему опросов общего чата, голоса
 * приходят боту и пишутся в vote_answers. Закрытие останавливает опросы, утверждение
 * переносит победителей в план месяца и убирает оттуда проигравших. В срок и то и другое
 * делает сам бот (features/polls/autoclose.ts), раньше срока — человек в админке.
 *
 * Проходит студия, за которую проголосовали не меньше PASS_PERCENT участников общего чата:
 * решение владельца от 2026-12-27. Прежнее правило, «не меньше пятидесяти победителей»,
 * пропускало всех: кандидатов бывает 16–37.
 */

export const PASS_PERCENT = 8;
export const ROUND_STATUSES = ['open', 'counting', 'approved'] as const;
export type RoundStatus = (typeof ROUND_STATUSES)[number];

/** Процент от участников чата с округлением вверх, как его всегда считал /count. */
export const percentOf = (votes: number, members: number): number =>
  Math.ceil((votes / Math.max(1, members)) * 100);

export interface Tally {
  studio: string;
  votes: number;
}

/** Прошедшие студии: порог сверяется с тем же округлённым процентом, что видят люди. */
export function proposeWinners(input: { tally: readonly Tally[]; members: number }): Set<string> {
  return new Set(
    input.tally
      .filter((row) => row.votes > 0 && percentOf(row.votes, input.members) >= PASS_PERCENT)
      .map((row) => row.studio),
  );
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

/** Как студия выступала в последних голосованиях. */
export interface StudioHistory {
  /** В скольких из последних голосований участвовала. */
  ran: number;
  won: number;
  /** Средний процент от участников чата; null, если процентов не сохранилось. */
  percent: number | null;
  last: { period: string; won: boolean; percent: number | null } | null;
}

export interface VotingCandidate {
  name: string;
  list: 'core' | 'chat';
  /** core — студия ядра, иначе откуда предложена. */
  origin: 'core' | CandidateOrigin;
  /** Пост по шаблону или превью ядра в теме голосований. */
  link: string | null;
  history: StudioHistory | null;
}

export interface CoreStudio {
  name: string;
  since: string;
  link: string | null;
  history: StudioHistory | null;
}

export interface VotingView {
  period: string;
  /** Кандидаты на следующий запуск: ядро и предложенные (тред, «+», админка). */
  candidates: VotingCandidate[];
  /** Опросы ровно в том виде, в каком их разошлёт запуск. */
  ballots: string[][];
  core: CoreStudio[];
  /** Студии не из ядра, которые часто проходят: кандидаты в ядро. */
  suggestions: (StudioHistory & { name: string })[];
  /** Сколько последних голосований берётся для истории. */
  historyRounds: number;
  round: {
    status: RoundStatus;
    openedAt: string;
    closedAt: string | null;
    approvedAt: string | null;
    members: number | null;
    voters: number;
    polls: number;
    /** Сколько процентов участников нужно, чтобы пройти. */
    passPercent: number;
    /** Когда бот закроет и утвердит голосование сам. */
    closesAt: string;
    tally: (Tally & { proposed: boolean })[];
    link: string | null;
  } | null;
  rounds: { period: string; status: RoundStatus }[];
  plan: PlanView;
}

const chatLink = (input: { chatId: string; messageId: number }): string =>
  `https://t.me/c/${input.chatId.replace(/^-100/, '')}/${input.messageId}`;

export const HISTORY_ROUNDS = 12;
/** Сколько раз за последние голосования студия должна пройти, чтобы её предложить в ядро. */
export const SUGGEST_WINS = 6;

interface HistoryRow {
  period: string;
  studio: string;
  won: boolean;
  percent: number | null;
}

/** История по ключу студии за последние голосования (по убыванию месяца). */
export function summarizeHistory(
  rows: readonly HistoryRow[],
): Map<string, StudioHistory & { name: string }> {
  const sorted = [...rows].sort((a, b) => b.period.localeCompare(a.period));
  const result = new Map<string, StudioHistory & { name: string; percents: number[] }>();
  for (const row of sorted) {
    const key = studioKey(row.studio);
    const entry = result.get(key) ?? {
      name: row.studio,
      ran: 0,
      won: 0,
      percent: null,
      percents: [],
      last: { period: row.period, won: row.won, percent: row.percent },
    };
    entry.ran += 1;
    if (row.won) entry.won += 1;
    if (row.percent !== null) entry.percents.push(row.percent);
    result.set(key, entry);
  }
  const summary = new Map<string, StudioHistory & { name: string }>();
  for (const [key, { percents, ...entry }] of result) {
    const average = percents.length
      ? Math.round(percents.reduce((sum, value) => sum + value, 0) / percents.length)
      : null;
    summary.set(key, { ...entry, percent: average });
  }
  return summary;
}

async function recentHistory(): Promise<Map<string, StudioHistory & { name: string }>> {
  const periods: { period: string }[] = await db('vote_history')
    .distinct('period')
    .orderBy('period', 'desc')
    .limit(HISTORY_ROUNDS);
  if (periods.length === 0) return new Map();
  const rows: HistoryRow[] = await db('vote_history')
    .whereIn(
      'period',
      periods.map((row) => row.period),
    )
    .select('period', 'studio', 'won', 'percent');
  return summarizeHistory(rows);
}

const threadLink = (messageId: number | null): string | null => {
  const { mainGroupId } = featureConfig();
  return messageId && mainGroupId ? chatLink({ chatId: mainGroupId, messageId }) : null;
};

const byName = (a: { name: string }, b: { name: string }): number =>
  a.name.toLowerCase().localeCompare(b.name.toLowerCase());

export async function readVoting(period: string): Promise<VotingView> {
  const [coreRows, dynamic, round, rounds, plan, history] = await Promise.all([
    listCoreStudios(db),
    listDynamicStudios(db),
    db('vote_rounds').where({ period }).first() as Promise<RoundRow | undefined>,
    db('vote_rounds').select('period', 'status').orderBy('period', 'desc') as Promise<
      { period: string; status: RoundStatus }[]
    >,
    readPlan(period),
    recentHistory(),
  ]);
  const historyOf = (name: string): StudioHistory | null => {
    const found = history.get(studioKey(name));
    if (!found) return null;
    return { ran: found.ran, won: found.won, percent: found.percent, last: found.last };
  };
  const coreKeys = new Set(coreRows.map((row) => studioKey(row.name)));
  const core: CoreStudio[] = coreRows.map((row) => ({
    name: row.name,
    since: new Date(row.created_at).toISOString(),
    link: threadLink(row.message_id),
    history: historyOf(row.name),
  }));
  // Предложенное другим написанием студии ядра в опрос второй раз не идёт.
  const proposed = dynamic.filter((row) => !coreKeys.has(studioKey(row.name)));
  const candidates: VotingCandidate[] = [
    ...core.map((row) => ({
      name: row.name,
      list: 'core' as const,
      origin: 'core' as const,
      link: row.link,
      history: row.history,
    })),
    ...proposed.map((row) => ({
      name: row.name,
      list: 'chat' as const,
      origin: row.origin,
      link: threadLink(row.message_id),
      history: historyOf(row.name),
    })),
  ].sort(byName);
  const suggestions = [...history.entries()]
    .filter(([key, entry]) => !coreKeys.has(key) && entry.won >= SUGGEST_WINS)
    .map(([, entry]) => entry)
    .sort((a, b) => b.won - a.won || byName(a, b));
  return {
    period,
    candidates,
    ballots: buildPollChunks(candidates.map((row) => row.name)),
    core,
    suggestions,
    historyRounds: HISTORY_ROUNDS,
    round: round ? await roundView(round) : null,
    rounds,
    plan,
  };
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
  const proposed =
    round.members === null ? new Set<string>() : proposeWinners({ tally, members: round.members });
  const first = polls[0];
  return {
    status: round.status,
    openedAt: new Date(round.opened_at).toISOString(),
    closedAt: round.closed_at ? new Date(round.closed_at).toISOString() : null,
    approvedAt: round.approved_at ? new Date(round.approved_at).toISOString() : null,
    members: round.members,
    voters,
    polls: polls.length,
    passPercent: PASS_PERCENT,
    closesAt: closesAt({
      period: round.period,
      openedAt: new Date(round.opened_at),
    }).toISOString(),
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
  const key = studioKey(name);
  // Другое написание той же студии в опрос не пускаем: в списке оно бы просто не появилось.
  const inCore = (await listCoreStudios(db)).find((row) => studioKey(row.name) === key);
  if (inCore) throw new HttpError(409, 'candidate_exists', `«${inCore.name}» уже в ядре`);
  const proposed = (await listDynamicStudios(db)).find((row) => studioKey(row.name) === key);
  if (
    proposed ||
    (await addDynamicStudio(db, { name, origin: 'admin', addedBy: input.actorId })) === 'duplicate'
  ) {
    throw new HttpError(409, 'candidate_exists', `«${proposed?.name ?? name}» уже в кандидатах`);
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
 * Ядро голосования: студии, которые идут в опрос каждый месяц без предложения.
 * Перевод в ядро забирает студию из предложенных, чтобы она не попала в опрос дважды.
 * Убранная из ядра студия просто перестаёт идти в опросы: предложить её можно снова.
 */
export async function setCore(input: {
  actorId: number;
  name: string;
  on: boolean;
  period: string;
}): Promise<VotingView> {
  const name = input.name.trim();
  const key = studioKey(name);
  const core = await listCoreStudios(db);
  const existing = core.find((row) => studioKey(row.name) === key);
  if (input.on) {
    if (existing) throw new HttpError(409, 'core_exists', `«${existing.name}» уже в ядре`);
    await db.transaction(async (trx) => {
      await addCoreStudio(trx, { name, addedBy: input.actorId });
      const proposed = await listDynamicStudios(trx);
      const same = proposed.filter((row) => studioKey(row.name) === key).map((row) => row.id);
      if (same.length) await trx('polls_studios').whereIn('id', same).delete();
    });
  } else {
    if (!existing) throw new HttpError(404, 'not_found', 'Такой студии в ядре нет');
    await db('polls_core_studios').where({ id: existing.id }).delete();
  }
  await recordAudit({
    actorId: input.actorId,
    kind: 'voting',
    action: input.on ? 'voting.core_add' : 'voting.core_remove',
    detail: { name: existing?.name ?? name },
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
  const { candidates, ballots: chunks } = await readVoting(input.period);
  const names = candidates.map((row) => row.name);
  if (names.length === 0)
    throw new HttpError(409, 'no_candidates', 'Кандидатов нет — голосовать не за кого');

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

/**
 * Итог остановленного опроса; null — Телеграм его уже не отдаст (опрос остановлен раньше
 * или удалён), тогда считаем по голосам, которые бот записывал сам. Временный сбой
 * пробрасываем: объявлять итоги, пока в опросе ещё голосуют, нельзя.
 */
async function stopPoll(poll: PollRow): Promise<number[] | null> {
  try {
    const stopped = await bot.telegram.stopPoll(poll.chat_id, poll.message_id);
    return poll.options.map((option, index) => stopped.options[index]?.voter_count ?? 0);
  } catch (err) {
    const code = (err as { response?: { error_code?: number } }).response?.error_code;
    logger.warn({ err, messageId: poll.message_id }, 'voting: poll not stopped');
    if (code === 400) return null;
    throw new HttpError(
      502,
      'telegram_failed',
      'Телеграм не остановил опрос, голосование пока открыто. Попробуй ещё раз',
    );
  }
}

/**
 * Закрытие останавливает опросы и запоминает итог и число участников чата на этот момент.
 * Прерванное на середине закрытие можно повторить. actorId null — закрыл бот по сроку.
 */
export async function closeRound(input: {
  actorId: number | null;
  period: string;
}): Promise<VotingView> {
  const round = await roundOf(input.period);
  if (round.status !== 'open') throw new HttpError(409, 'round_closed', 'Голосование уже закрыто');
  const polls: PollRow[] = await db('vote_polls').where({ round_id: round.id }).orderBy('part');
  // В числе участников и сам бот: вычитаем его, как всегда делал /count.
  const members = (await bot.telegram.getChatMembersCount(round.chat_id ?? '')) - 1;
  for (const poll of polls) {
    const votes = await stopPoll(poll);
    if (!votes) continue;
    const options = poll.options.map((option, index) => ({
      text: option.text,
      votes: votes[index]!,
    }));
    await db('vote_polls')
      .where({ id: poll.id })
      .update({ options: JSON.stringify(options) });
  }
  const closed = await db('vote_rounds')
    .where({ id: round.id, status: 'open' })
    .update({ status: 'counting', members, closed_at: db.fn.now() });
  if (!closed) throw new HttpError(409, 'round_closed', 'Голосование уже закрыто');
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
 * передать имя для плана. Проигравшие из плана уходят: он переносится с прошлых месяцев,
 * и без этого агент залил бы их всё равно. Залитое и добавленное руками остаётся.
 */
export async function approveRound(input: {
  actorId: number | null;
  period: string;
  winners: { studio: string; as: string }[];
  /** Прошедшие студии, которых нет в шеринге: агенту их взять неоткуда. */
  missing?: string[];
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
  const chosen = new Set(input.winners.map((winner) => winner.studio));
  const changes: PlanChanges = { added: [], removed: [], missing: input.missing ?? [] };
  await db.transaction(async (trx) => {
    // Статус меняется первым: он же замок от второго утверждения из другого процесса.
    const taken = await trx('vote_rounds')
      .where({ id: round.id, status: 'counting' })
      .update({ status: 'approved', approved_by: input.actorId, approved_at: trx.fn.now() });
    if (!taken) throw new HttpError(409, 'round_approved', 'Итоги уже утвердили');
    // История для решений по ядру: каждая студия этого голосования, прошла она или нет.
    if (view.tally.length)
      await trx('vote_history')
        .insert(
          view.tally.map((row) => ({
            period: input.period,
            studio: row.studio,
            won: chosen.has(row.studio),
            votes: row.votes,
            percent: round.members ? percentOf(row.votes, round.members) : null,
            origin: 'round',
          })),
        )
        .onConflict(['period', 'studio'])
        .merge();
    const plan: { id: number; studio: string; origin: string; status: string }[] = await trx(
      'month_plan',
    )
      .where({ period: input.period })
      .select('id', 'studio', 'origin', 'status');
    const kept = new Set<string>();
    for (const winner of input.winners) {
      const wanted = winner.as.trim() || winner.studio;
      const keys = [studioKey(wanted), studioKey(winner.studio)];
      // Студия уже в плане под другим написанием: вторая строка дала бы вторую заливку.
      const same = plan.find((row) => keys.includes(studioKey(row.studio)));
      const studio = same?.studio ?? wanted;
      for (const key of [...keys, studioKey(studio)]) kept.add(key);
      if (!same) changes.added.push(studio);
      await trx('month_plan')
        .insert({
          period: input.period,
          studio,
          origin: 'vote',
          votes: votesOf.get(winner.studio) ?? 0,
        })
        .onConflict(['period', 'studio'])
        .merge({ votes: votesOf.get(winner.studio) ?? 0, updated_at: trx.fn.now() });
    }
    const lost = new Set(
      view.tally
        .filter((row) => !chosen.has(row.studio))
        .map((row) => studioKey(row.studio))
        .filter((key) => !kept.has(key)),
    );
    const dropped = plan.filter(
      (row) =>
        lost.has(studioKey(row.studio)) &&
        row.origin !== 'manual' &&
        row.status !== 'uploaded' &&
        row.status !== 'flawed',
    );
    if (dropped.length) {
      await trx('month_plan')
        .whereIn(
          'id',
          dropped.map((row) => row.id),
        )
        .delete();
      changes.removed.push(...dropped.map((row) => row.studio));
    }
  });
  await recordAudit({
    actorId: input.actorId,
    kind: 'voting',
    action: 'voting.approve',
    detail: { period: input.period, winners: input.winners.length, ...changes },
  });
  return readVoting(input.period);
}

/** Что утверждение сделало с планом месяца: пишется в журнал совета. */
interface PlanChanges {
  added: string[];
  removed: string[];
  missing: string[];
}

/**
 * Утверждение по сроку, без человека: берём прошедших по порогу. Возвращает false, если
 * не голосовал никто: это скорее сбой учёта, чем воля чата, и чистить план по нему нельзя.
 */
export async function approveByRule(period: string): Promise<boolean> {
  const view = await roundView(await roundOf(period));
  if (!view.tally.some((row) => row.votes > 0)) return false;
  const passed = view.tally.filter((row) => row.proposed).map((row) => row.studio);
  const matches = await matchSharing(passed).catch((err: unknown) => {
    logger.warn({ err }, 'voting: sharing snapshot not read');
    return null;
  });
  await approveRound({
    actorId: null,
    period,
    winners: passed.map((studio) => {
      const match = matches?.get(studio);
      return { studio, as: match?.state === 'found' ? match.name : studio };
    }),
    missing: passed.filter((studio) => matches?.get(studio)?.state === 'missing'),
  });
  return true;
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
