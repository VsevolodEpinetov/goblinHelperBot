import { describe, expect, it } from 'vitest';

import { buildQueue, type AgentEvent } from './agent-queue';

const at = (minute: number): string => new Date(Date.UTC(2026, 11, 23, 10, minute)).toISOString();
const event = (fields: Partial<AgentEvent> & Pick<AgentEvent, 'type' | 'at'>): AgentEvent => ({
  period: '2026_06',
  studio: null,
  kind: null,
  source: null,
  bytes: 100,
  done: null,
  ok: null,
  note: null,
  label: null,
  detail: null,
  items: null,
  ...fields,
});
const threads = (events: AgentEvent[]): Array<string | null> =>
  buildQueue({ events, now: at(6) }).threads.map((thread) => thread.stream?.item.studio ?? null);

describe('потоки агента', () => {
  it('всегда четыре места, свободные тоже видны', () => {
    expect(threads([])).toEqual([null, null, null, null]);
  });

  it('релиз остаётся в своём потоке, когда соседний освободился', () => {
    const first = event({
      type: 'start',
      at: at(1),
      studio: 'A',
      kind: 'download',
      label: 'поток 1',
    });
    const second = event({
      type: 'start',
      at: at(2),
      studio: 'B',
      kind: 'download',
      label: 'поток 2',
    });
    expect(threads([first, second])).toEqual(['A', 'B', null, null]);
    expect(threads([first, second, { ...first, type: 'end', at: at(3), ok: true }])).toEqual([
      null,
      'B',
      null,
      null,
    ]);
  });

  it('сборка и заливка стоят на своих местах, релиз без номера занимает свободное', () => {
    expect(
      threads([
        event({ type: 'start', at: at(1), studio: 'A', kind: 'download' }),
        event({ type: 'start', at: at(2), studio: 'B', kind: 'unpack' }),
        event({ type: 'start', at: at(3), studio: 'C', kind: 'upload' }),
      ]),
    ).toEqual(['A', null, 'B', 'C']);
  });
});

it('процент заливки считается от бандла, а не от исходника', () => {
  const queue = buildQueue({
    events: [
      event({ type: 'start', at: at(1), studio: 'A', kind: 'download', bytes: 500 }),
      event({ type: 'end', at: at(2), studio: 'A', kind: 'download', bytes: 500, ok: true }),
      event({ type: 'start', at: at(3), studio: 'A', kind: 'upload', bytes: 400 }),
      event({ type: 'progress', at: at(4), studio: 'A', kind: 'upload', bytes: 400, done: 100 }),
    ],
    now: at(5),
  });
  expect(queue.threads[3]?.stream?.item).toMatchObject({ bytes: 400, done: 100 });
});

describe('сессии Telegram', () => {
  const session = (label: string, source: string, minute: number, ok: boolean | null = null) =>
    event({ type: 'session', at: at(minute), label, source, ok, period: null });
  const busy = (events: AgentEvent[]): string[] =>
    buildQueue({ events, now: at(9) })
      .sessions.filter((entry) => entry.script)
      .map((entry) => `${entry.name}:${entry.script}`);

  it('занята, пока скрипт не закончил', () => {
    expect(busy([session('goblin-up-1', 'archive-posts', 1)])).toEqual([
      'goblin-up-1:archive-posts',
    ]);
    expect(
      busy([
        session('goblin-up-1', 'archive-posts', 1),
        session('goblin-up-1', 'archive-posts', 2, true),
      ]),
    ).toEqual([]);
  });

  it('чужая сессия видна, только пока занята', () => {
    const names = (events: AgentEvent[]) =>
      buildQueue({ events, now: at(9) }).sessions.map((entry) => entry.name);
    expect(names([])).not.toContain('veli');
    expect(names([session('veli', 'transfer', 1)])).toContain('veli');
  });
});
