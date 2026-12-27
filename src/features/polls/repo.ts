import type { DbConn } from '../../db/client';

export interface StudioRow {
  id: number;
  name: string;
}

/** Откуда кандидат: пост по шаблону в теме голосований, «+» в чате или админка. */
export const CANDIDATE_ORIGINS = ['thread', 'plus', 'admin'] as const;
export type CandidateOrigin = (typeof CANDIDATE_ORIGINS)[number];

export interface CandidateRow extends StudioRow {
  origin: CandidateOrigin;
  message_id: number | null;
  added_at: Date;
}

export interface CoreRow extends StudioRow {
  message_id: number | null;
  created_at: Date;
}

export interface NewCandidate {
  name: string;
  origin: CandidateOrigin;
  messageId?: number;
  addedBy?: number;
}

export interface NewCore {
  name: string;
  addedBy?: number;
}

export type AddStudioResult = 'added' | 'duplicate';

const UNIQUE_VIOLATION = '23505';

function isUniqueViolation(err: unknown): boolean {
  return (
    typeof err === 'object' &&
    err !== null &&
    'code' in err &&
    (err as { code: string }).code === UNIQUE_VIOLATION
  );
}

export async function addCoreStudio(
  conn: DbConn,
  studio: string | NewCore,
): Promise<AddStudioResult> {
  const core = typeof studio === 'string' ? { name: studio } : studio;
  try {
    await conn('polls_core_studios').insert({ name: core.name, added_by: core.addedBy ?? null });
    return 'added';
  } catch (err) {
    if (isUniqueViolation(err)) return 'duplicate';
    throw err;
  }
}

export async function addDynamicStudio(
  conn: DbConn,
  studio: string | NewCandidate,
): Promise<AddStudioResult> {
  const candidate: NewCandidate =
    typeof studio === 'string' ? { name: studio, origin: 'plus' } : studio;
  try {
    await conn('polls_studios').insert({
      name: candidate.name,
      origin: candidate.origin,
      message_id: candidate.messageId ?? null,
      added_by: candidate.addedBy ?? null,
    });
    return 'added';
  } catch (err) {
    if (isUniqueViolation(err)) return 'duplicate';
    throw err;
  }
}

export async function listCoreStudios(conn: DbConn): Promise<CoreRow[]> {
  return conn('polls_core_studios')
    .orderBy('name', 'asc')
    .select('id', 'name', 'message_id', 'created_at');
}

export async function listDynamicStudios(conn: DbConn): Promise<CandidateRow[]> {
  return conn('polls_studios')
    .orderBy('added_at', 'asc')
    .select('id', 'name', 'origin', 'message_id', 'added_at');
}

/** All studio names (core + dynamic) sorted alphabetically — the ballot for a
 * poll launch. Mirrors the legacy `getAllStudios`; duplicates are not merged. */
export async function getAllStudios(conn: DbConn): Promise<string[]> {
  const [core, dynamic] = await Promise.all([listCoreStudios(conn), listDynamicStudios(conn)]);
  return [...core, ...dynamic]
    .map((s) => s.name)
    .sort((a, b) => a.toLowerCase().localeCompare(b.toLowerCase()));
}

export async function resetCoreStudios(conn: DbConn): Promise<number> {
  return conn('polls_core_studios').delete();
}

export async function resetDynamicStudios(conn: DbConn): Promise<number> {
  return conn('polls_studios').delete();
}
