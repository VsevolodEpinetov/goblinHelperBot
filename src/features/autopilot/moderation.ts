import type { Telegraf, Telegram } from 'telegraf';

import { featureConfig } from '../../core/config';
import { logger } from '../../core/observability';
import { db } from '../../db/client';

import { draftPost } from './brain/tasks';
import { autopilotConfig } from './config';
import { canSpend } from './guards';
import { logEvent } from './repo';

/**
 * Этап 8 — встреча новичков, спам-фильтр и присмотр за затихшими.
 *
 * Всё здесь идёт через Bot API, а не через персону: приветствие и модерация —
 * это функции админа, а не собеседника, и терять их вместе с userbot-аккаунтом
 * нельзя.
 *
 * Принцип по спаму: бот НЕ удаляет и НЕ банит сам — он только зовёт совет.
 * Удаление здесь стояло и его сняли по факту: с 23.09 по 05.11.2026 фильтр
 * убрал 13 сообщений, и все 13 оказались живыми людьми со ссылками на
 * myminifactory, кикстартеры и магазины — то есть ровно тем, ради чего логово
 * и существует. Трижды под нож попал админ. Цена ложного удаления в закрытом
 * клубе выше цены лишнего доклада старейшинам, поэтому решение — за человеком.
 */

const NEWBIE_MESSAGE_THRESHOLD = 3;
const DORMANT_DAYS = 60;

/** Приветствие из корпуса — им хозяин встречал новичков сам. */
const WELCOME_FALLBACK = (mention: string): string =>
  `${mention}

Добро пожаловать в логово, друг! Расскажи о себе :)
Во что играешь, что печатаешь, на чем печатаешь?
Для себя или на продажу?`;

/** Пауза перед приветствием: мгновенная реакция на вход выдаёт автомат. */
function welcomeDelayMs(): number {
  return 40_000 + Math.random() * 200_000;
}

export function registerModeration(bot: Telegraf): void {
  const fc = featureConfig();

  // ---- встреча новичков ----
  bot.on('new_chat_members', async (ctx, next) => {
    if (!fc.mainGroupId || String(ctx.chat?.id) !== fc.mainGroupId) return next();
    const members = (
      ctx.message as {
        new_chat_members?: {
          id: number;
          first_name?: string;
          username?: string;
          is_bot?: boolean;
        }[];
      }
    ).new_chat_members;
    if (!members?.length) return next();

    for (const m of members) {
      if (m.is_bot) continue;
      const mention = m.username ? `@${m.username}` : (m.first_name ?? 'гоблин');
      setTimeout(() => {
        void greet(ctx.telegram, fc.mainGroupId as string, mention).catch((err) =>
          logger.error({ err }, 'autopilot: welcome failed'),
        );
      }, welcomeDelayMs());
    }
    return next();
  });

  // ---- спам-фильтр на первые сообщения ----
  bot.on('message', async (ctx, next) => {
    if (!fc.mainGroupId || String(ctx.chat?.id) !== fc.mainGroupId) return next();
    const msg = ctx.message as {
      message_id: number;
      message_thread_id?: number;
      text?: string;
      caption?: string;
      from?: { id: number; username?: string; first_name?: string };
      forward_origin?: unknown;
    };
    const from = msg.from;
    if (!from) return next();

    const text = msg.text ?? msg.caption ?? '';
    const verdict = await judgeNewbieSpam(from.id, text, Boolean(msg.forward_origin));
    if (!verdict) return next();

    const who = from.username ? `@${from.username}` : (from.first_name ?? String(from.id));
    await logEvent(db, {
      kind: 'decision',
      surface: 'group',
      summary: `замечено подозрительное сообщение новичка ${who}: ${verdict}`,
      detail: { userId: from.id, reason: verdict, text: text.slice(0, 300) },
    });

    const council = fc.adminNotificationsChat;
    if (council) {
      const link = messageLink(ctx.chat.id, msg.message_id, msg.message_thread_id);
      await ctx.telegram
        .sendMessage(council, councilAlert(who, verdict, text, link), { parse_mode: 'HTML' })
        // Доклад — единственное действие фильтра. Если он не ушёл, сигнал
        // потерян целиком, и это тот случай, когда надо знать.
        .catch((err) => logger.warn({ err }, 'autopilot: spam alert to council failed'));
    }
    // Сообщение остаётся в чате, поэтому цепочку не обрываем: за нами ещё
    // могут стоять обработчики, которым это сообщение адресовано.
    return next();
  });
}

