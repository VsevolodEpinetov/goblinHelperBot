import { db } from '../db/client';
import { recordAudit } from '../features/audit';

import { HttpError } from './http';

/**
 * План месяца: какие студии в этом месяце заливаем, кто отвечает и что с заливкой.
 * Раньше это был лист месяца в таблице «БГ»; коды статусов оттуда переехали словами.
 * Строки создаёт утверждение голосования (vote), человек в админке (manual) или
 * разовый перенос старых листов (sheet). Статус ставит агент по факту канала.
 */

export const PLAN_STATUSES = [
  'planned',
  'waiting',
  'available',
  'uploaded',
  'flawed',
  'missing',
] as const;
export type PlanStatus = (typeof PLAN_STATUSES)[number];
export const PLAN_ORIGINS = ['vote', 'manual', 'sheet'] as const;
export type PlanOrigin = (typeof PLAN_ORIGINS)[number];

/** Код листа «БГ» → статус плана: 0 залит, 1 ждём, 2 есть не залит, 3 с косяками, 4 нет в БГБ. */
export const SHEET_CODES: Readonly<Record<string, PlanStatus>> = {
  '': 'planned',
  '0': 'uploaded',
  '1': 'waiting',
  '2': 'available',
  '3': 'flawed',
  '4': 'missing',
};

export interface PlanRow {
  id: number;
  period: string;
  studio: string;
  origin: PlanOrigin;
  responsible: string;
  status: PlanStatus;
  votes: number | null;
  note: string | null;
  updatedAt: string;
}

interface PlanDbRow {
  id: number;
  period: string;
  studio: string;
  origin: PlanOrigin;
  responsible: string;
  status: PlanStatus;
  votes: number | null;
  note: string | null;
  updated_at: Date;
}

const toRow = (row: PlanDbRow): PlanRow => ({
  id: Number(row.id),
  period: row.period,
  studio: row.studio,
  origin: row.origin,
  responsible: row.responsible,
  status: row.status,
  votes: row.votes === null ? null : Number(row.votes),
  note: row.note,
  updatedAt: new Date(row.updated_at).toISOString(),
});

export interface PlanView {
  period: string;
  rows: PlanRow[];
  /** Пометки «доложить» из шеринга за месяц: агент льёт их наравне с планом. */
  marks: { studio: string; tier: string; status: string }[];
  /** Месяцы, за которые план вообще есть: для выбора месяца. */
  periods: string[];
}

export async function readPlan(period: string): Promise<PlanView> {
  const [rows, marks, periods] = await Promise.all([
    db('month_plan').where({ period }).orderBy('studio') as Promise<PlanDbRow[]>,
    db('sharing_marks')
      .where({ period })
      .select('studio', 'tier', 'status')
      .orderBy('studio') as Promise<{ studio: string; tier: string; status: string }[]>,
    db('month_plan').distinct('period').orderBy('period', 'desc') as Promise<{ period: string }[]>,
  ]);
  return { period, rows: rows.map(toRow), marks, periods: periods.map((row) => row.period) };
}

export async function addPlanRow(input: {
  actorId: number;
  period: string;
  studio: string;
}): Promise<PlanView> {
  const studio = input.studio.trim();
  const clash = await db('month_plan')
    .where({ period: input.period })
    .whereRaw('lower(studio) = lower(?)', [studio])
    .first('id');
  if (clash) throw new HttpError(409, 'plan_exists', 'Эта студия уже в плане месяца');
  await db('month_plan').insert({ period: input.period, studio, origin: 'manual' });
  await recordAudit({
    actorId: input.actorId,
    kind: 'voting',
    action: 'plan.add',
    detail: { period: input.period, studio },
  });
  return readPlan(input.period);
}

async function planRow(id: number): Promise<PlanDbRow> {
  const row: PlanDbRow | undefined = await db('month_plan').where({ id }).first();
  if (!row) throw new HttpError(404, 'not_found', 'Строки плана нет');
  return row;
}

export async function removePlanRow(input: { actorId: number; id: number }): Promise<PlanView> {
  const row = await planRow(input.id);
  if (row.status === 'uploaded' || row.status === 'flawed') {
    throw new HttpError(409, 'plan_uploaded', 'Студия уже залита — из плана её не убрать');
  }
  await db('month_plan').where({ id: input.id }).delete();
  await recordAudit({
    actorId: input.actorId,
    kind: 'voting',
    action: 'plan.remove',
    detail: { period: row.period, studio: row.studio },
  });
  return readPlan(row.period);
}

/** Руками правятся ответственный и пометка «залит с косяками»; остальное ставит агент. */
export async function updatePlanRow(input: {
  actorId: number;
  id: number;
  responsible?: string;
  status?: PlanStatus;
  note?: string | null;
}): Promise<PlanView> {
  const row = await planRow(input.id);
  const change: Partial<PlanDbRow> = {};
  if (input.responsible !== undefined) change.responsible = input.responsible.trim() || 'Claude';
  if (input.status !== undefined) change.status = input.status;
  if (input.note !== undefined) change.note = input.note?.trim() || null;
  if (Object.keys(change).length === 0) return readPlan(row.period);
  await db('month_plan')
    .where({ id: input.id })
    .update({ ...change, updated_at: db.fn.now() });
  await recordAudit({
    actorId: input.actorId,
    kind: 'voting',
    action: 'plan.update',
    detail: { period: row.period, studio: row.studio, ...change },
  });
  return readPlan(row.period);
}
