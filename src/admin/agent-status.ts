import { z } from 'zod';

/**
 * Что происходит на машине агента. Сторож присылает снимок раз в пару минут, а вывод
 * делает сервер: выключенная машина о себе не сообщит, её видно только по молчанию.
 */

const Moment = z.string().datetime();

export const AgentSnapshot = z.object({
  at: Moment,
  host: z.string().min(1).max(64),
  bootAt: Moment,
  bootReason: z.string().max(300).nullable(),
  /** Когда сторож впервые сработал после включения: раньше входа в Windows он не запускается. */
  firstSeenAt: Moment,
  agent: z.object({
    alive: z.boolean(),
    startedAt: Moment.nullable(),
    mode: z.enum(['full', 'hourly']).nullable(),
  }),
  /** Заливка — отдельный процесс рядом с агентом. У старого сторожа этого поля нет. */
  shipper: z.object({ alive: z.boolean(), startedAt: Moment.nullable() }).optional(),
  listener: z.object({ alive: z.boolean(), startedAt: Moment.nullable() }),
  tasks: z
    .array(
      z.object({
        key: z.enum(['hourly', 'weekly', 'watch']),
        enabled: z.boolean(),
        running: z.boolean(),
        lastAt: Moment.nullable(),
        lastResult: z.number().nullable(),
        nextAt: Moment.nullable(),
      }),
    )
    .max(10),
  /** Скрипты Гоблина, запущенные мимо агента и слушателя. */
  others: z.array(z.object({ name: z.string().max(200), startedAt: Moment.nullable() })).max(30),
  freeBytes: z.number().nonnegative().nullable(),
});
export type AgentSnapshot = z.infer<typeof AgentSnapshot>;

/** Три пропущенных снимка подряд: один мог потеряться из-за сети. */
export const SILENT_MS = 7 * 60 * 1000;
/** Разовый скрипт дольше этого, скорее всего, завис. */
const LONG_SCRIPT_MS = 12 * 60 * 60 * 1000;

export type Mode = 'unknown' | 'offline' | 'stopped' | 'working' | 'idle';
export type Health = 'ok' | 'off' | 'bad' | 'unknown';

export interface Part {
  key: 'machine' | 'agent' | 'shipper' | 'listener' | 'hourly' | 'weekly' | 'script';
  name: string;
  health: Health;
  text: string;
  /** Момент, о котором говорит text: включение, запуск, следующий старт. */
  at: string | null;
}

export interface AgentStatus {
  mode: Mode;
  at: string | null;
  /** С какого момента длится это состояние, если его можно назвать. */
  since: string | null;
  nextRunAt: string | null;
  boot: { at: string; reason: string | null; firstSeenAt: string } | null;
  freeBytes: number | null;
  parts: Part[];
}

const NEVER: AgentStatus = {
  mode: 'unknown',
  at: null,
  since: null,
  nextRunAt: null,
  boot: null,
  freeBytes: null,
  parts: [],
};

const earliest = (moments: Array<string | null | undefined>): string | null =>
  moments.filter((moment): moment is string => Boolean(moment)).sort()[0] ?? null;

export function buildStatus(input: { snapshot: AgentSnapshot | null; now: string }): AgentStatus {
  const { snapshot, now } = input;
  if (!snapshot) return NEVER;
  const silent = Date.parse(now) - Date.parse(snapshot.at) > SILENT_MS;
  const task = (key: 'hourly' | 'weekly') => snapshot.tasks.find((entry) => entry.key === key);
  const hourly = task('hourly');
  const weekly = task('weekly');
  const nextRunAt = earliest(
    [hourly, weekly].map((entry) => (entry?.enabled ? entry.nextAt : null)),
  );
  const mode: Mode = silent
    ? 'offline'
    : snapshot.agent.alive || snapshot.shipper?.alive
      ? 'working'
      : hourly && !hourly.enabled
        ? 'stopped'
        : 'idle';

  // Пока машина молчит, про процессы ничего не известно: прежнее «работает» было бы враньём.
  const known = (part: Part): Part =>
    silent ? { ...part, health: 'unknown', text: 'неизвестно: ПК молчит', at: null } : part;

  const taskPart = (
    key: 'hourly' | 'weekly',
    name: string,
    entry: AgentSnapshot['tasks'][number] | undefined,
  ): Part => {
    if (!entry) return { key, name, health: 'bad', text: 'задачи нет в планировщике', at: null };
    if (!entry.enabled) return { key, name, health: 'off', text: 'отключена', at: entry.lastAt };
    if (entry.running) return { key, name, health: 'ok', text: 'идёт с', at: entry.lastAt };
    return { key, name, health: 'ok', text: 'следующий запуск', at: entry.nextAt };
  };

  const listenerDown: Part = {
    key: 'listener',
    name: 'Чат превью',
    health: hourly && !hourly.enabled ? 'off' : 'bad',
    text:
      hourly && !hourly.enabled
        ? 'выключен: кнопки в чате никто не читает'
        : 'не работает, поднимется с часовым запуском',
    at: hourly?.enabled ? hourly.nextAt : null,
  };

  const parts: Part[] = [
    {
      key: 'machine',
      name: 'ПК',
      health: silent ? 'bad' : 'ok',
      text: silent ? 'не выходит на связь с' : 'включён с',
      at: silent ? snapshot.at : snapshot.bootAt,
    },
    known({
      key: 'agent',
      name: 'Агент',
      health: snapshot.agent.alive ? 'ok' : 'off',
      text: snapshot.agent.alive ? 'работает с' : 'не запущен',
      at: snapshot.agent.startedAt,
    }),
    ...(snapshot.shipper
      ? [
          known({
            key: 'shipper',
            name: 'Заливка',
            health: snapshot.shipper.alive ? 'ok' : 'off',
            text: snapshot.shipper.alive ? 'идёт с' : 'сейчас не идёт',
            at: snapshot.shipper.startedAt,
          }),
        ]
      : []),
    known(
      snapshot.listener.alive
        ? {
            key: 'listener',
            name: 'Чат превью',
            health: 'ok',
            text: 'слушает с',
            at: snapshot.listener.startedAt,
          }
        : listenerDown,
    ),
    known(taskPart('hourly', 'Запуск каждый час', hourly)),
    known(taskPart('weekly', 'Полный прогон по понедельникам', weekly)),
    ...snapshot.others.map((script) => {
      const long =
        script.startedAt !== null &&
        Date.parse(now) - Date.parse(script.startedAt) > LONG_SCRIPT_MS;
      return known({
        key: 'script',
        name: script.name,
        health: long ? 'bad' : 'ok',
        text: long ? 'похоже, завис: идёт с' : 'разовый скрипт, идёт с',
        at: script.startedAt,
      });
    }),
  ];

  return {
    mode,
    at: snapshot.at,
    since:
      mode === 'offline'
        ? snapshot.at
        : mode === 'working'
          ? (snapshot.agent.startedAt ?? snapshot.shipper?.startedAt ?? null)
          : null,
    nextRunAt: silent ? null : nextRunAt,
    boot: { at: snapshot.bootAt, reason: snapshot.bootReason, firstSeenAt: snapshot.firstSeenAt },
    freeBytes: snapshot.freeBytes,
    parts,
  };
}
