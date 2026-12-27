import { z } from 'zod';

import { db } from '../db/client';

import { readControl, takeRunNow } from './agent-control';
import { EVENT_TYPES, STEP_KINDS } from './agent-queue';
import { countFreeRechecks, finishRecheck, takeRechecks } from './agent-requests';
import { AgentSnapshot } from './agent-status';

/**
 * Вход агента в журнал шагов: события построчно в JSON, пачкой со стандартного ввода.
 *
 *   ssh <сервер> 'docker exec -i <контейнер> node dist/admin/agent-cli.js --events' < steps.jsonl
 *
 * Снимок машины (--state) приходит так же, одним объектом JSON.
 *
 * Повторно присланное событие пропускается по id. Старше девяноста дней — стираются.
 *
 * Управление: --control (пауза, порядок дел и правила, JSON) и --run-now-taken <дело>.
 *
 * Просьбы «перепроверь сейчас»: --rechecks-count (сколько свободных), --rechecks-take
 * (забрать, JSON) и --rechecks-done (отчёт пачкой JSON со стандартного ввода).
 */

const PERIOD = z.string().regex(/^\d{4}_(0[1-9]|1[0-2])$/);
const KEEP_DAYS = 90;
const DETAIL_LIMIT = 8000;

export const AgentEventInput = z.object({
  id: z.string().uuid(),
  at: z.string().datetime(),
  type: z.enum(EVENT_TYPES),
  ym: z
    .string()
    .regex(/^\d{6}$/)
    .optional(),
  studio: z.string().max(200).optional(),
  kind: z.enum(STEP_KINDS as unknown as [string, ...string[]]).optional(),
  source: z.string().max(32).nullish(),
  bytes: z.number().nonnegative().nullish(),
  done: z.number().nonnegative().nullish(),
  ok: z.boolean().nullish(),
  note: z.string().nullish(),
  label: z.string().nullish(),
  detail: z.string().nullish(),
  items: z
    .array(
      z.object({
        studio: z.string().max(200),
        source: z.string().max(32),
        bytes: z.number().nonnegative(),
        files: z.number().int().nonnegative(),
        built: z.boolean(),
      }),
    )
    .max(500)
    .optional(),
});

const periodOf = (ym: string | undefined): string | null => {
  if (!ym) return null;
  const period = `${ym.slice(0, 4)}_${ym.slice(4)}`;
  return PERIOD.safeParse(period).success ? period : null;
};

export async function recordEvents(lines: string[]): Promise<{ saved: number; skipped: number }> {
  let skipped = 0;
  const rows = lines.flatMap((line) => {
    const parsed = AgentEventInput.safeParse(JSON.parse(line));
    if (!parsed.success) {
      skipped += 1;
      return [];
    }
    const event = parsed.data;
    return [
      {
        id: event.id,
        at: new Date(event.at),
        type: event.type,
        period: periodOf(event.ym),
        studio: event.studio ?? null,
        kind: event.kind ?? null,
        source: event.source ?? null,
        bytes: event.bytes === undefined || event.bytes === null ? null : Math.round(event.bytes),
        done: event.done === undefined || event.done === null ? null : Math.round(event.done),
        ok: event.ok ?? null,
        note: event.note ? event.note.slice(0, 250) : null,
        label: event.label ? event.label.slice(0, 200) : null,
        detail: event.detail ? event.detail.slice(0, DETAIL_LIMIT) : null,
        items: event.items ? JSON.stringify(event.items) : null,
      },
    ];
  });
  let saved = 0;
  for (let offset = 0; offset < rows.length; offset += 500) {
    const inserted = await db('agent_events')
      .insert(rows.slice(offset, offset + 500))
      .onConflict('id')
      .ignore()
      .returning('id');
    saved += inserted.length;
  }
  await db('agent_events')
    .where('at', '<', new Date(Date.now() - KEEP_DAYS * 86400_000))
    .delete();
  return { saved, skipped };
}

export async function recordSnapshot(text: string): Promise<void> {
  const state = AgentSnapshot.parse(JSON.parse(text));
  await db('agent_state')
    .insert({ host: state.host, at: new Date(state.at), state: JSON.stringify(state) })
    .onConflict('host')
    .merge();
}

function readStdin(): Promise<string> {
  return new Promise((resolve, reject) => {
    let text = '';
    process.stdin.setEncoding('utf8');
    process.stdin.on('data', (chunk) => (text += chunk));
    process.stdin.on('end', () => resolve(text));
    process.stdin.on('error', reject);
  });
}

const RecheckDone = z.array(
  z.object({ id: z.number().int().positive(), ok: z.boolean(), note: z.string().nullish() }),
);

async function main(): Promise<string> {
  if (process.argv.includes('--rechecks-count')) return String(await countFreeRechecks());
  if (process.argv.includes('--rechecks-take')) return JSON.stringify(await takeRechecks());
  if (process.argv.includes('--rechecks-done')) {
    const done = RecheckDone.parse(JSON.parse(await readStdin()));
    for (const entry of done)
      await finishRecheck({ id: entry.id, ok: entry.ok, note: entry.note ?? null });
    return `rechecks: closed ${done.length}`;
  }
  if (process.argv.includes('--control')) return JSON.stringify(await readControl());
  const takenAt = process.argv.indexOf('--run-now-taken');
  if (takenAt >= 0) {
    await takeRunNow(process.argv[takenAt + 1] ?? '');
    return 'run-now: taken';
  }
  if (process.argv.includes('--state')) {
    await recordSnapshot(await readStdin());
    return 'state: saved';
  }
  if (!process.argv.includes('--events'))
    throw new Error('нужен режим: --events, --state, --control или --rechecks-*');
  const lines = (await readStdin()).split('\n').filter((line) => line.trim());
  const result = await recordEvents(lines);
  return `events: saved ${result.saved}, skipped ${result.skipped}`;
}

if (require.main === module) {
  main()
    .then(async (reply) => {
      await db.destroy();
      process.stdout.write(reply + '\n', () => process.exit(0));
    })
    .catch(async (err: unknown) => {
      console.error(err instanceof Error ? err.message : err);
      await db.destroy();
      process.exit(1);
    });
}