function escapeHtml(s: string): string {
  return s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

/**
 * Ссылка на сообщение закрытой супергруппы: `t.me/c/<id без -100>/…`.
 *
 * В форуме нужен и id темы, иначе Telegram открывает General вместо ветки, где
 * сообщение лежит.
 */
export function messageLink(chatId: number | string, messageId: number, topicId?: number): string {
  const internal = String(chatId).replace(/^-100/, '');
  const tail = topicId ? `${topicId}/${messageId}` : `${messageId}`;
  return `https://t.me/c/${internal}/${tail}`;
}

/**
 * Доклад совету. Регистр — staff: гоблин отчитывается хозяйским рукам и не
 * решает за них. Главное в тексте — что сообщение НЕ тронуто и где оно лежит:
 * старейшина должен открыть его и решить сам.
 *
 * Имя экранируем вместе с текстом: `first_name` с «<» ломает parse_mode HTML, а
 * с ним — единственное действие фильтра.
 */
export function councilAlert(who: string, reason: string, text: string, link: string): string {
  return [
    `👁‍🗨 Косо смотрю на ${escapeHtml(who)} — <i>${escapeHtml(reason)}</i>.`,
    'Сообщение не трогал, оно на месте.',
    '',
    `<code>${escapeHtml(text.slice(0, 500))}</code>`,
    '',
    `<a href="${link}">Глянуть в логове</a>. Снимать или нет — воля совета.`,
  ].join('\n');
}

/**
 * Эвристика по первым сообщениям нового участника. Возвращает причину или null.
 *
 * ВНИМАНИЕ — «новичок» тут определяется по числу строк в `chat_log`, а тот
 * живёт 14 дней (`pruneChatLog`) и пишет только текст, без подписей к фото.
 * То есть метрика на самом деле означает «мало писал за две недели»: в
 * затихшей группе под неё попадают и старожилы, и именно поэтому фильтр
 * раньше снимал ссылки у своих. Пока он ничего не удаляет, цена этому —
 * лишний доклад совету. Вернёте удаление — сначала меняйте метрику на
 * устойчивую (роли из `user_roles` + `users.created_at`).
 */
export async function judgeNewbieSpam(
  userId: number,
  text: string,
  forwarded: boolean,
): Promise<string | null> {
  const seen = (await db('chat_log')
    .where('from_id', userId)
    .count<{ count: string }[]>('id as count')) as { count: string }[];
  const messages = Number(seen[0]?.count ?? 0);
  if (messages > NEWBIE_MESSAGE_THRESHOLD) return null;
  return spamReason(text, forwarded);
}

/**
 * Чистая эвристика без обращения к БД — её и покрываем тестами.
 *
 * Намеренно узкая: ловит классику первого спам-сообщения и не трогает
 * нормальную речь. Ложное срабатывание на живом новичке дороже пропуска —
 * пропущенный спам снимут руками, а обиженный новичок уйдёт.
 */
export function spamReason(text: string, forwarded: boolean): string | null {
  if (/(https?:\/\/|t\.me\/|@[a-z0-9_]{5,})/i.test(text) && !/t\.me\/c\//i.test(text)) {
    return 'ссылка или приглашение в первых сообщениях';
  }
  if (forwarded) return 'пересылка в первых сообщениях';
  if (/(заработок|крипт|инвестиц|казино|ставк|трейдинг|раскрут|подписчик)/i.test(text)) {
    return 'типичная спам-лексика';
  }
  return null;
}

async function greet(telegram: Telegram, chatId: string, mention: string): Promise<void> {
  let body = WELCOME_FALLBACK(mention);

  // Приветствие лучше не повторять дословно каждому: одинаковый текст под
  // каждым входом читается как автоответчик. Если мозг доступен — просим
  // вариацию, если нет — шлём проверенный шаблон из корпуса.
  const cfg = autopilotConfig();
  if (cfg.enabled && cfg.anthropicApiKey && (await canSpend(db)).ok) {
    try {
      const { value, usage } = await draftPost({
        surface: 'group',
        slot: 'приветствие новичка',
        brief: `В логово зашёл новый гоблин ${mention}. Поздоровайся коротко и по-свойски,
как ты это делал раньше, и спроси о нём: во что играет, что печатает, на чём печатает,
для себя или на продажу. Обязательно упомяни его как ${mention} в первой строке.
Две-четыре строки, без списков и без объявленческого регистра.`,
        now: new Date(),
      });
      if (value.body.includes(mention)) body = value.body;
      await logEvent(db, {
        kind: 'decision',
        surface: 'group',
        summary: `приветствие новичка ${mention}`,
        costUsd: usage.costUsd,
      });
    } catch (err) {
      logger.warn({ err }, 'autopilot: welcome generation failed, using template');
    }
  }

  await telegram.sendMessage(chatId, body);
}

/**
 * Затихшие участники. Намеренно НЕ пишем им в личку: массовая рассылка «мы по
 * тебе скучаем» — и спам, и повод для жалоб. Вместо этого раз в месяц кладём
 * владельцу список: кому написать — решает человек.
 */
export async function dormantDigest(telegram: Telegram, now = new Date()): Promise<number> {
  const cfg = autopilotConfig();
  const owner = cfg.ownerChatId ?? featureConfig().adminNotificationsChat;
  if (!owner) return 0;

  const cutoff = new Date(now.getTime() - DORMANT_DAYS * 24 * 3600_000);
  const rows = (await db('chat_log')
    .select('from_id', 'from_name')
    .max('sent_at as last_seen')
    .groupBy('from_id', 'from_name')
    .having(db.raw('max(sent_at) < ?', [cutoff]))
    .orderBy('last_seen', 'desc')
    .limit(25)) as { from_id: string; from_name: string | null; last_seen: Date }[];

  if (!rows.length) return 0;

  const list = rows
    .map(
      (r) =>
        `• ${r.from_name ?? r.from_id} — молчит с ${new Date(r.last_seen).toISOString().slice(0, 10)}`,
    )
    .join('\n');
  await telegram
    .sendMessage(
      owner,
      `🕯 Затихли больше ${DORMANT_DAYS} дней:\n\n${list}\n\nВ личку им не писал — это твой ход.`,
    )
    .catch(() => undefined);

  await logEvent(db, { kind: 'decision', summary: `дайджест затихших: ${rows.length}` });
  return rows.length;
}
