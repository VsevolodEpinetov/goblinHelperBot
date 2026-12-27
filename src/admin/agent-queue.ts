import { db } from '../db/client';

import { AgentSnapshot, buildStatus, type AgentStatus } from './agent-status';
import {
  buildSessions,
  buildThreads,
  threadNumber,
  type SessionState,
  type Stream,
  type Thread,
} from './agent-threads';

/**
 * Очередь агента: что он собирается собрать, что делает сейчас, сколько это займёт и на что
 * уходит время. Всё считается из журнала событий, который присылает сам агент.
 */

export type StepKind = 'download' | 'unpack' | 'assemble' | 'upload';
export const STEP_KINDS: readonly StepKind[] = ['download', 'unpack', 'assemble', 'upload'];

export const EVENT_TYPES = [
  'plan',
  'start',
  'end',
  'progress',
  'wait',
  /** Обрыв связи, после которого шаг пробует снова. */
  'retry',
  /** Файл скачан целиком. */
  'file',
  /** Решение людей в чате превью. */
  'review',
  /** Работа не про релиз: сверка коллекций, составы чатов, каталог. */
  'task',
  /** Начало и конец прогона агента. */
  'run',
  /** Скрипт взял сессию Telegram или отпустил её: label — сессия, source — скрипт. */
  'session',
  /** Машина включилась. */
  'boot',
  /** Строка технического лога. */
  'log',
] as const;
export type EventType = (typeof EVENT_TYPES)[number];
/** Пометка конца шага, который не сломался, а был оборван снаружи. */
export const INTERRUPTED = 'interrupted';

export interface AgentEvent {
  at: string;
  type: EventType;
  period: string | null;
  studio: string | null;
  kind: StepKind | null;
  source: string | null;
  bytes: number | null;
  done: number | null;
  ok: boolean | null;
  note: string | null;
  label: string | null;
  detail: string | null;
  items: Array<{
    studio: string;
    source: string;
    bytes: number;
    files: number;
    built: boolean;
  }> | null;
}

export type Stage =
  | 'queued'
  | 'download'
  | 'unpack'
  | 'assemble'
  | 'built'
  | 'waiting'
  | 'upload'
  | 'uploaded'
  | 'interrupted'
  | 'failed';

export interface QueueItem {
  period: string;
  studio: string;
  source: string | null;
  bytes: number;
  stage: Stage;
  /** На каком шаге стоит или оборвалось. */
  step: StepKind | null;
  /** Что именно сломалось или чего ждёт релиз. */
  note: string | null;
  /** Когда начался текущий шаг. */
  since: string | null;
  /** Сколько скачано, пока идёт скачивание. */
  done: number | null;
  /** Сколько примерно осталось до готового бандла, секунды; null — не оценить или уже собран. */
  etaSeconds: number | null;
}

export interface KindStats {
  kind: StepKind;
  steps: number;
  seconds: number;
  bytes: number;
  failed: number;
}

export interface SourceSpeed {
  source: string;
  steps: number;
  seconds: number;
  bytes: number;
}

export interface AgentQueue {
  status: AgentStatus;
  current: QueueItem | null;
  /** Всё, что идёт прямо сейчас: скачивания, сборка и заливка бывают одновременно. */
  streams: Stream[];
  /** Те же релизы по рабочим местам агента, вместе со свободными местами. */
  threads: Thread[];
  sessions: SessionState[];
  /** Работа не про релиз, которая идёт сейчас. */
  activity: { label: string; since: string } | null;
  /** Чем кончилась последняя работа каждого вида: ключ — дело агента. */
  tasks: Record<string, { at: string; ok: boolean | null; note: string | null }>;
  /** Последнее событие от агента: по нему видно, жив ли он. */
  lastSeen: string | null;
  items: QueueItem[];
  totalEtaSeconds: number | null;
  stats: { days: number; kinds: KindStats[]; downloadBySource: SourceSpeed[] };
  /** Скорость шагов, по которой считается оценка, байт в секунду. */
  speeds: Record<StepKind, number | null>;
}

const STATS_DAYS = 30;
const PLAN_DAYS = 14;
/** Сколько релизов агент качает одновременно. */
const DOWNLOAD_STREAMS = 2;
/** Прогресс скачивания приходит раз в минуту; тишина дольше значит, что оно встало. */
const STALE_MS = 6 * 60 * 1000;
/** Без снимка машины столько же молчания значит, что процесс умер. */
const DEAD_MS = 20 * 60 * 1000;

