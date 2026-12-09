import { schedule, type ScheduledTask } from 'node-cron';
import type { Telegram } from 'telegraf';

import { logger } from '../../core/observability';
import { db } from '../../db/client';

import { draftPost, judgeFind, recheckPost } from './brain/tasks';
import { autopilotConfig } from './config';
import { collectEventBrief, recentChatDigest } from './context';
import { canSpend } from './guards';
import { sendDuePreviews } from './preview';
import { publishPost } from './publisher';
import {
  findPostsDue,
  findPostsNeedingRecheck,
  hasPostForSlot,
  insertPost,
  logEvent,
  pendingFinds,
  updateFind,
  updatePost,
} from './repo';
import { upcomingSlots } from './slots';

/**
 * Петля автопилота. Все шаги идемпотентны и переживают перезапуск: состояние
 * живёт в БД, а не в памяти процесса, поэтому упавший бот ничего не теряет и
 * ничего не публикует дважды.
 */

const SLOT_WINDOW_MS = 3 * 3600_000;

/** Планирование: на каждый ближайший слот заводим черновик, если его ещё нет. */
export async function planSlots(now = new Date()): Promise<number> {
  const spend = await canSpend(db, now);
  if (!spend.ok) return 0;

  let created = 0;
  for (const { slot, at } of upcomingSlots(now, 3)) {
    const from = new Date(at.getTime() - SLOT_WINDOW_MS);
    const to = new Date(at.getTime() + SLOT_WINDOW_MS);
    if (await hasPostForSlot(db, slot.surface, from, to)) continue;

    try {
      const brief = await collectEventBrief(slot.surface);
      const { value, usage } = await draftPost({
        surface: slot.surface,
        slot: slot.name,
        brief: `${slot.brief}\n\nСобытия логова за последнее время:\n${brief}`,
        now,
      });
      const post = await insertPost(db, {
        surface: slot.surface,
        kind: value.kind,
        pillar: slot.name,
        body: value.body,
        scheduledFor: at,
        meta: { rationale: value.rationale, imageIdea: value.imageIdea, slot: slot.name },
      });
      await logEvent(db, {
        kind: 'decision',
        surface: slot.surface,
        postId: post.id,
        summary: `черновик на слот «${slot.name}»`,
        detail: { rationale: value.rationale },
        costUsd: usage.costUsd,
      });
      created += 1;
    } catch (err) {
      logger.error({ err, slot: slot.name }, 'autopilot: draft failed');
      await logEvent(db, {
        kind: 'error',
        surface: slot.surface,
        summary: `черновик на слот «${slot.name}» не собрался`,
        detail: { err: String(err) },
      });
    }
  }
  return created;
}

/**
 * Пересмотр перед публикацией: система имеет право передумать, но обязана
 * сказать владельцу, почему.
 */
export async function recheckDue(telegram: Telegram, now = new Date()): Promise<number> {
  const cfg = autopilotConfig();
  const horizon = new Date(now.getTime() + cfg.recheckMinutes * 60_000);
  const posts = await findPostsNeedingRecheck(db, horizon);
  let changed = 0;

  for (const post of posts) {
    try {
      const chat = await recentChatDigest();
      const { value, usage } = await recheckPost({
        body: post.body,
        surface: post.surface,
        scheduledFor: post.scheduledFor,
        recentChat: chat,
        now,
      });

      await updatePost(db, post.id, {
        recheckVerdict: value.verdict,
        recheckReason: value.reason,
        recheckAt: now,
        ...(value.verdict === 'rewrite' && value.body ? { body: value.body } : {}),
        ...(value.verdict === 'postpone'
          ? {
              scheduledFor: new Date(post.scheduledFor.getTime() + 24 * 3600_000),
              status: 'draft' as const,
            }
          : {}),
        ...(value.verdict === 'drop' ? { status: 'killed' as const } : {}),
      });

      await logEvent(db, {
        kind: 'recheck',
        surface: post.surface,
        postId: post.id,
        summary: `пересмотр: ${value.verdict} — ${value.reason}`,
        costUsd: usage.costUsd,
      });

      // Молча передумать нельзя: любой исход кроме publish идёт владельцу.
      if (value.verdict !== 'publish') {
        const owner = cfg.ownerChatId;
        if (owner) {
          await telegram
            .sendMessage(
              owner,
              `🕯 Передумал по посту #${post.id} (${post.surface}): <b>${value.verdict}</b>\n${value.reason}`,
              { parse_mode: 'HTML' },
            )
            .catch(() => undefined);
        }
        changed += 1;
      }
    } catch (err) {
      logger.error({ err, postId: post.id }, 'autopilot: recheck failed');
      // Пересмотр упал — не блокируем публикацию, но помечаем, чтобы не крутиться.
      await updatePost(db, post.id, {
        recheckVerdict: 'publish',
        recheckReason: 'пересмотр не удался',
      });
    }
  }
  return changed;
}

