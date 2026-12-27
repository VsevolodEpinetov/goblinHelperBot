import { describe, expect, it, vi } from 'vitest';

vi.mock('../features/audit', () => ({ recordAudit: vi.fn() }));

import { normalizeLanes } from './agent-control';
import { buildHistory, buildQueue, type AgentEvent } from './agent-queue';
import { buildStatus, type AgentSnapshot } from './agent-status';

const at = (minute: number): string => new Date(Date.UTC(2026, 11, 22, 19, minute)).toISOString();
const event = (fields: Partial<AgentEvent> & Pick<AgentEvent, 'type' | 'at'>): AgentEvent => ({
  period: '2026_04',
  studio: 'Avatars Of War',
  kind: null,
  source: 'k2m',
  bytes: 2_000_000_000,
  done: null,
  ok: null,
  note: null,
  label: null,
  detail: null,
  items: null,
  ...fields,
});
const task = { enabled: true, running: false, lastAt: at(0), lastResult: 0 };
const snapshot = (fields: Partial<AgentSnapshot> = {}): AgentSnapshot => ({
  at: at(40),
  host: 'pc',
  bootAt: at(30),
  bootReason: 'обновление Windows',
  firstSeenAt: at(35),
  agent: { alive: false, startedAt: null, mode: null },
  listener: { alive: true, startedAt: at(35) },
  tasks: [
    { ...task, key: 'hourly', nextAt: at(59) },
    { ...task, key: 'weekly', nextAt: '2026-12-28T01:00:00.000Z' },
  ],
  others: [],
  freeBytes: 1e12,
  ...fields,
});
const part = (status: ReturnType<typeof buildStatus>, key: string) =>
  status.parts.find((entry) => entry.key === key)!;

describe('состояние машины агента', () => {
  it('снимка не было — неизвестно, а не «всё хорошо»', () => {
    expect(buildStatus({ snapshot: null, now: at(0) }).mode).toBe('unknown');
  });

  it('снимки перестали приходить — ПК молчит, и про процессы ничего не утверждаем', () => {
    const working = snapshot({ agent: { alive: true, startedAt: at(36), mode: 'hourly' } });
    expect(buildStatus({ snapshot: working, now: at(42) }).mode).toBe('working');
    const status = buildStatus({ snapshot: working, now: at(55) });
    expect(status).toMatchObject({ mode: 'offline', since: at(40), nextRunAt: null });
    expect(part(status, 'agent').health).toBe('unknown');
    expect(part(status, 'machine').health).toBe('bad');
  });

  it('часовая задача отключена — агент остановлен, слушатель молчит по той же причине', () => {
    const status = buildStatus({
      snapshot: snapshot({
        listener: { alive: false, startedAt: null },
        tasks: [
          { ...task, key: 'hourly', enabled: false, nextAt: at(59) },
          { ...task, key: 'weekly', nextAt: '2026-12-28T01:00:00.000Z' },
        ],
      }),
      now: at(41),
    });
    expect(status.mode).toBe('stopped');
    expect(status.nextRunAt).toBe('2026-12-28T01:00:00.000Z');
    expect(part(status, 'listener').health).toBe('off');
  });

  it('слушатель упал сам — это поломка', () => {
    const status = buildStatus({
      snapshot: snapshot({ listener: { alive: false, startedAt: null } }),
      now: at(41),
    });
    expect(part(status, 'listener').health).toBe('bad');
  });

  it('разовый скрипт, который идёт трое суток, назван зависшим', () => {
    const status = buildStatus({
      snapshot: snapshot({
        others: [{ name: 'импорт Kickstarter', startedAt: '2026-12-19T19:10:00.000Z' }],
      }),
      now: at(41),
    });
    expect(part(status, 'script').health).toBe('bad');
  });
});