const seconds = (from: string, to: string): number =>
  Math.max(0, (Date.parse(to) - Date.parse(from)) / 1000);

export interface StepRun {
  kind: StepKind;
  /** Номер потока агента, если он его назвал. */
  thread: number | null;
  source: string | null;
  bytes: number;
  startedAt: string;
  endedAt: string | null;
  ok: boolean | null;
  note: string | null;
  detail: string | null;
  interrupted: boolean;
  retries: Array<{ at: string; note: string | null }>;
  files: Array<{ name: string; bytes: number | null; at: string }>;
  done: number | null;
  progressAt: string | null;
}

/** До 22.12.2026 вместо причины в журнал попадали предупреждения Node и адреса исходников. */
const NOISE = /ExperimentalWarning|DeprecationWarning|^node:internal|^file:\/\/\//;
const readable = (note: string | null): string | null =>
  note && NOISE.test(note) ? 'причина не записалась' : note;
const LOST_NOTE = 'процесс оборвался, причина не записана';

/** Скачивание сообщает о себе раз в минуту. Дольше молчит только оборвавшееся. */
const LOST_DOWNLOAD_MS = 40 * 60 * 1000;
const isBuild = (kind: StepKind): boolean => kind === 'unpack' || kind === 'assemble';

/**
 * Сводит поток событий в шаги: начало, прогресс и конец одного шага одного релиза.
 *
 * Рядом идут до двух скачиваний, одна сборка и одна заливка. Поэтому новый шаг означает, что
 * оборвался только прежний незакрытый шаг того же рода: процесс убили раньше, чем он успел
 * об этом сказать. То же правило у сторожа на ПК, в watch-lib.mjs.
 */
function stepsOf(events: readonly AgentEvent[]): Map<string, StepRun[]> {
  const byItem = new Map<string, StepRun[]>();
  const opened = new Map<string, StepRun>();
  const abandon = (at: string, lost: (run: StepRun) => boolean): void => {
    for (const [key, run] of opened) {
      if (!lost(run)) continue;
      run.endedAt = run.progressAt ?? at;
      run.ok = false;
      run.interrupted = true;
      run.note = LOST_NOTE;
      opened.delete(key);
    }
  };
  for (const event of events) {
    if (event.type === 'run' && event.label === 'start')
      abandon(event.at, (run) => run.kind !== 'upload');
    if (!event.period || !event.studio || !event.kind) continue;
    const { kind } = event;
    const key = `${event.period}|${event.studio}`;
    const stepKey = `${key}|${kind}`;
    if (event.type === 'start') {
      const again = opened.get(stepKey);
      abandon(
        event.at,
        (run) =>
          run === again ||
          (run.kind === 'upload' && kind === 'upload') ||
          (isBuild(run.kind) && isBuild(kind)) ||
          (run.kind === 'download' &&
            Date.parse(event.at) - Date.parse(run.progressAt ?? run.startedAt) > LOST_DOWNLOAD_MS),
      );
      const run: StepRun = {
        kind,
        thread: threadNumber(event.label),
        source: event.source,
        bytes: Number(event.bytes ?? 0),
        startedAt: event.at,
        endedAt: null,
        ok: null,
        note: null,
        detail: null,
        interrupted: false,
        retries: [],
        files: [],
        done: null,
        progressAt: null,
      };
      byItem.set(key, [...(byItem.get(key) ?? []), run]);
      opened.set(stepKey, run);
      continue;
    }
    const run = opened.get(stepKey);
    if (!run) continue;
    if (event.type === 'progress') {
      run.done = Number(event.done ?? 0);
      run.progressAt = event.at;
    } else if (event.type === 'retry') {
      run.retries.push({ at: event.at, note: event.note });
    } else if (event.type === 'file' && event.label) {
      run.files.push({ name: event.label, bytes: event.bytes, at: event.at });
    } else if (event.type === 'end') {
      run.endedAt = event.at;
      run.ok = event.ok;
      run.note = readable(event.note);
      run.detail = event.detail;
      run.interrupted = event.label === INTERRUPTED;
      opened.delete(stepKey);
    }
  }
  return byItem;
}

