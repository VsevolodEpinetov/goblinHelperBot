import { db } from '../db/client';
import { escapeHtml } from '../shared/format';

import { currentPeriod, periodTitle, readFreshReleases, readGoblin } from './data';
import { sendDigest } from './effects';

/**
 * Недельная сводка: что приехало в текущий месяц за семь дней.
 *
 *   node dist/web/weekly-digest.js            — показать, кому и что уйдёт
 *   node dist/web/weekly-digest.js --go       — отправить
 *   node dist/web/weekly-digest.js --go --only 91430770
 *
 * Запускается раз в неделю из cron на сервере. Пустую неделю не шлёт вовсе:
 * письмо «ничего не случилось» учит людей не открывать письма.
 * Повторный запуск в ту же неделю ничего не дублирует — неделя отправки
 * записывается каждому получателю (P75). Отписка — в профиле мини-апки (P74).
 */

const FRESH_DAYS = 7;
const PAUSE_MS = 60; // ниже лимита Bot API в 30 сообщений в секунду

export function isoWeek(date: Date): string {
  const day = new Date(Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), date.getUTCDate()));
  const weekday = day.getUTCDay() || 7;
  day.setUTCDate(day.getUTCDate() + 4 - weekday);
  const yearStart = new Date(Date.UTC(day.getUTCFullYear(), 0, 1));
  const week = Math.ceil(((day.getTime() - yearStart.getTime()) / 86_400_000 + 1) / 7);
  return `${day.getUTCFullYear()}-W${String(week).padStart(2, '0')}`;
}

export function digestText(input: {
  monthTitle: string;
  studios: string[];
  models: number;
  paidCurrent: boolean;
}): string {
  const shown = input.studios.slice(0, 6).map((studio) => `<b>${escapeHtml(studio)}</b>`);
  const more =
    input.studios.length > shown.length ? ` и ещё ${input.studios.length - shown.length}` : '';
  const lines = [
    `🗃 <b>Неделя в логове · ${escapeHtml(input.monthTitle)}</b>`,
    '',
    `На склад приехало: ${shown.join(', ')}${more}.`,
    input.models > 0 ? `Всего моделей за неделю: ${input.models}.` : '',
    '',
    input.paidCurrent
      ? 'Всё это уже лежит в твоём канале месяца.'
      : `${input.monthTitle} у тебя ещё не взят. Загляни — посмотри, что внутри.`,
    '',
    '<i>Не нужны такие письма — выключи в профиле логова.</i>',
  ];
  return lines.filter((line, index, all) => !(line === '' && all[index - 1] === '')).join('\n');
}

async function main(): Promise<void> {
  const go = process.argv.includes('--go');
  const onlyIndex = process.argv.indexOf('--only');
  const only = onlyIndex >= 0 ? Number(process.argv[onlyIndex + 1]) : null;
  const appUrl = process.env.WEB_APP_URL;
  if (go && !appUrl) throw new Error('WEB_APP_URL не задан — кнопке некуда вести');

  const period = currentPeriod();
  const fresh = await readFreshReleases({
    period,
    since: new Date(Date.now() - FRESH_DAYS * 86_400_000),
  });
  if (fresh.studios.length === 0) {
    console.log('за неделю релизов нет — сводку не шлём');
    return;
  }

  const week = isoWeek(new Date());
  const candidates: Array<{ id: number | string }> = await db('users')
    .leftJoin('notification_prefs', 'notification_prefs.user_id', 'users.id')
    .where((query) =>
      query
        .whereNull('notification_prefs.user_id')
        .orWhere('notification_prefs.weekly_digest', true),
    )
    .where((query) =>
      query
        .whereNull('notification_prefs.last_digest_week')
        .orWhereNot('notification_prefs.last_digest_week', week),
    )
    .modify((query) => {
      if (only) query.where('users.id', only);
    })
    .select('users.id');

  let sent = 0;
  let failed = 0;
  let skipped = 0;
  for (const candidate of candidates) {
    const userId = Number(candidate.id);
    const goblin = await readGoblin(userId);
    if (!goblin.approved) {
      skipped += 1;
      continue;
    }
    const text = digestText({
      monthTitle: periodTitle(period),
      studios: fresh.studios,
      models: fresh.models,
      paidCurrent: goblin.paidCurrent,
    });
    if (!go) {
      console.log(`— ${userId} (${goblin.paidCurrent ? 'взял месяц' : 'не взял'}):\n${text}\n`);
      sent += 1;
      continue;
    }
    if (await sendDigest({ userId, text, appUrl: appUrl as string })) {
      await db('notification_prefs')
        .insert({ user_id: userId, last_digest_week: week })
        .onConflict('user_id')
        .merge({ last_digest_week: week, updated_at: db.fn.now() });
      sent += 1;
    } else {
      failed += 1;
    }
    await new Promise((resolve) => setTimeout(resolve, PAUSE_MS));
  }
  console.log(
    `${go ? 'отправлено' : 'ушло бы'}: ${sent}, не доставлено: ${failed}, не свои: ${skipped}, неделя ${week}`,
  );
}

if (require.main === module) {
  main()
    .then(() => db.destroy())
    .catch(async (err: unknown) => {
      console.error(err instanceof Error ? err.message : err);
      await db.destroy();
      process.exit(1);
    });
}
