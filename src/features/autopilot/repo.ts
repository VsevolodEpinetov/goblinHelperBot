import type { DbConn } from '../../db/client';

import type { Surface } from './config';
import type {
  AutopilotFind,
  AutopilotPost,
  AutopilotSource,
  EventInput,
  PostKind,
  PostStatus,
  RecheckVerdict,
} from './types';

/**
 * jsonb-колонка приезжает из драйвера то разобранным объектом, то строкой —
 * это зависит от драйвера и от того, как объявлена колонка. Полагаться на один
 * вариант нельзя: расхождение проявится не типом, а тихо испорченным чтением.
 */
function asJson<T>(value: unknown, fallback: T): T {
  if (value == null) return fallback;
  if (typeof value === 'string') {
    try {
      return JSON.parse(value) as T;
    } catch {
      return fallback;
    }
  }
  return value as T;
}

interface PostRow {
  id: number;
  surface: string;
  kind: string;
  pillar: string | null;
  status: string;
  chat_id: string | null;
  topic_id: number | null;
  body: string;
  meta: Record<string, unknown>;
  image_ref: string | null;
  scheduled_for: Date;
  preview_sent_at: Date | null;
  recheck_at: Date | null;
  recheck_verdict: string | null;
  recheck_reason: string | null;
  posted_message_id: string | null;
  posted_at: Date | null;
  find_id: number | null;
}

function mapPost(r: PostRow): AutopilotPost {
  return {
    id: r.id,
    surface: r.surface as Surface,
    kind: r.kind as PostKind,
    pillar: r.pillar,
    status: r.status as PostStatus,
    chatId: r.chat_id,
    topicId: r.topic_id,
    body: r.body,
    meta: asJson<Record<string, unknown>>(r.meta, {}),
    imageRef: r.image_ref,
    scheduledFor: r.scheduled_for,
    previewSentAt: r.preview_sent_at,
    recheckAt: r.recheck_at,
    recheckVerdict: r.recheck_verdict as RecheckVerdict | null,
    recheckReason: r.recheck_reason,
    postedMessageId: r.posted_message_id,
    postedAt: r.posted_at,
    findId: r.find_id,
  };
}

export async function insertPost(
  conn: DbConn,
  input: {
    surface: Surface;
    kind: PostKind;
    pillar?: string | null;
    body: string;
    meta?: Record<string, unknown>;
    scheduledFor: Date;
    chatId?: string | null;
    topicId?: number | null;
    findId?: number | null;
    imageRef?: string | null;
  },
): Promise<AutopilotPost> {
  const [row] = await conn('autopilot_posts')
    .insert({
      surface: input.surface,
      kind: input.kind,
      pillar: input.pillar ?? null,
      status: 'draft',
      body: input.body,
      meta: JSON.stringify(input.meta ?? {}),
      scheduled_for: input.scheduledFor,
      chat_id: input.chatId ?? null,
      topic_id: input.topicId ?? null,
      find_id: input.findId ?? null,
      image_ref: input.imageRef ?? null,
    })
    .returning('*');
  return mapPost(row as PostRow);
}

export async function getPost(conn: DbConn, id: number): Promise<AutopilotPost | null> {
  const row = await conn('autopilot_posts').where({ id }).first();
  return row ? mapPost(row as PostRow) : null;
}

export async function updatePost(
  conn: DbConn,
  id: number,
  patch: Partial<{
    status: PostStatus;
    body: string;
    scheduledFor: Date;
    previewSentAt: Date;
    recheckAt: Date | null;
    recheckVerdict: RecheckVerdict;
    recheckReason: string | null;
    postedMessageId: string;
    postedAt: Date;
    imageRef: string | null;
    meta: Record<string, unknown>;
  }>,
): Promise<void> {
  const row: Record<string, unknown> = { updated_at: new Date() };
  if (patch.status !== undefined) row.status = patch.status;
  if (patch.body !== undefined) row.body = patch.body;
  if (patch.scheduledFor !== undefined) row.scheduled_for = patch.scheduledFor;
  if (patch.previewSentAt !== undefined) row.preview_sent_at = patch.previewSentAt;
  if (patch.recheckAt !== undefined) row.recheck_at = patch.recheckAt;
  if (patch.recheckVerdict !== undefined) row.recheck_verdict = patch.recheckVerdict;
  if (patch.recheckReason !== undefined) row.recheck_reason = patch.recheckReason;
  if (patch.postedMessageId !== undefined) row.posted_message_id = patch.postedMessageId;
  if (patch.postedAt !== undefined) row.posted_at = patch.postedAt;
  if (patch.imageRef !== undefined) row.image_ref = patch.imageRef;
  if (patch.meta !== undefined) row.meta = JSON.stringify(patch.meta);
  await conn('autopilot_posts').where({ id }).update(row);
}