/** Шаг открыт, а процесса уже нет: снимок машины свежее последней вести и агента не видит. */
function closeDead(input: {
  runs: Map<string, StepRun[]>;
  snapshot: AgentSnapshot | null;
  now: string;
}): void {
  const alive = (kind: StepKind): boolean => {
    const { agent, shipper } = input.snapshot!;
    return kind === 'upload' && shipper ? shipper.alive : agent.alive;
  };
  for (const run of [...input.runs.values()].flat()) {
    if (run.endedAt !== null) continue;
    const heardAt = run.progressAt ?? run.startedAt;
    const dead = input.snapshot
      ? !alive(run.kind) && input.snapshot.at > heardAt
      : run.kind === 'download' && Date.parse(input.now) - Date.parse(heardAt) > DEAD_MS;
    if (!dead) continue;
    run.endedAt = heardAt;
    run.ok = false;
    run.interrupted = true;
    run.note = LOST_NOTE;
  }
}

/** Пометка «доложить», которую агент ещё не взял: в его событиях её пока нет. */
export interface WaitingMark {
  period: string;
  studio: string;
  source: string | null;
}

export function buildQueue(input: {
  events: readonly AgentEvent[];
  now: string;
  marks?: readonly WaitingMark[];
  snapshot?: AgentSnapshot | null;
}): AgentQueue {
  const events = [...input.events].sort((left, right) => left.at.localeCompare(right.at));
  const now = input.now;
  const snapshot = input.snapshot ?? null;
  const stepsByItem = stepsOf(events);
  closeDead({ runs: stepsByItem, snapshot, now });
  const allRuns = [...stepsByItem.values()].flat();
  const statsFrom = new Date(Date.parse(now) - STATS_DAYS * 86400_000).toISOString();
  const finished = allRuns.filter(
    (run) => run.endedAt && !run.interrupted && run.startedAt >= statsFrom,
  );

  const kinds: KindStats[] = STEP_KINDS.map((kind) => {
    const runs = finished.filter((run) => run.kind === kind);
    return {
      kind,
      steps: runs.length,
      seconds: runs.reduce((sum, run) => sum + seconds(run.startedAt, run.endedAt!), 0),
      bytes: runs.filter((run) => run.ok).reduce((sum, run) => sum + run.bytes, 0),
      failed: runs.filter((run) => run.ok === false).length,
    };
  });
  const speedOf = (runs: StepRun[]): number | null => {
    const good = runs.filter((run) => run.ok && run.bytes > 0);
    const time = good.reduce((sum, run) => sum + seconds(run.startedAt, run.endedAt!), 0);
    const bytes = good.reduce((sum, run) => sum + run.bytes, 0);
    return time >= 1 && bytes > 0 ? bytes / time : null;
  };
  const speeds = Object.fromEntries(
    STEP_KINDS.map((kind) => [kind, speedOf(finished.filter((run) => run.kind === kind))]),
  ) as Record<StepKind, number | null>;
  const downloadSpeedBySource = new Map<string, number | null>();
  const downloadBySource: SourceSpeed[] = [];
  for (const source of new Set(
    finished.filter((run) => run.kind === 'download').map((run) => run.source ?? '—'),
  )) {
    const runs = finished.filter(
      (run) => run.kind === 'download' && (run.source ?? '—') === source,
    );
    downloadSpeedBySource.set(source, speedOf(runs));
    downloadBySource.push({
      source,
      steps: runs.length,
      seconds: runs.reduce((sum, run) => sum + seconds(run.startedAt, run.endedAt!), 0),
      bytes: runs.filter((run) => run.ok).reduce((sum, run) => sum + run.bytes, 0),
    });
  }

  // Очередь — релизы из свежих планов и все, по которым шли шаги.
  const planFrom = new Date(Date.parse(now) - PLAN_DAYS * 86400_000).toISOString();
  const planned = new Map<
    string,
    {
      period: string;
      studio: string;
      source: string | null;
      bytes: number;
      built: boolean;
      at: string;
    }
  >();
  const latestPlan = new Map<string, AgentEvent>();
  for (const event of events) {
    if (event.type === 'plan' && event.period && event.at >= planFrom)
      latestPlan.set(event.period, event);
  }
  for (const plan of latestPlan.values()) {
    for (const item of plan.items ?? []) {
      planned.set(`${plan.period}|${item.studio}`, {
        period: plan.period!,
        studio: item.studio,
        source: item.source,
        bytes: item.bytes,
        built: item.built,
        at: plan.at,
      });
    }
  }
  const waits = new Map<string, AgentEvent>();
  for (const event of events) {
    if (event.type === 'wait' && event.period && event.studio)
      waits.set(`${event.period}|${event.studio}`, event);
  }

  /**
   * Сколько осталось до готового бандла: скачать, распаковать, собрать. Заливку не считаем:
   * перед ней релиз ждёт решения в чате превью, а это время людей, а не агента.
   */
  const estimate = (input: {
    stage: Stage;
    bytes: number;
    source: string | null;
    done: number | null;
  }): number | null => {
    const order: StepKind[] = ['download', 'unpack', 'assemble'];
    const from = input.stage === 'queued' ? 0 : order.indexOf(input.stage as StepKind);
    if (from < 0) return null;
    let total = 0;
    for (const kind of order.slice(from)) {
      const speed =
        kind === 'download'
          ? (downloadSpeedBySource.get(input.source ?? '—') ?? speeds.download)
          : speeds[kind];
      if (!speed) return null;
      const left =
        kind === 'download' && input.stage === 'download'
          ? Math.max(0, input.bytes - (input.done ?? 0))
          : input.bytes;
      total += left / speed;
    }
    return Math.round(total);
  };

  const keys = new Set([
    ...planned.keys(),
    ...[...stepsByItem.keys()].filter((key) =>
      (stepsByItem.get(key) ?? []).some((run) => run.startedAt >= planFrom),
    ),
  ]);
  const items: QueueItem[] = [];
  for (const key of keys) {
    const [period, studio] = key.split('|') as [string, string];
    const runs = stepsByItem.get(key) ?? [];
    const plan = planned.get(key);
    const last = runs.at(-1);
    const bytes =
      plan?.bytes ?? runs.find((run) => run.kind === 'download')?.bytes ?? last?.bytes ?? 0;
    const source = plan?.source ?? runs.find((run) => run.kind === 'download')?.source ?? null;
    let stage: Stage = plan?.built ? 'built' : 'queued';
    let note: string | null = null;
    let step: StepKind | null = last && !last.ok ? last.kind : null;
    if (last) {
      if (last.endedAt === null) stage = last.kind;
      else if (last.interrupted) {
        stage = 'interrupted';
        note = last.note;
      } else if (last.ok === false) {
        stage = 'failed';
        note = last.note;
      } else
        stage =
          last.kind === 'upload' ? 'uploaded' : last.kind === 'assemble' ? 'built' : last.kind;
      // Скачанный релиз ждёт, пока соберут предыдущий. Но если агент не работает, прогон
      // оборвался ровно на стыке.
      const between = last.endedAt && last.ok && ['download', 'unpack'].includes(last.kind);
      if (between && snapshot?.agent.alive) {
        stage = 'queued';
        step = last.kind === 'download' ? 'unpack' : 'assemble';
        note = last.kind === 'download' ? 'скачан, ждёт сборки' : 'распакован, ждёт сборки';
      } else if (between) {
        stage = 'interrupted';
        step = last.kind === 'download' ? 'unpack' : 'assemble';
        note = `после шага «${last.kind === 'download' ? 'скачивание' : 'распаковка'}» прогон оборвался`;
      }
      // Релиз снова в плане после неудачи: его возьмут ещё раз, это уже не ошибка.
      if (plan && !plan.built && last.endedAt && !last.ok && plan.at > last.endedAt) {
        stage = 'queued';
        note = note ? `прошлая попытка: ${note}` : null;
      }
    }
    const wait = waits.get(key);
    if (stage === 'built' && wait && (!last?.endedAt || wait.at >= last.endedAt)) {
      stage = 'waiting';
      note = wait.note;
    }
    const open = last && last.endedAt === null ? last : null;
    items.push({
      period,
      studio,
      source,
      // Заливается бандл, а не исходник: процент считаем от его размера.
      bytes: open?.kind === 'upload' && open.bytes > 0 ? open.bytes : bytes,
      stage,
      step,
      note,
      since: open?.startedAt ?? last?.endedAt ?? null,
      done: open?.done ?? null,
      etaSeconds: ['uploaded', 'failed', 'interrupted', 'upload'].includes(stage)
        ? null
        : estimate({ stage, bytes, source, done: open?.done ?? null }),
    });
  }

  // Пометку из шеринга видно в очереди сразу, а не после того, как агент составит план.
  for (const mark of input.marks ?? []) {
    if (keys.has(`${mark.period}|${mark.studio}`)) continue;
    items.push({
      period: mark.period,
      studio: mark.studio,
      source: mark.source,
      bytes: 0,
      stage: 'queued',
      step: null,
      note: 'помечен в шеринге, агент возьмёт в ближайший прогон',
      since: null,
      done: null,
      etaSeconds: null,
    });
  }

  const lastSeen = events.at(-1)?.at ?? null;
  const streams = items
    .filter((item) => STEP_KINDS.some((kind) => kind === item.stage))
    .map((item) => {
      const runs = stepsByItem.get(`${item.period}|${item.studio}`) ?? [];
      const open = runs.at(-1);
      const heardAt = open?.progressAt ?? open?.startedAt ?? now;
      const stale = item.stage === 'download' && Date.parse(now) - Date.parse(heardAt) > STALE_MS;
      return { item, runs, stale };
    })
    .sort((left, right) => (right.item.since ?? '').localeCompare(left.item.since ?? ''));

  const STAGE_ORDER: Stage[] = [
    'upload',
    'download',
    'unpack',
    'assemble',
    'failed',
    'interrupted',
    'waiting',
    'built',
    'queued',
    'uploaded',
  ];
  items.sort(
    (left, right) =>
      STAGE_ORDER.indexOf(left.stage) - STAGE_ORDER.indexOf(right.stage) ||
      left.period.localeCompare(right.period) ||
      left.studio.localeCompare(right.studio),
  );
  const pending = items.filter((item) =>
    ['queued', 'download', 'unpack', 'assemble'].includes(item.stage),
  );
  // Скачивание и сборка идут рядом: время задаёт тот поток, которому дольше.
  const left = (kinds: StepKind[]): number | null => {
    let total = 0;
    for (const item of pending) {
      const speed = (kind: StepKind): number | null =>
        kind === 'download'
          ? (downloadSpeedBySource.get(item.source ?? '—') ?? speeds.download)
          : speeds[kind];
      const next = STEP_KINDS.indexOf(
        item.stage === 'queued' ? (item.step ?? 'download') : (item.stage as StepKind),
      );
      for (const kind of kinds.filter((entry) => STEP_KINDS.indexOf(entry) >= next)) {
        const rate = speed(kind);
        if (!rate) return null;
        total += Math.max(0, item.bytes - (kind === item.stage ? (item.done ?? 0) : 0)) / rate;
      }
    }
    return total;
  };
  const fetching = left(['download']);
  const building = left(['unpack', 'assemble']);
  const totalEtaSeconds =
    fetching === null || building === null
      ? null
      : Math.round(Math.max(fetching / DOWNLOAD_STREAMS, building));

  const tasks: AgentQueue['tasks'] = {};
  let activity: AgentQueue['activity'] = null;
  for (const event of events) {
    if (event.type === 'run') activity = null;
    if (event.type !== 'task' || !event.label) continue;
    if (event.ok === null) activity = { label: event.label, since: event.at };
    else {
      activity = null;
      if (event.source) tasks[event.source] = { at: event.at, ok: event.ok, note: event.note };
    }
  }

  return {
    status: buildStatus({ snapshot, now }),
    streams,
    threads: buildThreads(streams),
    sessions: buildSessions(events),
    activity: snapshot?.agent.alive ? activity : null,
    tasks,
    current: streams[0]?.item ?? null,
    lastSeen,
    items,
    totalEtaSeconds,
    stats: {
      days: STATS_DAYS,
      kinds,
      downloadBySource: downloadBySource.sort((left, right) => right.seconds - left.seconds),
    },
    speeds,
  };
}