describe('прерванные шаги', () => {
  const unpacking = [
    event({ type: 'start', kind: 'download', at: at(1) }),
    event({ type: 'retry', kind: 'download', at: at(5), note: 'TIMEOUT' }),
    event({ type: 'file', kind: 'download', at: at(9), label: 'a.part1.rar', bytes: 10 }),
    event({ type: 'end', kind: 'download', at: at(10), ok: true }),
    event({ type: 'start', kind: 'unpack', at: at(10) }),
  ];

  it('распаковка без процесса — прервана, а при живом агенте идёт', () => {
    const dead = buildQueue({ events: unpacking, snapshot: snapshot(), now: at(41) });
    expect(dead.current).toBeNull();
    expect(dead.items[0]).toMatchObject({ stage: 'interrupted', step: 'unpack' });
    const alive = snapshot({ agent: { alive: true, startedAt: at(0), mode: 'hourly' } });
    const live = buildQueue({ events: unpacking, snapshot: alive, now: at(41) });
    expect(live.current).toMatchObject({ stage: 'unpack' });
  });

  it('новый прогон закрывает брошенный шаг', () => {
    const queue = buildQueue({
      events: [
        ...unpacking,
        event({ type: 'run', label: 'start', at: at(20), period: null, studio: null }),
        event({ type: 'start', kind: 'download', at: at(20), studio: 'MiniatureLand' }),
      ],
      now: at(21),
    });
    expect(queue.current?.studio).toBe('MiniatureLand');
    expect(queue.items.find((item) => item.studio === 'Avatars Of War')?.stage).toBe('interrupted');
  });

  it('прогон оборвался на стыке — назван шаг, который не начался', () => {
    const queue = buildQueue({ events: unpacking.slice(0, 4), snapshot: snapshot(), now: at(41) });
    expect(queue.items[0]).toMatchObject({ stage: 'interrupted', step: 'unpack' });
    expect(queue.current).toBeNull();
  });

  it('прерванное не считается ошибкой в статистике', () => {
    const queue = buildQueue({ events: unpacking, snapshot: snapshot(), now: at(41) });
    expect(queue.stats.kinds.find((kind) => kind.kind === 'unpack')?.failed).toBe(0);
  });

  it('история релиза хранит обрывы связи, файлы и причину', () => {
    const history = buildHistory({
      events: [
        ...unpacking,
        event({
          type: 'end',
          kind: 'unpack',
          at: at(12),
          ok: false,
          label: 'interrupted',
          note: 'ПК перезагрузился',
        }),
      ],
      now: at(41),
      period: '2026_04',
      studio: 'Avatars Of War',
    });
    expect(history.runs).toHaveLength(2);
    expect(history.runs[0]).toMatchObject({
      ok: true,
      retries: [{ note: 'TIMEOUT' }],
      files: [{ name: 'a.part1.rar' }],
    });
    expect(history.runs[1]).toMatchObject({ interrupted: true, note: 'ПК перезагрузился' });
    expect(history.item?.note).toBe('ПК перезагрузился');
  });
});

describe('порядок дел', () => {
  it('каждое дело есть ровно один раз, неизвестные отброшены', () => {
    const lanes = normalizeLanes([
      { key: 'ship', on: false },
      { key: 'ship', on: true },
      { key: 'чужое', on: true },
    ]);
    expect(lanes[0]).toEqual({ key: 'ship', on: false });
    expect(lanes).toHaveLength(5);
  });
});

describe('несколько дел сразу', () => {
  const step = (
    type: 'start' | 'end',
    kind: 'download' | 'unpack' | 'assemble' | 'upload',
    studio: string,
    minute: number,
  ) => event({ type, kind, studio, at: at(minute), ok: type === 'end' ? true : null });
  const alive = { alive: true, startedAt: at(0) };
  const working = { agent: { ...alive, mode: 'hourly' as const } };
  const parallel = [
    step('start', 'upload', 'Shipped', 1),
    step('start', 'assemble', 'Built', 2),
    step('start', 'download', 'First', 3),
    step('start', 'download', 'Second', 4),
    step('start', 'download', 'Ready', 5),
    step('end', 'download', 'Ready', 6),
  ];
  const stages = (snap: AgentSnapshot | null) =>
    Object.fromEntries(
      buildQueue({ events: parallel, snapshot: snap, now: at(41) }).items.map((item) => [
        item.studio,
        item.stage,
      ]),
    );

  it('видны и заливка, и сборка, и оба скачивания, а скачанный ждёт сборки', () => {
    const queue = buildQueue({
      events: parallel,
      snapshot: snapshot({ ...working, shipper: alive }),
      now: at(41),
    });
    expect(queue.streams.map((stream) => stream.item.studio)).toEqual([
      'Second',
      'First',
      'Built',
      'Shipped',
    ]);
    expect(queue.items.find((item) => item.studio === 'Ready')).toMatchObject({
      stage: 'queued',
      note: 'скачан, ждёт сборки',
    });
  });

  it('умерла только заливка — прервана она одна', () => {
    const dead = { alive: false, startedAt: null };
    expect(stages(snapshot({ ...working, shipper: dead }))).toMatchObject({
      Shipped: 'interrupted',
      Built: 'assemble',
      First: 'download',
    });
    expect(stages(snapshot({ shipper: alive }))).toMatchObject({
      Shipped: 'upload',
      Built: 'interrupted',
      First: 'interrupted',
      Ready: 'interrupted',
    });
  });

  it('агент молчит, а заливка идёт — это «работает», и в списке она отдельной строкой', () => {
    const status = buildStatus({ snapshot: snapshot({ shipper: alive }), now: at(41) });
    expect(status).toMatchObject({ mode: 'working', since: at(0) });
    expect(part(status, 'shipper').health).toBe('ok');
    expect(
      buildStatus({ snapshot: snapshot(), now: at(41) }).parts.some(
        (entry) => entry.key === 'shipper',
      ),
    ).toBe(false);
  });

  it('новая сборка закрывает брошенную, скачивания не трогает', () => {
    const queue = buildQueue({
      events: [...parallel, step('start', 'unpack', 'Next', 7)],
      now: at(8),
    });
    expect(queue.streams.map((stream) => stream.item.studio)).toEqual([
      'Next',
      'Second',
      'First',
      'Shipped',
    ]);
  });
});
