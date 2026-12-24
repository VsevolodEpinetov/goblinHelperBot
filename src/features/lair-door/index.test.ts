import { Telegraf, type Context } from 'telegraf';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { movedMiddleware, register } from './index';

interface Call {
  method: string;
  payload: Record<string, unknown>;
}

const PERSON = { id: 7, is_bot: false, first_name: 'Гоблин' };
const chatOf = (type: 'private' | 'supergroup') =>
  type === 'private' ? { id: 7, type, first_name: 'Гоблин' } : { id: -1007, type, title: 'Логово' };

function makeBot(input: { roles: string[]; scene?: { current: object; leave: () => void } }) {
  const calls: Call[] = [];
  const menu = vi.fn();
  const bot = new Telegraf<Context>('1:test');
  bot.botInfo = { id: 1, is_bot: true, first_name: 'Б', username: 'lair_bot' } as never;
  bot.use((ctx, next) => {
    ctx.telegram.callApi = (async (method: string, payload: Record<string, unknown>) => {
      calls.push({ method, payload });
      return true;
    }) as never;
    ctx.state.roles = input.roles;
    if (input.scene) Object.assign(ctx, { scene: input.scene });
    return next();
  });
  bot.use(movedMiddleware());
  bot.command(['buy', 'raid', 'polls'], () => void menu());
  bot.action(/.+/, () => void menu());
  register(bot as never);

  const say = (text: string, type: 'private' | 'supergroup' = 'private') =>
    bot.handleUpdate({
      update_id: 1,
      message: {
        message_id: 1,
        date: 1,
        from: PERSON,
        chat: chatOf(type),
        text,
        entities: text.startsWith('/')
          ? [{ type: 'bot_command', offset: 0, length: text.split(' ')[0]!.length }]
          : [],
      },
    } as never);
  const tap = (data: string) =>
    bot.handleUpdate({
      update_id: 2,
      callback_query: {
        id: '1',
        chat_instance: '1',
        from: PERSON,
        data,
        message: { message_id: 1, date: 1, chat: chatOf('private'), text: 'меню' },
      },
    } as never);
  const buttons = () =>
    calls.flatMap((call) => {
      const markup = call.payload.reply_markup as
        | { inline_keyboard: Array<Array<{ url?: string; web_app?: { url: string } }>> }
        | undefined;
      return markup?.inline_keyboard.flat() ?? [];
    });
  return { say, tap, calls, menu, buttons };
}

describe('переезд обычных гоблинов в мини-апку', () => {
  beforeEach(() => void vi.stubEnv('WEB_APP_URL', 'https://lair.test/'));
  afterEach(() => void vi.unstubAllEnvs());

  it('команда старого меню ведёт в нужный раздел', async () => {
    const bot = makeBot({ roles: ['goblin'] });
    await bot.say('/buy');
    expect(bot.menu).not.toHaveBeenCalled();
    expect(bot.buttons()).toEqual([
      expect.objectContaining({ web_app: { url: 'https://lair.test/?go=month' } }),
    ]);
  });

  it('в группе вместо web_app ставится ссылка: web_app телеграм там не принимает', async () => {
    const bot = makeBot({ roles: ['goblin'] });
    await bot.say('/raids@lair_bot', 'supergroup');
    expect(bot.buttons()).toEqual([
      expect.objectContaining({ url: 'https://t.me/lair_bot?startapp=raids' }),
    ]);
  });

  it('старая кнопка кикстартера открывает его карточку', async () => {
    const bot = makeBot({ roles: ['goblin'] });
    await bot.tap('ksView|{"id":12,"p":0}');
    expect(bot.menu).not.toHaveBeenCalled();
    expect(bot.calls.map((call) => call.method)).toContain('answerCallbackQuery');
    expect(bot.buttons()[0]?.web_app?.url).toBe('https://lair.test/?go=ks_12');
  });

  it('кнопка меню посреди сцены выводит из неё', async () => {
    const leave = vi.fn();
    const bot = makeBot({ roles: ['goblin'], scene: { current: {}, leave } });
    await bot.tap('onHome|{}');
    expect(leave).toHaveBeenCalled();
  });

  it.each(['raidJoin|{"id":3}', 'subBuy|{"year":2026}', 'promoGet|{}', 'toString|{}'])(
    'кнопка-действие %s работает как раньше',
    async (data) => {
      const bot = makeBot({ roles: ['goblin'] });
      await bot.tap(data);
      expect(bot.menu).toHaveBeenCalledOnce();
    },
  );

  it('на болтовню в личке отвечает кнопкой, в группе и в сцене молчит', async () => {
    const direct = makeBot({ roles: ['goblin'] });
    await direct.say('привет');
    await direct.say('/abracadabra');
    expect(direct.buttons()).toHaveLength(2);

    const group = makeBot({ roles: ['goblin'] });
    await group.say('привет', 'supergroup');
    expect(group.calls).toEqual([]);

    const scene = makeBot({ roles: ['goblin'], scene: { current: {}, leave: vi.fn() } });
    await scene.say('перевёл');
    expect(scene.calls).toEqual([]);
  });

  it.each([
    [['goblin', 'admin']],
    [['goblin', 'adminPolls']],
    [['goblin', 'adminKs']],
    [['pending']],
  ])('совет, помощники и чужаки (%s) остаются при своём', async (roles) => {
    const bot = makeBot({ roles });
    await bot.say('/buy');
    await bot.tap('onHome|{}');
    await bot.say('привет');
    expect(bot.menu).toHaveBeenCalledTimes(2);
    expect(bot.calls).toEqual([]);
  });

  it('без адреса мини-апки старое меню остаётся', async () => {
    vi.stubEnv('WEB_APP_URL', '');
    const bot = makeBot({ roles: ['goblin'] });
    await bot.say('/buy');
    expect(bot.menu).toHaveBeenCalled();
  });
});