interface EventRow {
  at: Date;
  type: AgentEvent['type'];
  period: string | null;
  studio: string | null;
  kind: StepKind | null;
  source: string | null;
  bytes: string | number | null;
  done: string | number | null;
  ok: boolean | null;
  note: string | null;
  label: string | null;
  detail: string | null;
  items: AgentEvent['items'];
}

const toEvent = (row: EventRow): AgentEvent => ({
  ...row,
  at: new Date(row.at).toISOString(),
  bytes: row.bytes === null ? null : Number(row.bytes),
  done: row.done === null ? null : Number(row.done),
});

export async function readSnapshot(): Promise<AgentSnapshot | null> {
  const row: { state: unknown } | undefined = await db('agent_state').orderBy('at', 'desc').first();
  const parsed = AgentSnapshot.safeParse(row?.state);
  return parsed.success ? parsed.data : null;
}

/** События, из которых складывается очередь: технический лог сюда не нужен, его много. */
async function queueEvents(): Promise<AgentEvent[]> {
  const from = new Date(Date.now() - STATS_DAYS * 86400_000);
  const rows: EventRow[] = await db('agent_events')
    .where('at', '>=', from)
    .whereNot('type', 'log')
    .orderBy('at');
  return rows.map(toEvent);
}

export async function readAgentQueue(): Promise<AgentQueue> {
  const [events, marks, snapshot]: [AgentEvent[], WaitingMark[], AgentSnapshot | null] =
    await Promise.all([
      queueEvents(),
      db('sharing_marks').where('status', 'queued').select('period', 'studio', 'source'),
      readSnapshot(),
    ]);
  return buildQueue({ now: new Date().toISOString(), marks, snapshot, events });
}

