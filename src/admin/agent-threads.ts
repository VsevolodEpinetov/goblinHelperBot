import type { AgentEvent, QueueItem, StepKind, StepRun } from './agent-queue';

/**
 * Рабочие места агента. Список постоянный: простаивающий поток тоже виден, иначе по экрану
 * не понять, работает агент в полную силу или вполовину.
 */
export type ThreadWork = 'download' | 'build' | 'upload';
const THREADS: ReadonlyArray<{ number: number; work: ThreadWork }> = [
  { number: 1, work: 'download' },
  { number: 2, work: 'download' },
  { number: 3, work: 'build' },
  { number: 4, work: 'upload' },
];
const workOf = (kind: StepKind): ThreadWork =>
  kind === 'download' || kind === 'upload' ? kind : 'build';

export interface Stream {
  item: QueueItem;
  runs: StepRun[];
  stale: boolean;
}

export interface Thread {
  number: number;
  work: ThreadWork;
  stream: Stream | null;
}

/** «поток 2» в метке начатого шага: номер ставит агент, чтобы релизы не прыгали между строками. */
export const threadNumber = (label: string | null): number | null => {
  const found = /^поток (\d)$/.exec(label ?? '');
  return found ? Number(found[1]) : null;
};

export function buildThreads(streams: readonly Stream[]): Thread[] {
  const left = [...streams];
  const take = (fits: (stream: Stream) => boolean): Stream | null => {
    const index = left.findIndex(fits);
    return index < 0 ? null : (left.splice(index, 1)[0] ?? null);
  };
  const threads: Thread[] = THREADS.map((thread) => ({
    ...thread,
    stream: take(
      ({ item, runs }) =>
        workOf(item.stage as StepKind) === thread.work && runs.at(-1)?.thread === thread.number,
    ),
  }));
  // Без номера шлёт события прежняя версия агента: такие релизы занимают свободные места.
  for (const thread of threads)
    thread.stream ??= take(({ item }) => workOf(item.stage as StepKind) === thread.work);
  return threads;
}

export interface SessionState {
  name: string;
  /** Скрипт, который держит сессию; null — свободна. */
  script: string | null;
  since: string | null;
}

/** Сессии агента видны всегда, остальные только пока заняты. */
const SESSIONS = [
  'frank-dl-1',
  'frank-dl-2',
  'goblin-up-1',
  'goblin-up-2',
  'frank',
  'goblin',
  'goblin-read',
];

export function buildSessions(events: readonly AgentEvent[]): SessionState[] {
  const busy = new Map<string, SessionState>();
  for (const event of events) {
    if (event.type !== 'session' || !event.label) continue;
    if (event.ok === null)
      busy.set(event.label, { name: event.label, script: event.source, since: event.at });
    // Сессию мог уже взять другой скрипт: конец прежнего её не освобождает.
    else if (busy.get(event.label)?.script === event.source) busy.delete(event.label);
  }
  const names = [...SESSIONS, ...[...busy.keys()].filter((name) => !SESSIONS.includes(name))];
  return names.map((name) => busy.get(name) ?? { name, script: null, since: null });
}
