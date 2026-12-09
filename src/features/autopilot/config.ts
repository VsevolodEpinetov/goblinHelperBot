import 'dotenv/config';

import { z } from 'zod';

/**
 * Окружение автопилота. Отдельный блок, а не расширение `core/config`:
 * бот обязан подниматься и без единого ключа автопилота — тогда автопилот
 * просто не стартует, а логово продолжает работать.
 */
const Schema = z.object({
  AUTOPILOT_ENABLED: z.coerce.boolean().default(false),
  ANTHROPIC_API_KEY: z.string().optional(),
  AUTOPILOT_MODEL: z.string().default('claude-opus-5'),

  // Поверхности.
  CHANNEL_ID: z.string().optional(),
  AUTOPILOT_GROUP_TOPIC_ID: z.coerce.number().int().optional(),

  // Кому уходит превью и отчёты. Обычно личка владельца.
  OWNER_CHAT_ID: z.string().optional(),

  // Окно вмешательства и пересмотра.
  PREVIEW_LEAD_HOURS: z.coerce.number().min(0).default(12),
  RECHECK_MINUTES: z.coerce.number().min(0).default(30),

  // Гварды публикаций.
  MAX_POSTS_PER_DAY_GROUP: z.coerce.number().int().default(2),
  MAX_POSTS_PER_DAY_CHANNEL: z.coerce.number().int().default(1),
  MAX_POSTS_PER_WEEK_GROUP: z.coerce.number().int().default(6),
  MAX_POSTS_PER_WEEK_CHANNEL: z.coerce.number().int().default(4),
  MIN_MINUTES_BETWEEN_POSTS: z.coerce.number().int().default(180),

  // Окно тишины: часы локального времени чата, когда молчим полностью.
  QUIET_HOUR_START: z.coerce.number().int().min(0).max(23).default(2),
  QUIET_HOUR_END: z.coerce.number().int().min(0).max(23).default(9),
  CHAT_TZ_OFFSET_HOURS: z.coerce.number().int().default(3),

  // Расход.
  DAILY_USD_LIMIT: z.coerce.number().default(5),

  // Персона (userbot-голос). Без сессии persona не поднимается.
  PERSONA_ENABLED: z.coerce.boolean().default(false),
  PERSONA_SESSION: z.string().optional(),
  TELEGRAM_API_ID: z.coerce.number().int().optional(),
  TELEGRAM_API_HASH: z.string().optional(),
  PERSONA_MAX_REPLIES_PER_HOUR: z.coerce.number().int().default(6),
  PERSONA_MAX_REPLIES_PER_DAY: z.coerce.number().int().default(30),

  // Scout (разведка внешних источников), отдельный аккаунт.
  SCOUT_ENABLED: z.coerce.boolean().default(false),
  SCOUT_SESSION: z.string().optional(),
  SCOUT_POLL_MINUTES: z.coerce.number().int().default(30),

  // Картинки.
  IMAGE_PROVIDER: z.enum(['none', 'fal']).default('none'),
  FAL_KEY: z.string().optional(),
  IMAGE_DAILY_LIMIT: z.coerce.number().int().default(10),
});

export interface AutopilotConfig {
  enabled: boolean;
  anthropicApiKey: string | undefined;
  model: string;
  channelId: string | undefined;
  groupTopicId: number | undefined;
  ownerChatId: string | undefined;
  previewLeadHours: number;
  recheckMinutes: number;
  maxPostsPerDay: Record<Surface, number>;
  maxPostsPerWeek: Record<Surface, number>;
  minMinutesBetweenPosts: number;
  quietHourStart: number;
  quietHourEnd: number;
  chatTzOffsetHours: number;
  dailyUsdLimit: number;
  persona: {
    enabled: boolean;
    session: string | undefined;
    apiId: number | undefined;
    apiHash: string | undefined;
    maxRepliesPerHour: number;
    maxRepliesPerDay: number;
  };
  scout: { enabled: boolean; session: string | undefined; pollMinutes: number };
  image: { provider: 'none' | 'fal'; falKey: string | undefined; dailyLimit: number };
}

export type Surface = 'channel' | 'group';

export function loadAutopilotConfig(
  env: NodeJS.ProcessEnv | Record<string, string | undefined> = process.env,
): AutopilotConfig {
  const p = Schema.parse(env);
  return {
    enabled: p.AUTOPILOT_ENABLED,
    anthropicApiKey: p.ANTHROPIC_API_KEY,
    model: p.AUTOPILOT_MODEL,
    channelId: p.CHANNEL_ID,
    groupTopicId: p.AUTOPILOT_GROUP_TOPIC_ID,
    ownerChatId: p.OWNER_CHAT_ID,
    previewLeadHours: p.PREVIEW_LEAD_HOURS,
    recheckMinutes: p.RECHECK_MINUTES,
    maxPostsPerDay: { group: p.MAX_POSTS_PER_DAY_GROUP, channel: p.MAX_POSTS_PER_DAY_CHANNEL },
    maxPostsPerWeek: { group: p.MAX_POSTS_PER_WEEK_GROUP, channel: p.MAX_POSTS_PER_WEEK_CHANNEL },
    minMinutesBetweenPosts: p.MIN_MINUTES_BETWEEN_POSTS,
    quietHourStart: p.QUIET_HOUR_START,
    quietHourEnd: p.QUIET_HOUR_END,
    chatTzOffsetHours: p.CHAT_TZ_OFFSET_HOURS,
    dailyUsdLimit: p.DAILY_USD_LIMIT,
    persona: {
      enabled: p.PERSONA_ENABLED,
      session: p.PERSONA_SESSION,
      apiId: p.TELEGRAM_API_ID,
      apiHash: p.TELEGRAM_API_HASH,
      maxRepliesPerHour: p.PERSONA_MAX_REPLIES_PER_HOUR,
      maxRepliesPerDay: p.PERSONA_MAX_REPLIES_PER_DAY,
    },
    scout: {
      enabled: p.SCOUT_ENABLED,
      session: p.SCOUT_SESSION,
      pollMinutes: p.SCOUT_POLL_MINUTES,
    },
    image: {
      provider: p.IMAGE_PROVIDER,
      falKey: p.FAL_KEY,
      dailyLimit: p.IMAGE_DAILY_LIMIT,
    },
  };
}

let cached: AutopilotConfig | undefined;
export function autopilotConfig(): AutopilotConfig {
  if (!cached) cached = loadAutopilotConfig();
  return cached;
}

/** Час в локальном времени чата — по нему считаются окна тишины и активности. */
export function chatHour(at: Date, cfg = autopilotConfig()): number {
  const shifted = new Date(at.getTime() + cfg.chatTzOffsetHours * 3600_000);
  return shifted.getUTCHours();
}

/** Окно тишины умеет переходить через полночь (например, 23 → 9). */
export function isQuietHour(at: Date, cfg = autopilotConfig()): boolean {
  const h = chatHour(at, cfg);
  const { quietHourStart: s, quietHourEnd: e } = cfg;
  return s <= e ? h >= s && h < e : h >= s || h < e;
}
