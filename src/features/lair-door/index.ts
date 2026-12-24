import { Markup, type Context, type MiddlewareFn, type Scenes, type Telegraf } from 'telegraf';

import { editOrReply } from '../../core/nav';
import { isApprovedMember, isStaff } from '../../shared/user-status';
import { isKsDelegate } from '../kickstarters/constants';
import { isPollsDelegate } from '../polls/constants';

/**
 * Обычные гоблины живут в мини-апке: старые экраны бота для них закрыты, на их месте
 * сообщение с кнопкой на нужный раздел. Совет и его помощники (опросы, кикстартеры)
 * работают в боте по-прежнему.
 *
 * В боте остаётся то, для чего нужен чат: скрин перевода по СБП, сборка рейда, гостинец,
 * ключи после оплаты. Туда мини-апка ведёт сама ссылкой `?start=…`.
 */

interface Destination {
  /** Раздел мини-апки, см. land() в web-public/app.js. */
  go: string;
  text: string;
  button: string;
}

const HOME: Destination = {
  go: 'shelf',
  text: '🔥 Логово теперь открывается прямо в телеге: архивы, коллекции, кикстартеры, рейды и профиль. Жми кнопку, гоблин.',
  button: 'Открыть логово',
};
const MONTH: Destination = {
  go: 'month',
  text: '🪙 Архивы теперь берут в логове. Жми, открою сразу текущий месяц.',
  button: 'Открыть архив',
};
const OLD_MONTHS: Destination = {
  go: 'shelf',
  text: '📚 Древности переехали в логово, на ту же полку, что и свежие архивы.',
  button: 'Открыть полку',
};
const KEYS: Destination = {
  go: 'shelf',
  text: '🔑 Ключи теперь в логове: открой свой месяц и жми «Войти в канал».',
  button: 'Открыть логово',
};
const PROFILE: Destination = {
  go: 'sheet',
  text: '👤 Ранг, трофеи и доска почёта теперь в логове.',
  button: 'Открыть профиль',
};
const KICKSTARTERS: Destination = {
  go: 'kickstarters',
  text: '🎯 Кикстартеры теперь в логове, и твои, и те, что ещё можно выкупить.',
  button: 'Открыть кикстартеры',
};
const RAIDS: Destination = {
  go: 'raids',
  text: '⚔️ Рейды теперь собираются в логове.',
  button: 'Открыть рейды',
};
const UNKNOWN: Destination = {
  go: 'shelf',
  text: '🌑 Болтать не обучен. Всё, что есть в логове, за кнопкой ниже. Что-то сломалось или нужна помощь, пиши @glavgoblin.',
  button: 'Открыть логово',
};

const COMMANDS: Readonly<Record<string, Destination>> = {
  buy: MONTH,
  joinlink: KEYS,
  profile: PROFILE,
  leaderboard: PROFILE,
  kickstarters: KICKSTARTERS,
  mykickstarters: KICKSTARTERS,
  raids: RAIDS,
  myraids: RAIDS,
  raidinfo: RAIDS,
};

/** Кнопки старых меню. Кнопок оплаты и рейда в группе здесь нет: они делают дело, а не водят по экранам. */
const CALLBACKS: Readonly<Record<string, Destination>> = {
  onHome: HOME,
  subOpen: MONTH,
  subOldList: OLD_MONTHS,
  subOldMonth: OLD_MONTHS,
  inviteMenu: KEYS,
  invitePage: KEYS,
  profile: PROFILE,
  leaders: PROFILE,
  ksList: KICKSTARTERS,
  ksMine: KICKSTARTERS,
  ksSearch: KICKSTARTERS,
  ksView: KICKSTARTERS,
  raidList: RAIDS,
  raidMine: RAIDS,
};

export function livesInMiniApp(roles: readonly string[]): boolean {
  return (
    Boolean(process.env.WEB_APP_URL) &&
    isApprovedMember(roles) &&
    !isStaff(roles) &&
    !isPollsDelegate(roles) &&
    !isKsDelegate(roles)
  );
}

export function lairKeyboard(ctx: Context, input: { go: string; button: string }) {
  // Кнопку web_app телеграм принимает только в личке; в группе её место занимает ссылка.
  if (ctx.chat?.type === 'private') {
    const url = new URL(process.env.WEB_APP_URL ?? '');
    url.searchParams.set('go', input.go);
    return Markup.inlineKeyboard([[Markup.button.webApp(input.button, url.toString())]]);
  }
  return Markup.inlineKeyboard([
    [
      Markup.button.url(
        input.button,
        `https://t.me/${ctx.botInfo.username}?startapp=${encodeURIComponent(input.go)}`,
      ),
    ],
  ]);
}

export async function sendToLair(ctx: Context, destination: Destination = HOME): Promise<void> {
  await editOrReply(ctx, destination.text, lairKeyboard(ctx, destination));
}

/** Карточка из группы: рейд или кикстартер, открытый сразу на нужном месте. */
export async function sendToCard(ctx: Context, kind: 'raid' | 'ks', id: number): Promise<void> {
  await sendToLair(ctx, { ...(kind === 'raid' ? RAIDS : KICKSTARTERS), go: `${kind}_${id}` });
}

const commandOf = (text: string): string | null =>
  /^\/([a-z_]+)(?:@\w+)?(?:\s|$)/i.exec(text)?.[1]?.toLowerCase() ?? null;

const callbackOf = (data: string): { action: string; id: number | null } => {
  const [action = '', rest = ''] = data.split('|', 2);
  const id = /"id":(\d+)/.exec(rest)?.[1];
  return { action, id: id ? Number(id) : null };
};

/** Ставится после сцен и до меню: сцене ответ нужнее, а меню сюда дойти не должно. */
export function movedMiddleware(): MiddlewareFn<Context> {
  return async (ctx, next) => {
    if (!livesInMiniApp(ctx.state.roles ?? [])) return next();

    if (ctx.callbackQuery && 'data' in ctx.callbackQuery) {
      const { action, id } = callbackOf(ctx.callbackQuery.data);
      const destination = Object.hasOwn(CALLBACKS, action) ? CALLBACKS[action] : undefined;
      if (!destination) return next();
      const scene = (ctx as unknown as Partial<Scenes.SceneContext>).scene;
      if (scene?.current) await scene.leave();
      await ctx.answerCbQuery().catch(() => undefined);
      if (action === 'ksView' && id) return sendToCard(ctx, 'ks', id);
      return sendToLair(ctx, destination);
    }

    if (ctx.message && 'text' in ctx.message) {
      const command = commandOf(ctx.message.text);
      const destination =
        command && Object.hasOwn(COMMANDS, command) ? COMMANDS[command] : undefined;
      if (destination) return sendToLair(ctx, destination);
    }
    return next();
  };
}

/** Регистрируется последней: сюда доходит только то, на что бот иначе промолчал бы. */
export function register(bot: Telegraf): void {
  bot.on('text', async (ctx, next) => {
    const inScene = Boolean((ctx as unknown as Partial<Scenes.SceneContext>).scene?.current);
    if (ctx.chat.type !== 'private' || inScene || !livesInMiniApp(ctx.state.roles ?? [])) {
      return next();
    }
    await sendToLair(ctx, UNKNOWN);
  });
}