// --- история одного релиза ----------------------------------------------------

export interface ReleaseHistory {
  item: QueueItem | null;
  runs: StepRun[];
  reviews: Array<{ at: string; note: string | null }>;
  log: Array<{ at: string; note: string }>;
}

export function buildHistory(input: {
  events: readonly AgentEvent[];
  now: string;
  snapshot?: AgentSnapshot | null;
  period: string;
  studio: string;
}): ReleaseHistory {
  const queue = buildQueue(input);
  const events = [...input.events].sort((left, right) => left.at.localeCompare(right.at));
  const runs = stepsOf(events);
  closeDead({ runs, snapshot: input.snapshot ?? null, now: input.now });
  const own = events.filter(
    (event) => event.period === input.period && event.studio === input.studio,
  );
  return {
    item:
      queue.items.find((item) => item.period === input.period && item.studio === input.studio) ??
      null,
    runs: runs.get(`${input.period}|${input.studio}`) ?? [],
    reviews: own
      .filter((event) => event.type === 'review' || event.type === 'wait')
      // Пока релиз ждёт, агент повторяет одно и то же каждый час: оставляем только перемены.
      .filter((event, index, list) => event.note !== list[index - 1]?.note)
      .map((event) => ({ at: event.at, note: event.note })),
    log: own
      .filter((event) => event.type === 'log' && event.note)
      .map((event) => ({ at: event.at, note: event.detail ?? event.note! })),
  };
}

