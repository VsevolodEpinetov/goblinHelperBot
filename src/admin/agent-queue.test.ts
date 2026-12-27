import { describe, expect, it } from 'vitest';

import { buildQueue, type AgentEvent } from './agent-queue';

const MB = 1024 * 1024;
const at = (minute: number): string => new Date(Date.UTC(2026, 11, 15, 10, minute)).toISOString();

const event = (fields: Partial<AgentEvent> & Pick<AgentEvent, 'type' | 'at'>): AgentEvent => ({
  period: '2026_12',
  studio: null,
  kind: null,
  source: null,
  bytes: null,
  done: null,
  ok: null,
  note: null,
  label: null,
  detail: null,
  items: null,
  ...fields,
});

const plan = event({
  type: 'plan',
  at: at(0),
  items: [
    { studio: 'Alpha', source: 'k2m', bytes: 600 * MB, files: 2, built: false },
    { studio: 'Beta', source: 'k2m', bytes: 1200 * MB, files: 4, built: false },
    { studio: 'Gamma', source: 'k2m', bytes: 300 * MB, files: 1, built: true },
  ],
});

/** Alpha прошла целиком: 600 МБ качались 10 минут (1 МБ/с), распаковка и сборка по минуте. */
const alphaDone: AgentEvent[] = [
  event({
    type: 'start',
    at: at(1),
    studio: 'Alpha',
    kind: 'download',
    source: 'k2m',
    bytes: 600 * MB,
  }),
  event({
    type: 'end',
    at: at(11),
    studio: 'Alpha',
    kind: 'download',
    source: 'k2m',
    bytes: 600 * MB,
    ok: true,
  }),
  event({ type: 'start', at: at(11), studio: 'Alpha', kind: 'unpack', bytes: 600 * MB }),
  event({ type: 'end', at: at(12), studio: 'Alpha', kind: 'unpack', bytes: 600 * MB, ok: true }),
  event({ type: 'start', at: at(12), studio: 'Alpha', kind: 'assemble', bytes: 600 * MB }),
  event({ type: 'end', at: at(13), studio: 'Alpha', kind: 'assemble', bytes: 600 * MB, ok: true }),
];

describe('очередь агента', () => {
  it('план без шагов — всё в очереди, собранное заранее — собрано', () => {
    const queue = buildQueue({ events: [plan], now: at(1) });
    const stages = Object.fromEntries(queue.items.map((item) => [item.studio, item.stage]));
    expect(stages).toEqual({ Alpha: 'queued', Beta: 'queued', Gamma: 'built' });
    expect(queue.current).toBeNull();
  });

  it('идущее скачивание — текущий шаг с прогрессом и оценкой по прошлой скорости', () => {
    const events = [
      plan,
      ...alphaDone,
      event({
        type: 'start',
        at: at(14),
        studio: 'Beta',
        kind: 'download',
        source: 'k2m',
        bytes: 1200 * MB,
      }),
      event({
        type: 'progress',
        at: at(20),
        studio: 'Beta',
        kind: 'download',
        source: 'k2m',
        bytes: 1200 * MB,
        done: 360 * MB,
      }),
    ];
    const queue = buildQueue({ events, now: at(21) });
    expect(queue.current).toMatchObject({ studio: 'Beta', stage: 'download', done: 360 * MB });
    expect(queue.speeds.download).toBeCloseTo(MB, -3);
    // Осталось скачать 840 МБ по 1 МБ/с, распаковать и собрать по 1200 МБ по 10 МБ/с.
    expect(queue.current?.etaSeconds).toBeGreaterThan(840);
    expect(queue.streams[0]?.stale).toBe(false);
  });

  it('собранный релиз ждёт решения в чате превью', () => {
    const events = [
      plan,
      ...alphaDone,
      event({ type: 'wait', at: at(20), studio: 'Alpha', note: 'ждёт чата' }),
    ];
    const alpha = buildQueue({ events, now: at(21) }).items.find((item) => item.studio === 'Alpha');
    expect(alpha).toMatchObject({ stage: 'waiting', note: 'ждёт чата' });
  });

  it('залитый релиз уходит в конец, ошибка показывает причину', () => {
    const events = [
      plan,
      ...alphaDone,
      event({
        type: 'start',
        at: at(14),
        studio: 'Alpha',
        kind: 'upload',
        source: 'regular',
        bytes: 600 * MB,
      }),
      event({
        type: 'end',
        at: at(19),
        studio: 'Alpha',
        kind: 'upload',
        source: 'regular',
        bytes: 600 * MB,
        ok: true,
      }),
      event({
        type: 'start',
        at: at(20),
        studio: 'Beta',
        kind: 'download',
        source: 'k2m',
        bytes: 1200 * MB,
      }),
      event({
        type: 'end',
        at: at(21),
        studio: 'Beta',
        kind: 'download',
        source: 'k2m',
        ok: false,
        note: 'FLOOD_WAIT',
      }),
    ];
    const queue = buildQueue({ events, now: at(22) });
    expect(queue.items.at(-1)).toMatchObject({ studio: 'Alpha', stage: 'uploaded' });
    expect(queue.items.find((item) => item.studio === 'Beta')).toMatchObject({
      stage: 'failed',
      note: 'FLOOD_WAIT',
    });
  });

  it('скачивание без вестей дольше двадцати минут — прервано, а не «идёт»', () => {
    const events = [
      plan,
      event({
        type: 'start',
        at: at(1),
        studio: 'Beta',
        kind: 'download',
        source: 'k2m',
        bytes: 1200 * MB,
      }),
    ];
    const queue = buildQueue({ events, now: at(40) });
    expect(queue.current).toBeNull();
    expect(queue.items.find((item) => item.stage === 'interrupted')?.step).toBe('download');
    // Прогресс молчит, но процесс ещё может жить: это «встало», а не «оборвалось».
    expect(buildQueue({ events, now: at(15) }).streams[0]?.stale).toBe(true);
  });

  it('статистика показывает, на какой шаг ушло больше времени', () => {
    const queue = buildQueue({ events: [plan, ...alphaDone], now: at(30) });
    const byKind = Object.fromEntries(queue.stats.kinds.map((kind) => [kind.kind, kind.seconds]));
    expect(byKind).toMatchObject({ download: 600, unpack: 60, assemble: 60, upload: 0 });
    expect(queue.stats.downloadBySource).toEqual([
      { source: 'k2m', steps: 1, seconds: 600, bytes: 600 * MB },
    ]);
  });

  it('без истории оценки нет, а не ноль', () => {
    const queue = buildQueue({ events: [plan], now: at(1) });
    expect(queue.items.find((item) => item.studio === 'Alpha')?.etaSeconds).toBeNull();
    expect(queue.totalEtaSeconds).toBeNull();
  });

  it('shows a fresh sharing mark before the agent plans it, without duplicating planned ones', () => {
    const queue = buildQueue({
      events: [plan],
      now: at(1),
      marks: [
        { period: '2026_12', studio: 'Delta', source: 'mpe' },
        { period: '2026_12', studio: 'Alpha', source: null },
      ],
    });
    const delta = queue.items.filter((item) => item.studio === 'Delta');
    expect(delta).toHaveLength(1);
    expect(delta[0]).toMatchObject({ stage: 'queued', source: 'mpe', etaSeconds: null });
    expect(queue.items.filter((item) => item.studio === 'Alpha')).toHaveLength(1);
  });
});
