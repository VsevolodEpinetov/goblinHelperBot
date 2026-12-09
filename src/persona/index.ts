import 'dotenv/config';

import { Api, TelegramClient } from 'telegram';
import { NewMessage, type NewMessageEvent } from 'telegram/events';
import { StringSession } from 'telegram/sessions';

import { featureConfig } from '../core/config';
import { logger } from '../core/observability';
import { db } from '../db/client';
import { draftReply } from '../features/autopilot/brain/tasks';
import { autopilotConfig } from '../features/autopilot/config';
import { threadContext } from '../features/autopilot/context';
import { canChat } from '../features/autopilot/guards';
import { logEvent, rememberPersonaFact } from '../features/autopilot/repo';

import {
  PresenceModel,
  interLineDelayMs,
  noticeDelayMs,
  roughen,
  sleep,
  typingDurationMs,
} from './humanize';

/**
 * Персона — голос Гоблина Шефа в группе.
 *
 * Это userbot: бейдж «bot» в Telegram сделал бы имитацию живого человека
 * бессмысленной. Отсюда жёсткая граница ответственности: персона ТОЛЬКО
 * разговаривает. Деньги, доступы, инвайты, объявления и всё, на чём держится
 * логово, идут через обычного бота на Bot API. Потеря этого аккаунта обидна,
 * но бизнес не ломает.
 *
 * В этом файле намеренно нет ни одной операции с платежами и доступами —
 * это проверяется тестом `persona.boundaries.test.ts`.
 */

const HOUR_MS = 3600_000;

class ReplyBudget {
  private readonly stamps: number[] = [];

  record(now = Date.now()): void {
    this.stamps.push(now);
    const dayAgo = now - 24 * HOUR_MS;
    while (this.stamps.length && (this.stamps[0] ?? 0) < dayAgo) this.stamps.shift();
  }

  counters(now = Date.now()): { repliesLastHour: number; repliesToday: number } {
    const hourAgo = now - HOUR_MS;
    return {
      repliesLastHour: this.stamps.filter((s) => s >= hourAgo).length,
      repliesToday: this.stamps.length,
    };
  }
}

export async function createPersonaClient(): Promise<TelegramClient> {
  const cfg = autopilotConfig();
  const { apiId, apiHash, session } = cfg.persona;
  if (!apiId || !apiHash || !session) {
    throw new Error(
      'persona: TELEGRAM_API_ID, TELEGRAM_API_HASH и PERSONA_SESSION обязательны — сначала прогони npm run mtproto:login persona',
    );
  }
  const client = new TelegramClient(new StringSession(session), apiId, apiHash, {
    connectionRetries: 5,
  });
  await client.connect();
  return client;
}

export async function runPersona(): Promise<void> {
  const cfg = autopilotConfig();
  const fc = featureConfig();
  if (!cfg.persona.enabled) {
    logger.info('persona: disabled (PERSONA_ENABLED=false)');
    return;
  }
  const groupId = fc.mainGroupId;
  if (!groupId) throw new Error('persona: MAIN_GROUP_ID не задан — слушать нечего');

  const client = await createPersonaClient();
  const me = await client.getMe();
  const myId = String((me as { id?: { toString(): string } }).id ?? '');
  const username = (me as { username?: string }).username ?? '';
  logger.info({ username }, 'persona online');

  const budget = new ReplyBudget();
  const presence = new PresenceModel();

  client.addEventHandler(async (event: NewMessageEvent) => {
    try {
      await handleMessage({ client, event, groupId, myId, username, budget, presence });
    } catch (err) {
      logger.error({ err }, 'persona: message handling failed');
    }
  }, new NewMessage({}));

  await new Promise(() => {
    /* работаем до сигнала */
  });
}

/**
 * Реакции — самый дешёвый признак живого присутствия. Ставим редко и только
 * те эмодзи, которыми группа реально пользуется (топ из корпуса), иначе
 * экзотическая реакция сама по себе выглядит чужой.
 */
const REACTION_POOL = ['👍', '😁', '🔥', '❤', '🤣', '💯'] as const;
const REACTION_CHANCE = 0.08;

async function maybeReact(
  client: TelegramClient,
  event: NewMessageEvent,
  text: string,
): Promise<void> {
  if (Math.random() > REACTION_CHANCE) return;
  // Короткие реплики и служебный шум реакции не заслуживают.
  if (text.length < 25) return;

  // Смех в этой группе ценится наравне с одобрением: 😁+🤣 почти догоняют 👍.
  const funny = /\)\)|ахах|хаха|ржу|😁|🤣/i.test(text);
  const pool = funny ? (['😁', '🤣', '👍'] as const) : REACTION_POOL;
  const emoticon = pool[Math.floor(Math.random() * pool.length)] ?? '👍';

  try {
    // Пауза перед реакцией: мгновенная реакция на каждое сообщение — автомат.
    await sleep(5_000 + Math.random() * 60_000);
    await client.invoke(
      new Api.messages.SendReaction({
        peer: await client.getInputEntity(event.chatId!),
        msgId: Number(event.message.id),
        reaction: [new Api.ReactionEmoji({ emoticon })],
      }),
    );
    await logEvent(db, {
      kind: 'decision',
      surface: 'group',
      summary: `персона поставила реакцию ${emoticon}`,
    });
  } catch (err) {
    logger.debug({ err }, 'persona: reaction failed');
  }
}

