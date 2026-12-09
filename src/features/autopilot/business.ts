import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

import type { Telegram } from 'telegraf';

import { logger } from '../../core/observability';
import { db } from '../../db/client';

import { businessReview } from './brain/tasks';
import { autopilotConfig } from './config';
import { canSpend } from './guards';
import { logEvent } from './repo';

const PLAN_PATH = join(__dirname, '..', '..', '..', 'docs', 'business-plan.md');

/**
 * Бизнес-стратег.
 *
 * Считает факты запросами и отдаёт их модели. Ни одной цифры «на глаз»: если
 * данных нет, в брифе так и написано, и модель обязана это признать, а не
 * досочинить. Оплата остаётся ровно двумя способами — Stars и СБП.
 */

async function count(
  table: string,
  build?: (q: ReturnType<typeof db>) => unknown,
): Promise<number> {
  try {
    const q = db(table);
    if (build) build(q);
    const rows = (await (
      q as unknown as { count: (c: string) => Promise<{ count: string }[]> }
    ).count('id as count')) as { count: string }[];
    return Number(rows[0]?.count ?? 0);
  } catch (err) {
    logger.debug({ err, table }, 'business metrics: table unavailable');
    return -1;
  }
}

/** Собирает метрики логова. -1 означает «данных нет», и так и уезжает в промпт. */
export async function collectMetrics(now = new Date()): Promise<string> {
  const monthAgo = new Date(now.getTime() - 30 * 24 * 3600_000);
  const weekAgo = new Date(now.getTime() - 7 * 24 * 3600_000);
  const lines: string[] = [];

  const fmt = (label: string, value: number, note = ''): string =>
    value < 0 ? `${label}: данных нет (таблица недоступна)` : `${label}: ${value}${note}`;

  lines.push(fmt('Всего пользователей в базе', await count('users')));
  lines.push(
    fmt(
      'Новых пользователей за 30 дней',
      await count('users', (q) => q.where('created_at', '>=', monthAgo)),
    ),
  );
  lines.push(
    fmt(
      'Платежей за 30 дней',
      await count('payment_tracking', (q) => q.where('created_at', '>=', monthAgo)),
    ),
  );
  lines.push(
    fmt('Активных подписок', await count('subscriptions', (q) => q.where('status', 'active'))),
  );
  lines.push(
    fmt(
      'Сообщений в чате за 7 дней',
      await count('chat_log', (q) => q.where('sent_at', '>=', weekAgo)),
    ),
  );
  lines.push(
    fmt(
      'Сообщений в чате за 30 дней',
      await count('chat_log', (q) => q.where('sent_at', '>=', monthAgo)),
    ),
  );
  lines.push(
    fmt('Рейдов за 30 дней', await count('raids', (q) => q.where('created_at', '>=', monthAgo))),
  );

  // Отдача автопилота — единственный блок, который считается точно всегда.
  try {
    const rows = (await db('autopilot_posts as p')
      .join('autopilot_outcomes as o', 'o.post_id', 'p.id')
      .where('p.posted_at', '>=', monthAgo)
      .select('p.surface', 'p.kind', 'o.reactions', 'o.replies')) as {
      surface: string;
      kind: string;
      reactions: number;
      replies: number;
    }[];
    if (rows.length) {
      const avgR = rows.reduce((s, r) => s + r.reactions, 0) / rows.length;
      const avgA = rows.reduce((s, r) => s + r.replies, 0) / rows.length;
      lines.push(
        `Постов автопилота за 30 дней: ${rows.length}, средние реакции ${avgR.toFixed(1)}, средние ответы ${avgA.toFixed(1)}`,
      );
    } else {
      lines.push('Постов автопилота с замером за 30 дней: 0');
    }
  } catch {
    lines.push('Отдача автопилота: данных нет');
  }

  lines.push(
    '',
    'Историческая динамика группы (из разбора выгрузки, 234 123 сообщения):',
    'пик май 2023 — 21 906 сообщений в месяц; 2024 — около 5 700; 2025 — около 3 600;',
    'июль 2026 — 497. Падение от пика примерно 96%. Ядро участников осталось.',
    '',
    'Цены на сентябрь 2026: обычная подписка 2000 звёзд для новых, 1000 для старых;',
    'расширенная 4800 для новых, 2400 для старых. Старый архив месяца — $15.',
    'Способы оплаты: только Telegram Stars и перевод по СБП (ручное подтверждение).',
  );

  return lines.join('\n');
}

export async function runBusinessReview(telegram: Telegram, now = new Date()): Promise<boolean> {
  const spend = await canSpend(db, now);
  if (!spend.ok) return false;

  const metrics = await collectMetrics(now);
  let previousPlan: string | null = null;
  try {
    previousPlan = readFileSync(PLAN_PATH, 'utf8');
  } catch {
    /* первого плана ещё нет */
  }

  const { value, usage } = await businessReview({ metrics, previousPlan, now });

  try {
    writeFileSync(PLAN_PATH, value.planMarkdown, 'utf8');
  } catch (err) {
    logger.error({ err }, 'business plan write failed');
  }

  await logEvent(db, {
    kind: 'decision',
    summary: 'бизнес-разбор месяца',
    detail: { blockers: value.blockers, actions: value.actions.map((a) => a.title) },
    costUsd: usage.costUsd,
  });

  const owner = autopilotConfig().ownerChatId;
  if (owner) {
    const human = value.actions.filter((a) => a.owner === 'human');
    const system = value.actions.filter((a) => a.owner === 'system');
    const text = [
      '📊 <b>Разбор месяца</b>',
      '',
      value.situation,
      '',
      '<b>Что мешает:</b>',
      ...value.blockers.map((b) => `• ${b}`),
      '',
      human.length ? '<b>На тебе:</b>' : '<b>На тебе:</b> ничего',
      ...human.map((a) => `• ${a.title} — ${a.why}\n  <i>проверка: ${a.metric}</i>`),
      '',
      system.length ? '<b>Беру на себя:</b>' : '',
      ...system.map((a) => `• ${a.title}`),
      '',
      '<i>План целиком — docs/business-plan.md</i>',
    ]
      .filter(Boolean)
      .join('\n');
    await telegram.sendMessage(owner, text, { parse_mode: 'HTML' }).catch((err) => {
      logger.error({ err }, 'business review delivery failed');
    });
  }

  return true;
}
