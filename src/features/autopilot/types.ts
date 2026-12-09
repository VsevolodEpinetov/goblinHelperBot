import type { Surface } from './config';

export type { Surface };

export type PostStatus = 'draft' | 'previewed' | 'scheduled' | 'posted' | 'killed';
export type PostKind = 'catch' | 'guide' | 'lore' | 'poll' | 'digest' | 'announcement' | 'question';
export type RecheckVerdict = 'publish' | 'rewrite' | 'postpone' | 'drop';

export interface AutopilotPost {
  id: number;
  surface: Surface;
  kind: PostKind;
  pillar: string | null;
  status: PostStatus;
  chatId: string | null;
  topicId: number | null;
  body: string;
  meta: Record<string, unknown>;
  imageRef: string | null;
  scheduledFor: Date;
  previewSentAt: Date | null;
  recheckAt: Date | null;
  recheckVerdict: RecheckVerdict | null;
  recheckReason: string | null;
  postedMessageId: string | null;
  postedAt: Date | null;
  findId: number | null;
}

export interface AutopilotSource {
  id: number;
  kind: 'tg_channel' | 'rss';
  ref: string;
  title: string | null;
  enabled: boolean;
  lastSeenAt: Date | null;
}

export interface AutopilotFind {
  id: number;
  sourceId: number | null;
  externalId: string;
  raw: Record<string, unknown>;
  verdict: 'pending' | 'relevant' | 'rejected' | null;
  score: number | null;
  angle: string | null;
  usedPostId: number | null;
}

export interface EventInput {
  kind: 'decision' | 'guard_block' | 'error' | 'spend' | 'publish' | 'preview' | 'recheck';
  surface?: Surface;
  postId?: number;
  summary: string;
  detail?: Record<string, unknown>;
  costUsd?: number;
}

/** Реплика персоны — одно сообщение из очереди коротких. */
export interface PersonaLine {
  text: string;
  /** Пауза перед отправкой именно этой реплики, мс. Считается гуманизатором. */
  delayMs: number;
}
