import { db } from '../db/client';

/**
 * Очередь агента: что он собирается собрать, что делает сейчас, сколько это займёт и на что
 * уходит время. Всё считается из журнала событий, который присылает сам агент.
 */

export type StepKind = 'download' | 'unpack' | 'assemble' | 'upload';
export const STEP_KINDS: readonly StepKind[] = ['download', 'unpack', 'assemble', 'upload'];

export interface AgentEvent {
  at: string;
  type: 'plan' | 'start' | 'end' | 'progress' | 'wait';
  period: string | null;
  studio: string | null;
  kind: StepKind | null;
  source: string | null;
  bytes: number | null;
  done: number | null;
  ok: boolean | null;
  note: string | null;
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
  | 'failed';

export interface QueueItem {
  period: string;
  studio: string;
  source: string | null;
  bytes: number;
  stage: Stage;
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
  current: QueueItem | null;
  /** Последнее событие от агента: по нему видно, жив ли он. */
  lastSeen: string | null;
  /** Шаг без конца и без вестей дольше этого считаем оборванным. */
  stale: boolean;
  items: QueueItem[];
  totalEtaSeconds: number | null;
  stats: { days: number; kinds: KindStats[]; downloadBySource: SourceSpeed[] };
  /** Скорость шагов, по которой считается оценка, байт в секунду. */
  speeds: Record<StepKind, number | null>;
}

const STATS_DAYS = 30;
const PLAN_DAYS = 14;
/** Прогресс скачивания приходит раз в минуту; тишина дольше значит, что процесс умер. */
const STALE_MS = 20 * 60 * 1000;

const seconds = (from: string, to: string): number =>
  Math.max(0, (Date.parse(to) - Date.parse(from)) / 1000);

interface StepRun {
  kind: StepKind;
  source: string | null;
  bytes: number;
  startedAt: string;
  endedAt: string | null;
  ok: boolean | null;
  note: string | null;
  done: number | null;
  progressAt: string | null;
}

/** Сводит поток событий в шаги: начало, прогресс и конец одного шага одного релиза. */
function stepsOf(events: readonly AgentEvent[]): Map<string, StepRun[]> {
  const byItem = new Map<string, StepRun[]>();
  for (const event of events) {
    if (!event.period || !event.studio || !event.kind) continue;
    const key = `${event.period}|${event.studio}`;
    const runs = byItem.get(key) ?? [];
    byItem.set(key, runs);
    const open = [...runs].reverse().find((run) => run.kind === event.kind && run.endedAt === null);
    if (event.type === 'start') {
      runs.push({
        kind: event.kind,
        source: event.source,
        bytes: Number(event.bytes ?? 0),
        startedAt: event.at,
        endedAt: null,
        ok: null,
        note: null,
        done: null,
        progressAt: null,
      });
    } else if (event.type === 'progress' && open) {
      open.done = Number(event.done ?? 0);
      open.progressAt = event.at;
    } else if (event.type === 'end' && open) {
      open.endedAt = event.at;
      open.ok = event.ok;
      open.note = event.note;
    }
  }
  return byItem;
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
}): AgentQueue {
  const events = [...input.events].sort((left, right) => left.at.localeCompare(right.at));
  const now = input.now;
  const stepsByItem = stepsOf(events);
  const allRuns = [...stepsByItem.values()].flat();
  const statsFrom = new Date(Date.parse(now) - STATS_DAYS * 86400_000).toISOString();
  const finished = allRuns.filter((run) => run.endedAt && run.startedAt >= statsFrom);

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
    { period: string; studio: string; source: string | null; bytes: number; built: boolean }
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
    if (last) {
      if (last.endedAt === null) stage = last.kind;
      else if (last.ok === false) {
        stage = 'failed';
        note = last.note;
      } else
        stage =
          last.kind === 'upload' ? 'uploaded' : last.kind === 'assemble' ? 'built' : last.kind;
      // Скачивание и распаковка сразу переходят в следующий шаг: между ними агент не ждёт.
      if (last.endedAt && last.ok && last.kind === 'download') stage = 'unpack';
      if (last.endedAt && last.ok && last.kind === 'unpack') stage = 'assemble';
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
      bytes,
      stage,
      note,
      since: open?.startedAt ?? last?.endedAt ?? null,
      done: open?.kind === 'download' ? open.done : null,
      etaSeconds:
        stage === 'uploaded' || stage === 'failed' || stage === 'upload'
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
      note: 'помечен в шеринге, агент возьмёт в ближайший прогон',
      since: null,
      done: null,
      etaSeconds: null,
    });
  }

  const lastSeen = events.at(-1)?.at ?? null;
  const active = items.filter((item) =>
    ['download', 'unpack', 'assemble', 'upload'].includes(item.stage),
  );
  const current =
    active.sort((left, right) => (right.since ?? '').localeCompare(left.since ?? ''))[0] ?? null;
  const currentRun = current
    ? (stepsByItem.get(`${current.period}|${current.studio}`) ?? []).at(-1)
    : null;
  const heardAt = currentRun?.progressAt ?? currentRun?.startedAt ?? null;
  const stale = Boolean(
    heardAt && Date.parse(now) - Date.parse(heardAt) > STALE_MS && currentRun?.kind === 'download',
  );

  const STAGE_ORDER: Stage[] = [
    'upload',
    'download',
    'unpack',
    'assemble',
    'waiting',
    'built',
    'queued',
    'failed',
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
  const totalEtaSeconds = pending.every((item) => item.etaSeconds !== null)
    ? pending.reduce((sum, item) => sum + (item.etaSeconds ?? 0), 0)
    : null;

  return {
    current,
    lastSeen,
    stale,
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
  items: AgentEvent['items'];
}

export async function readAgentQueue(): Promise<AgentQueue> {
  const from = new Date(Date.now() - STATS_DAYS * 86400_000);
  const [rows, marks]: [EventRow[], WaitingMark[]] = await Promise.all([
    db('agent_events').where('at', '>=', from).orderBy('at'),
    db('sharing_marks').where('status', 'queued').select('period', 'studio', 'source'),
  ]);
  return buildQueue({
    now: new Date().toISOString(),
    marks,
    events: rows.map((row) => ({
      ...row,
      at: new Date(row.at).toISOString(),
      bytes: row.bytes === null ? null : Number(row.bytes),
      done: row.done === null ? null : Number(row.done),
    })),
  });
}