export async function readHistory(input: {
  period: string;
  studio: string;
}): Promise<ReleaseHistory> {
  const [events, snapshot, logs]: [AgentEvent[], AgentSnapshot | null, EventRow[]] =
    await Promise.all([
      queueEvents(),
      readSnapshot(),
      db('agent_events')
        .where({ ...input, type: 'log' })
        .orderBy('at', 'desc')
        .limit(400),
    ]);
  return buildHistory({
    ...input,
    now: new Date().toISOString(),
    snapshot,
    events: [...events, ...logs.map(toEvent)],
  });
}

// --- лента --------------------------------------------------------------------

export const FEED_FILTERS = ['main', 'problems', 'all'] as const;
export type FeedFilter = (typeof FEED_FILTERS)[number];
const FEED_LIMIT = 200;
/** Главное — это итоги: начало шага видно на самом релизе. */
const HIDDEN: Record<FeedFilter, EventType[]> = {
  main: ['session', 'progress', 'log', 'wait', 'plan', 'start', 'file'],
  problems: ['session', 'progress', 'log', 'wait'],
  all: ['session', 'progress'],
};

/** Лента с конца. Прогресс раз в минуту в неё не идёт: он виден на самом шаге. */
export async function readFeed(input: {
  filter: FeedFilter;
  before?: string;
}): Promise<{ items: AgentEvent[]; more: boolean }> {
  const rows: EventRow[] = await db('agent_events')
    .whereNotIn('type', HIDDEN[input.filter])
    .modify((query) => {
      if (input.before) void query.where('at', '<', new Date(input.before));
      if (input.filter === 'problems')
        void query.where((problem) =>
          problem.where('ok', false).orWhereIn('type', ['retry', 'boot']),
        );
    })
    .orderBy('at', 'desc')
    .limit(FEED_LIMIT + 1);
  const items = rows
    .slice(0, FEED_LIMIT)
    .map(toEvent)
    .map((event) => ({ ...event, note: readable(event.note) }));
  return { items, more: rows.length > FEED_LIMIT };
}