/** Черновики, которым пора уходить владельцу на превью. */
export async function findPostsNeedingPreview(
  conn: DbConn,
  previewBefore: Date,
): Promise<AutopilotPost[]> {
  const rows = await conn('autopilot_posts')
    .where('status', 'draft')
    .whereNull('preview_sent_at')
    .where('scheduled_for', '<=', previewBefore)
    .orderBy('scheduled_for', 'asc')
    .limit(20);
  return (rows as PostRow[]).map(mapPost);
}

/** Посты, которым пора на пересмотр перед публикацией. */
export async function findPostsNeedingRecheck(
  conn: DbConn,
  recheckBefore: Date,
): Promise<AutopilotPost[]> {
  const rows = await conn('autopilot_posts')
    .whereIn('status', ['draft', 'previewed', 'scheduled'])
    .whereNull('recheck_verdict')
    .where('scheduled_for', '<=', recheckBefore)
    .orderBy('scheduled_for', 'asc')
    .limit(20);
  return (rows as PostRow[]).map(mapPost);
}

/** Посты, которым пора выходить. */
export async function findPostsDue(conn: DbConn, now: Date): Promise<AutopilotPost[]> {
  const rows = await conn('autopilot_posts')
    .whereIn('status', ['draft', 'previewed', 'scheduled'])
    .where('scheduled_for', '<=', now)
    .orderBy('scheduled_for', 'asc')
    .limit(10);
  return (rows as PostRow[]).map(mapPost);
}

export async function countPostedSince(
  conn: DbConn,
  surface: Surface,
  since: Date,
): Promise<number> {
  const row = await conn('autopilot_posts')
    .where({ surface, status: 'posted' })
    .where('posted_at', '>=', since)
    .count<{ count: string }[]>('id as count');
  return Number(row[0]?.count ?? 0);
}

export async function lastPostedAt(conn: DbConn, surface: Surface): Promise<Date | null> {
  const row = await conn('autopilot_posts')
    .where({ surface, status: 'posted' })
    .orderBy('posted_at', 'desc')
    .select('posted_at')
    .first();
  return (row?.posted_at as Date | undefined) ?? null;
}

/** Есть ли уже пост на этот слот — планировщик не должен плодить дубли. */
export async function hasPostForSlot(
  conn: DbConn,
  surface: Surface,
  slotStart: Date,
  slotEnd: Date,
): Promise<boolean> {
  const row = await conn('autopilot_posts')
    .where({ surface })
    .whereNot('status', 'killed')
    .whereBetween('scheduled_for', [slotStart, slotEnd])
    .select('id')
    .first();
  return Boolean(row);
}

export async function logEvent(conn: DbConn, e: EventInput): Promise<void> {
  await conn('autopilot_events').insert({
    kind: e.kind,
    surface: e.surface ?? null,
    post_id: e.postId ?? null,
    summary: e.summary,
    detail: JSON.stringify(e.detail ?? {}),
    cost_usd: e.costUsd ?? null,
  });
}

export async function spendSince(conn: DbConn, since: Date): Promise<number> {
  const row = await conn('autopilot_events')
    .where('created_at', '>=', since)
    .sum<{ sum: string | null }[]>('cost_usd as sum');
  return Number(row[0]?.sum ?? 0);
}

// ---------- state (глушилки и счётчики) ----------

export async function getState<T>(conn: DbConn, key: string): Promise<T | null> {
  const row = await conn('autopilot_state').where({ key }).first();
  if (!row) return null;
  return asJson<T | null>(row.value, null);
}

export async function setState(conn: DbConn, key: string, value: unknown): Promise<void> {
  await conn.raw(
    `INSERT INTO autopilot_state (key, value, updated_at) VALUES (?, ?, NOW())
     ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value, updated_at = NOW()`,
    [key, JSON.stringify(value)],
  );
}

// ---------- обратная связь владельца ----------

export async function addOwnerFeedback(
  conn: DbConn,
  input: { postId?: number; verdict: 'rewrite' | 'kill' | 'reschedule'; comment?: string },
): Promise<void> {
  await conn('owner_feedback').insert({
    post_id: input.postId ?? null,
    verdict: input.verdict,
    comment: input.comment ?? null,
  });
}

/** Последние правки владельца — подмешиваются в промпт как «так не надо». */
export async function recentOwnerFeedback(conn: DbConn, limit = 15): Promise<string[]> {
  const rows = await conn('owner_feedback')
    .whereNotNull('comment')
    .orderBy('created_at', 'desc')
    .limit(limit)
    .select('verdict', 'comment');
  return (rows as { verdict: string; comment: string }[]).map((r) => `[${r.verdict}] ${r.comment}`);
}

// ---------- источники и находки ----------

export async function listEnabledSources(conn: DbConn): Promise<AutopilotSource[]> {
  const rows = await conn('autopilot_sources').where('enabled', true).orderBy('id');
  return (rows as Record<string, unknown>[]).map((r) => ({
    id: r.id as number,
    kind: r.kind as 'tg_channel' | 'rss',
    ref: r.ref as string,
    title: (r.title as string | null) ?? null,
    enabled: r.enabled as boolean,
    lastSeenAt: (r.last_seen_at as Date | null) ?? null,
  }));
}

