import { db } from '../db/client';
import { recordAudit } from '../features/audit';

/**
 * Управление агентом. Админка записывает желание, агент читает его между шагами: начатый
 * шаг он доводит до конца, чтобы не оставлять половину файла или половину поста.
 */

export const LANES = ['catalog', 'marks', 'ship', 'collections', 'months'] as const;
export type Lane = (typeof LANES)[number];
export interface LaneSetting {
  key: Lane;
  on: boolean;
}

export const RULES = ['first', 'hold'] as const;
export type Rule = (typeof RULES)[number];
export interface ItemRule {
  period: string;
  studio: string;
  rule: Rule;
  at: string;
}

export interface AgentControl {
  paused: boolean;
  lanes: LaneSetting[];
  runNow: Lane | null;
  runNowAt: string | null;
  rules: ItemRule[];
}

interface ControlRow {
  paused: boolean;
  lanes: unknown;
  run_now: string | null;
  run_now_at: Date | null;
}

const isLane = (key: unknown): key is Lane => LANES.includes(key as Lane);

/** Порядок из базы, где каждое дело есть ровно один раз: новые дела встают в конец включёнными. */
export function normalizeLanes(saved: unknown): LaneSetting[] {
  const known = new Map<Lane, boolean>();
  for (const entry of Array.isArray(saved) ? saved : []) {
    const { key, on } = (entry ?? {}) as { key?: unknown; on?: unknown };
    if (isLane(key) && !known.has(key)) known.set(key, on !== false);
  }
  for (const key of LANES) if (!known.has(key)) known.set(key, true);
  return [...known].map(([key, on]) => ({ key, on }));
}

export async function readControl(): Promise<AgentControl> {
  const [row, rules]: [ControlRow | undefined, Array<Omit<ItemRule, 'at'> & { at: Date }>] =
    await Promise.all([
      db('agent_control').where('id', 1).first(),
      db('agent_rules').select('period', 'studio', 'rule', 'at').orderBy('at'),
    ]);
  return {
    paused: row?.paused ?? false,
    lanes: normalizeLanes(row?.lanes),
    runNow: isLane(row?.run_now) ? row.run_now : null,
    runNowAt: row?.run_now_at ? new Date(row.run_now_at).toISOString() : null,
    rules: rules.map((rule) => ({ ...rule, at: new Date(rule.at).toISOString() })),
  };
}

export async function changeControl(input: {
  actorId: number;
  paused?: boolean;
  lanes?: LaneSetting[];
  runNow?: Lane | null;
}): Promise<AgentControl> {
  const change = {
    ...(input.paused === undefined ? {} : { paused: input.paused }),
    ...(input.lanes === undefined ? {} : { lanes: JSON.stringify(normalizeLanes(input.lanes)) }),
    ...(input.runNow === undefined
      ? {}
      : { run_now: input.runNow, run_now_at: input.runNow ? db.fn.now() : null }),
    updated_at: db.fn.now(),
  };
  await db('agent_control')
    .insert({ id: 1, lanes: JSON.stringify(normalizeLanes(null)), ...change })
    .onConflict('id')
    .merge(change);
  await recordAudit({
    actorId: input.actorId,
    kind: 'sharing',
    action: 'agent.control',
    detail: { paused: input.paused, lanes: input.lanes, runNow: input.runNow },
  });
  return readControl();
}

/** Агент взял «сделать сейчас». Если за это время попросили другое, новая просьба остаётся. */
export async function takeRunNow(lane: string): Promise<void> {
  await db('agent_control')
    .where({ id: 1, run_now: lane })
    .update({ run_now: null, run_now_at: null });
}

export async function setRule(input: {
  actorId: number;
  period: string;
  studio: string;
  rule: Rule | null;
  /** Заодно вернуть в очередь пометки, на которых агент сдался. */
  retry?: boolean;
}): Promise<AgentControl> {
  const key = { period: input.period, studio: input.studio };
  if (input.rule === null) await db('agent_rules').where(key).delete();
  else
    await db('agent_rules')
      .insert({ ...key, rule: input.rule, at: db.fn.now() })
      .onConflict(['period', 'studio'])
      .merge();
  if (input.retry)
    await db('sharing_marks')
      .where({ ...key, status: 'failed' })
      .update({ status: 'queued', note: null, updated_at: db.fn.now() });
  await recordAudit({
    actorId: input.actorId,
    kind: 'sharing',
    action: 'agent.rule',
    detail: { ...key, rule: input.rule, retry: input.retry ?? false },
  });
  return readControl();
}
