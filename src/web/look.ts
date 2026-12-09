import { CHAT_XP_LIMITS } from '../core/middleware/xp-on-message';
import { AUTO_TROPHIES } from '../features/achievements/auto';
import { ACHIEVEMENTS, isKnownAchievement } from '../shared/achievements';
import { TIERS } from '../shared/loyalty-config';

/**
 * Облик гоблина: рамка вокруг аватара и печати трофеев перед именем.
 *
 * Рамка — любая из пройденных ступеней (решение 2026-12-08: «можно на выбор»).
 * Печати — только заработанные, на витрине не больше трёх.
 * Всё, что прислал клиент, сверяется здесь: надеть чужое нельзя.
 */
export const BADGE_SLOTS = 3;

export interface StoredLook {
  frame: string | null;
  badges: string[] | null;
}

export interface Look {
  frame: string;
  badges: string[];
}

/** Ступени, рамки которых гоблин уже может надеть. */
export function reachedFrames(xp: number): string[] {
  return TIERS.filter((tier) => tier.xpMin <= xp).map((tier) => tier.name);
}

/** Заработанные трофеи, у которых есть печать. */
export function earnedBadges(achievements: readonly string[]): string[] {
  return achievements.filter(isKnownAchievement);
}

/**
 * Что показать. Сохранённый выбор, который больше не доступен (трофей сняли),
 * тихо отбрасывается, а не ломает отображение.
 */
export function resolveLook(input: {
  stored: StoredLook | null;
  currentTier: string;
  xp: number;
  achievements: readonly string[];
}): Look {
  const frames = reachedFrames(input.xp);
  const earned = earnedBadges(input.achievements);
  const frame =
    input.stored?.frame && frames.includes(input.stored.frame)
      ? input.stored.frame
      : input.currentTier;
  const chosen = input.stored?.badges ?? earned;
  return {
    frame,
    badges: chosen.filter((badge) => earned.includes(badge)).slice(0, BADGE_SLOTS),
  };
}

export type LookCheck =
  | { ok: true; look: Look }
  | { ok: false; error: 'frame_locked' | 'badge_locked' | 'too_many_badges' };

/** Проверка выбора из профиля. */
export function checkLookChoice(input: {
  frame: unknown;
  badges: unknown;
  xp: number;
  achievements: readonly string[];
}): LookCheck {
  if (typeof input.frame !== 'string' || !reachedFrames(input.xp).includes(input.frame)) {
    return { ok: false, error: 'frame_locked' };
  }
  if (!Array.isArray(input.badges)) return { ok: false, error: 'badge_locked' };
  const badges = [...new Set(input.badges)];
  if (badges.length > BADGE_SLOTS) return { ok: false, error: 'too_many_badges' };
  const earned = earnedBadges(input.achievements);
  if (!badges.every((badge) => typeof badge === 'string' && earned.includes(badge))) {
    return { ok: false, error: 'badge_locked' };
  }
  return { ok: true, look: { frame: input.frame, badges: badges as string[] } };
}

/** Названия печатей для подсказок в апке. */
export function badgeTitles(): Record<string, string> {
  return Object.fromEntries(
    Object.entries(ACHIEVEMENTS).map(([key, value]) => [key, value.displayName]),
  );
}

/**
 * Трофеи глазами гоблина: что даёт и как получить. Первые два выдаёт старейшина
 * вручную — так и пишем, не придумывая условий, которых в коде нет.
 */
const TROPHY_TEXT: Record<string, { perk: string; howTo: string }> = {
  sbp_payment: {
    perk: 'оплата месяца переводом по СБП',
    howTo: 'выдаёт старейшина вручную',
  },
  years_of_service: {
    perk: 'скидка 50% на месяц',
    howTo: 'выдаёт старейшина давним участникам логова',
  },
  // Пороги — из тех же правил, по которым бот выдаёт трофей: текст не разойдётся с выдачей.
  raid_leader: {
    perk: 'печать к имени',
    howTo: `довести до конца ${AUTO_TROPHIES.raid_leader.threshold} своих рейдов`,
  },
  raid_regular: {
    perk: 'печать к имени',
    howTo: `сходить в ${AUTO_TROPHIES.raid_regular.threshold} рейдов`,
  },
  chat_voice: {
    perk: 'печать к имени',
    howTo: `${grouped(AUTO_TROPHIES.chat_voice.threshold)} засчитанных сообщений в группе (в день считается до ${CHAT_XP_LIMITS.daily})`,
  },
  ks_hunter: {
    perk: 'печать к имени',
    howTo: `взять ${AUTO_TROPHIES.ks_hunter.threshold} кикстартеров`,
  },
  collector: {
    perk: 'печать к имени',
    howTo: `${AUTO_TROPHIES.collector.threshold} месяцев в архиве`,
  },
  veteran: {
    perk: 'печать к имени',
    howTo: `${AUTO_TROPHIES.veteran.threshold} месяцев подряд без перерыва`,
  },
};

function grouped(value: number): string {
  return String(value).replace(/\B(?=(\d{3})+(?!\d))/g, '\u00a0');
}

export interface TrophyCard {
  key: string;
  title: string;
  perk: string;
  howTo: string;
  earned: boolean;
  /** Дата выдачи; у старых записей её может не быть. */
  earnedAt: string | null;
}

/** Все трофеи логова — и полученные, и нет, чтобы было видно, к чему тянуться. */
export function trophyCards(earned: ReadonlyMap<string, Date | null>): TrophyCard[] {
  return Object.entries(ACHIEVEMENTS).map(([key, value]) => {
    const at = earned.get(key);
    return {
      key,
      title: value.displayName,
      perk: TROPHY_TEXT[key]?.perk ?? '',
      howTo: TROPHY_TEXT[key]?.howTo ?? 'выдаёт старейшина',
      earned: earned.has(key),
      earnedAt: at ? at.toISOString() : null,
    };
  });
}