export async function addSource(
  conn: DbConn,
  kind: 'tg_channel' | 'rss',
  ref: string,
  title?: string,
): Promise<void> {
  await conn('autopilot_sources')
    .insert({ kind, ref, title: title ?? null })
    .onConflict(['kind', 'ref'])
    .merge({ enabled: true, title: title ?? null });
}

/**
 * Находка кладётся идемпотентно: у пары (источник, внешний id) уникальный
 * индекс, поэтому повторный проход scout'а по тем же постам ничего не дублирует.
 * Возвращает id, если запись новая, и null, если такая уже была.
 */
export async function insertFindIfNew(
  conn: DbConn,
  sourceId: number,
  externalId: string,
  raw: Record<string, unknown>,
): Promise<number | null> {
  const rows = await conn('autopilot_finds')
    .insert({
      source_id: sourceId,
      external_id: externalId,
      raw: JSON.stringify(raw),
      verdict: 'pending',
    })
    .onConflict(['source_id', 'external_id'])
    .ignore()
    .returning('id');
  const id = (rows as { id: number }[])[0]?.id;
  return id ?? null;
}

export async function pendingFinds(conn: DbConn, limit = 20): Promise<AutopilotFind[]> {
  const rows = await conn('autopilot_finds')
    .where('verdict', 'pending')
    .orderBy('id', 'asc')
    .limit(limit);
  return (rows as Record<string, unknown>[]).map((r) => ({
    id: r.id as number,
    sourceId: (r.source_id as number | null) ?? null,
    externalId: r.external_id as string,
    raw: asJson<Record<string, unknown>>(r.raw, {}),
    verdict: r.verdict as AutopilotFind['verdict'],
    score: (r.score as number | null) ?? null,
    angle: (r.angle as string | null) ?? null,
    usedPostId: (r.used_post_id as number | null) ?? null,
  }));
}

export async function updateFind(
  conn: DbConn,
  id: number,
  patch: { verdict: 'relevant' | 'rejected'; score?: number; angle?: string; usedPostId?: number },
): Promise<void> {
  await conn('autopilot_finds')
    .where({ id })
    .update({
      verdict: patch.verdict,
      score: patch.score ?? null,
      angle: patch.angle ?? null,
      used_post_id: patch.usedPostId ?? null,
      updated_at: new Date(),
    });
}

export async function touchSource(conn: DbConn, id: number): Promise<void> {
  await conn('autopilot_sources').where({ id }).update({ last_seen_at: new Date() });
}

// ---------- память персоны ----------

export async function personaFacts(conn: DbConn, limit = 40): Promise<string[]> {
  const rows = await conn('persona_memory')
    .orderBy('weight', 'desc')
    .orderBy('updated_at', 'desc')
    .limit(limit)
    .select('topic', 'fact');
  return (rows as { topic: string; fact: string }[]).map((r) => `${r.topic}: ${r.fact}`);
}

export async function rememberPersonaFact(
  conn: DbConn,
  topic: string,
  fact: string,
): Promise<void> {
  await conn('persona_memory')
    .insert({ topic, fact, weight: 1, last_used_at: new Date() })
    .onConflict(['topic', 'fact'])
    .merge({ weight: conn.raw('persona_memory.weight + 1'), updated_at: new Date() });
}

// ---------- замер ----------

export async function saveOutcome(
  conn: DbConn,
  postId: number,
  data: {
    reactions: number;
    replies: number;
    views?: number;
    forwards?: number;
    detail?: Record<string, unknown>;
  },
): Promise<void> {
  await conn('autopilot_outcomes')
    .insert({
      post_id: postId,
      reactions: data.reactions,
      replies: data.replies,
      views: data.views ?? null,
      forwards: data.forwards ?? null,
      detail: JSON.stringify(data.detail ?? {}),
    })
    .onConflict(['post_id'])
    .merge();
}

/** Посты, вышедшие более суток назад и ещё не замеренные. */
export async function postsAwaitingMeasurement(
  conn: DbConn,
  before: Date,
): Promise<AutopilotPost[]> {
  const rows = await conn('autopilot_posts as p')
    .leftJoin('autopilot_outcomes as o', 'o.post_id', 'p.id')
    .where('p.status', 'posted')
    .where('p.posted_at', '<=', before)
    .whereNull('o.id')
    .select('p.*')
    .limit(20);
  return (rows as PostRow[]).map(mapPost);
}

/** Последние замеренные посты — для промпта «вот это зашло, а это нет». */
export async function recentOutcomes(
  conn: DbConn,
  limit = 10,
): Promise<{ kind: string; body: string; reactions: number; replies: number }[]> {
  const rows = await conn('autopilot_posts as p')
    .join('autopilot_outcomes as o', 'o.post_id', 'p.id')
    .orderBy('p.posted_at', 'desc')
    .limit(limit)
    .select('p.kind', 'p.body', 'o.reactions', 'o.replies');
  return rows as { kind: string; body: string; reactions: number; replies: number }[];
}