interface HandleDeps {
  client: TelegramClient;
  event: NewMessageEvent;
  groupId: string;
  myId: string;
  username: string;
  budget: ReplyBudget;
  presence: PresenceModel;
}

async function handleMessage(deps: HandleDeps): Promise<void> {
  const { client, event, groupId, myId, username, budget, presence } = deps;
  const message = event.message;
  const text = message?.message ?? '';
  if (!text) return;

  const chatId = String(event.chatId ?? '');
  // Персона живёт ровно в одной группе. Личку не обрабатываем вовсе: рассылка
  // незнакомцам — главный способ потерять аккаунт.
  // MTProto и Bot API записывают id супергрупп по-разному (-100xxx против xxx),
  // поэтому сравниваем по «голому» числу.
  const bare = (id: string): string => id.replace(/^-100/, '').replace(/^-/, '');
  if (!chatId || bare(chatId) !== bare(groupId)) return;

  const senderId = String(message.senderId ?? '');
  if (senderId === myId) return;

  const mentioned =
    (username && text.toLowerCase().includes(`@${username.toLowerCase()}`)) ||
    /\bшеф\b|\bбосс\b|главгоблин/i.test(text);
  const isReplyToMe = Boolean(
    message.replyTo &&
    String((message.replyTo as { replyToMsgId?: number }).replyToMsgId ?? '') &&
    mentioned,
  );

  const trigger: 'mention' | 'unanswered' | 'revive' =
    mentioned || isReplyToMe ? 'mention' : 'unanswered';

  // Разговор мимо персоны она в основном не трогает: в правилах логова прямо
  // написано, что отвечают другие гоблины. Но поставить реакцию — дёшево и
  // очень живо: так владелец и вёл себя раньше (1588 реакций против считанных
  // сообщений с личного аккаунта).
  if (trigger !== 'mention' && Math.random() > 0.06) {
    await maybeReact(client, event, text);
    return;
  }

  const guard = await canChat(db, budget.counters());
  if (!guard.ok) return;

  if (presence.isAway()) {
    await logEvent(db, {
      kind: 'decision',
      surface: 'group',
      summary: 'персона «отошла», не отвечает',
    });
    return;
  }

  const thread = await threadContext(groupId, Number(message.id), 12);
  const { value, usage } = await draftReply({
    thread: thread || `${senderId}: ${text}`,
    trigger,
    now: new Date(),
  });

  await logEvent(db, {
    kind: 'decision',
    surface: 'group',
    summary: value.shouldReply ? `персона отвечает: ${value.why}` : `персона молчит: ${value.why}`,
    costUsd: usage.costUsd,
  });

  if (!value.shouldReply || !value.lines.length) return;

  await sleep(noticeDelayMs(trigger));

  const peer = await client.getInputEntity(event.chatId!);
  const lines = value.lines.slice(0, 6).map(roughen).filter(Boolean);

  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i];
    if (!line) continue;
    const typing = typingDurationMs(line);
    // Индикатор набора держим всё время «печати»: Telegram гасит его через
    // ~5 секунд, поэтому его надо продлевать, а не поставить один раз.
    const until = Date.now() + typing;
    while (Date.now() < until) {
      await client
        .invoke(new Api.messages.SetTyping({ peer, action: new Api.SendMessageTypingAction() }))
        .catch(() => undefined);
      await sleep(Math.min(4_500, until - Date.now()));
    }

    await client.sendMessage(peer, {
      message: line,
      // Реплаем отвечаем только на первую реплику серии и только когда позвали:
      // человек не цитирует каждое своё сообщение.
      ...(i === 0 && trigger === 'mention' ? { replyTo: Number(message.id) } : {}),
    });
    budget.record();

    if (i < lines.length - 1) await sleep(interLineDelayMs());
  }

  // Что сказала — то и помнит: без этого персона через неделю противоречит себе.
  await rememberPersonaFact(db, 'сказал в чате', lines.join(' / ').slice(0, 300)).catch(
    () => undefined,
  );
}

if (require.main === module) {
  runPersona().catch((err) => {
    logger.fatal({ err }, 'persona failed');
    process.exit(1);
  });
}