/** Публикация всего, чему пришло время. */
export async function publishDue(telegram: Telegram, now = new Date()): Promise<number> {
  const posts = await findPostsDue(db, now);
  let published = 0;
  for (const post of posts) {
    if (post.recheckVerdict === 'drop' || post.recheckVerdict === 'postpone') continue;
    const result = await publishPost(telegram, post);
    if (result.published) published += 1;
  }
  return published;
}

/** Оценка находок разведки и превращение годных в черновики. */
export async function processFinds(now = new Date()): Promise<number> {
  const spend = await canSpend(db, now);
  if (!spend.ok) return 0;

  const finds = await pendingFinds(db, 10);
  let promoted = 0;

  for (const find of finds) {
    try {
      const raw = find.raw as { text?: string; sourceTitle?: string };
      const { value, usage } = await judgeFind({
        sourceTitle: raw.sourceTitle ?? 'источник',
        text: raw.text ?? '',
      });

      if (!value.relevant) {
        await updateFind(db, find.id, { verdict: 'rejected', score: value.score });
        await logEvent(db, {
          kind: 'decision',
          summary: `находка отклонена (${value.score})`,
          detail: { findId: find.id },
          costUsd: usage.costUsd,
        });
        continue;
      }

      // Годная находка идёт ближайшим свободным слотом группы: новости живут
      // недолго, ждать планового слота через три дня бессмысленно.
      const at = new Date(now.getTime() + 4 * 3600_000);
      const drafted = await draftPost({
        surface: 'group',
        slot: 'находка',
        brief: `Свежая находка из внешнего источника «${raw.sourceTitle ?? '—'}».
Угол подачи: ${value.angle ?? 'на твоё усмотрение'}.

Текст находки:
${(raw.text ?? '').slice(0, 2000)}`,
        now,
      });
      const post = await insertPost(db, {
        surface: 'group',
        kind: drafted.value.kind,
        pillar: 'находка',
        body: drafted.value.body,
        scheduledFor: at,
        findId: find.id,
        meta: { rationale: drafted.value.rationale, score: value.score },
      });
      await updateFind(db, find.id, {
        verdict: 'relevant',
        score: value.score,
        angle: value.angle ?? undefined,
        usedPostId: post.id,
      });
      await logEvent(db, {
        kind: 'decision',
        postId: post.id,
        summary: `находка принята (${value.score}) → черновик`,
        costUsd: usage.costUsd + drafted.usage.costUsd,
      });
      promoted += 1;
    } catch (err) {
      logger.error({ err, findId: find.id }, 'autopilot: find processing failed');
      await updateFind(db, find.id, { verdict: 'rejected' });
    }
  }
  return promoted;
}

/**
 * Запуск петли. Каждые 10 минут — быстрые шаги, раз в час — планирование,
 * раз в месяц — бизнес-разбор.
 */
export function startScheduler(telegram: Telegram): { stop: () => void } {
  const cfg = autopilotConfig();
  const tasks: ScheduledTask[] = [];

  const guard = (name: string, fn: () => Promise<unknown>) => async () => {
    try {
      await fn();
    } catch (err) {
      logger.error({ err, task: name }, 'autopilot: scheduled task failed');
      await logEvent(db, {
        kind: 'error',
        summary: `шаг «${name}» упал`,
        detail: { err: String(err) },
      }).catch(() => undefined);
    }
  };

  tasks.push(
    schedule(
      '*/10 * * * *',
      guard('tick', async () => {
        await sendDuePreviews(telegram);
        await recheckDue(telegram);
        await publishDue(telegram);
      }),
    ),
  );

  tasks.push(
    schedule(
      '7 * * * *',
      guard('plan', () => planSlots()),
    ),
  );
  tasks.push(
    schedule(
      '23 * * * *',
      guard('finds', () => processFinds()),
    ),
  );

  // Бизнес-разбор — первого числа в 10 утра.
  tasks.push(
    schedule(
      '0 10 1 * *',
      guard('business', async () => {
        const { runBusinessReview } = await import('./business');
        await runBusinessReview(telegram);
      }),
    ),
  );

  // Замер результатов вчерашних постов.
  tasks.push(
    schedule(
      '0 * * * *',
      guard('outcomes', async () => {
        const { measureOutcomes } = await import('./outcomes');
        await measureOutcomes(telegram);
      }),
    ),
  );

  // Дайджест затихших — первого числа, следом за бизнес-разбором.
  tasks.push(
    schedule(
      '30 10 1 * *',
      guard('dormant', async () => {
        const { dormantDigest } = await import('./moderation');
        await dormantDigest(telegram);
      }),
    ),
  );

  logger.info({ enabled: cfg.enabled, tasks: tasks.length }, 'autopilot scheduler started');

  return {
    stop: () => {
      for (const t of tasks) t.stop();
    },
  };
}
