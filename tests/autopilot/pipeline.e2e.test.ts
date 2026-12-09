import { beforeAll, describe, expect, it, vi } from 'vitest';

/**
 * Сквозной прогон конвейера на настоящих структурах данных.
 *
 * Живого ключа Claude и живого Telegram тут нет, но всё остальное настоящее:
 * схема поднимается миграцией на движке Postgres в памяти, планировщик пишет
 * в таблицы, превью уходит «в личку», пересмотр меняет вердикт, публикация
 * проставляет id сообщения, замер считает ответы. Подменены ровно две внешние
 * границы — HTTP к модели и HTTP к Telegram.
 *
 * Без этого теста код был бы только типобезопасным: типы не ловят ни забытый
 * переход статуса, ни несовпадение имени колонки с тем, что зовёт репозиторий.
 */

const { memKnex } = vi.hoisted(() => {
  // Окружение должно быть готово до импорта конфигов: они кэшируют разбор env.
  Object.assign(process.env, {
    TOKEN: 'test-token',
    NODE_ENV: 'test',
    MAIN_GROUP_ID: '-1001',
    ADMIN_NOTIFICATIONS_CHAT: '-1002',
    OWNER_CHAT_ID: '555',
    CHANNEL_ID: '-1003',
    AUTOPILOT_ENABLED: 'true',
    ANTHROPIC_API_KEY: 'test-key',
    PREVIEW_LEAD_HOURS: '72',
    RECHECK_MINUTES: '4320',
    // Окно тишины схлопнуто в ноль: в тесте оно только мешало бы.
    QUIET_HOUR_START: '0',
    QUIET_HOUR_END: '0',
    MIN_MINUTES_BETWEEN_POSTS: '0',
    MAX_POSTS_PER_DAY_GROUP: '20',
    MAX_POSTS_PER_DAY_CHANNEL: '20',
    MAX_POSTS_PER_WEEK_GROUP: '50',
    MAX_POSTS_PER_WEEK_CHANNEL: '50',
  });
  // eslint-disable-next-line @typescript-eslint/no-var-requires
  const { newDb } = require('pg-mem');
  const mem = newDb();
  return { memKnex: mem.adapters.createKnex(0, {}) };
});

vi.mock('../../src/db/client', () => ({ db: memKnex }));

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Any = any;

/** Подставной Anthropic: разбирает, какую задачу его просят, по системному промпту. */
function fakeAnthropic(calls: string[]): Any {
  return {
    messages: {
      parse: async (params: Any) => {
        const system = (params.system as { text: string }[]).map((s) => s.text).join('\n');
        let parsed_output: unknown;
        if (system.includes('Напиши один пост')) {
          calls.push('draft-post');
          parsed_output = {
            body: 'а вы на чём поддержки режете, в лычи или в читубоксе)',
            kind: 'question',
            rationale: 'среда самый активный день, вопрос заводит разговор',
            imageIdea: null,
          };
        } else if (system.includes('Пост вот-вот выйдет')) {
          calls.push('recheck-post');
          parsed_output = {
            verdict: 'publish',
            reason: 'в чате тихо, момент нормальный',
            body: null,
          };
        } else if (system.includes('Оцени, стоит ли эта находка')) {
          calls.push('judge-find');
          parsed_output = { relevant: true, score: 82, angle: 'новый релиз студии' };
        } else if (system.includes('Ты в чате логова')) {
          calls.push('draft-reply');
          parsed_output = {
            shouldReply: true,
            lines: ['так', 'сейчас гляну'],
            why: 'позвали напрямую',
          };
        } else {
          calls.push('unknown');
          parsed_output = {};
        }
        return {
          parsed_output,
          stop_reason: 'end_turn',
          usage: {
            input_tokens: 120,
            output_tokens: 40,
            cache_read_input_tokens: 8000,
            cache_creation_input_tokens: 0,
          },
        };
      },
    },
  };
}

interface SentMessage {
  chatId: string | number;
  text: string;
  extra?: Any;
}

function fakeTelegram(sent: SentMessage[]): Any {
  let nextId = 1000;
  return {
    sendMessage: async (chatId: Any, text: Any, extra?: Any) => {
      sent.push({ chatId, text, extra });
      nextId += 1;
      return { message_id: nextId };
    },
    sendPhoto: async (chatId: Any, _photo: Any, extra?: Any) => {
      sent.push({ chatId, text: extra?.caption ?? '', extra });
      nextId += 1;
      return { message_id: nextId };
    },
  };
}

describe('конвейер автопилота от слота до замера', () => {
  const brainCalls: string[] = [];
  const sent: SentMessage[] = [];
  const telegram = fakeTelegram(sent);

  let planSlots: Any;
  let recheckDue: Any;
  let publishDue: Any;
  let sendDuePreviews: Any;
  let measureOutcomes: Any;
  let repo: Any;

  beforeAll(async () => {
    const { up } = await import('../../src/db/migrations/028_create_autopilot_tables');
    await up(memKnex);

    const client = await import('../../src/features/autopilot/brain/client');
    client.setAnthropicClient(fakeAnthropic(brainCalls));

    const scheduler = await import('../../src/features/autopilot/scheduler');
    planSlots = scheduler.planSlots;
    recheckDue = scheduler.recheckDue;
    publishDue = scheduler.publishDue;

    ({ sendDuePreviews } = await import('../../src/features/autopilot/preview'));
    ({ measureOutcomes } = await import('../../src/features/autopilot/outcomes'));
    repo = await import('../../src/features/autopilot/repo');
  });

  it('шаг 1: планировщик заводит черновики на ближайшие слоты', async () => {
    const created = await planSlots(new Date('2026-09-09T08:00:00Z'));
    expect(created).toBeGreaterThan(0);
    expect(brainCalls).toContain('draft-post');

    const drafts = await memKnex('autopilot_posts').where('status', 'draft');
    expect(drafts.length).toBe(created);
    expect(drafts[0].body).toContain('поддержки');
  });

  it('шаг 2: повторный проход не плодит дубли на те же слоты', async () => {
    const before = Number((await memKnex('autopilot_posts').count('id as c'))[0].c);
    await planSlots(new Date('2026-09-09T08:05:00Z'));
    const after = Number((await memKnex('autopilot_posts').count('id as c'))[0].c);
    expect(after).toBe(before);
  });

  it('шаг 3: превью уходит владельцу и помечает пост', async () => {
    const n = await sendDuePreviews(telegram, new Date('2026-09-09T08:10:00Z'));
    expect(n).toBeGreaterThan(0);

    const toOwner = sent.filter((m) => String(m.chatId) === '555');
    expect(toOwner.length).toBe(n);
    expect(toOwner[0]?.text).toContain('Черновик автопилота');
    // Кнопки вмешательства обязаны быть: молчание владельца означает публикацию,
    // поэтому единственный способ вмешаться — эта клавиатура.
    expect(JSON.stringify(toOwner[0]?.extra)).toContain('Пустить сейчас');

    const previewed = await memKnex('autopilot_posts').where('status', 'previewed');
    expect(previewed.length).toBe(n);
  });

  it('шаг 4: пересмотр проставляет вердикт каждому посту', async () => {
    await recheckDue(telegram, new Date('2026-09-09T08:20:00Z'));
    expect(brainCalls).toContain('recheck-post');

    const rows = await memKnex('autopilot_posts').whereNotNull('recheck_verdict');
    expect(rows.length).toBeGreaterThan(0);
    expect(rows[0].recheck_verdict).toBe('publish');
  });

  it('шаг 5: пост уходит в группу и получает id сообщения', async () => {
    const target = await memKnex('autopilot_posts').orderBy('id').first();
    await memKnex('autopilot_posts')
      .where({ id: target.id })
      .update({ scheduled_for: new Date('2026-09-09T08:00:00Z') });

    const published = await publishDue(telegram, new Date('2026-09-09T08:30:00Z'));
    expect(published).toBe(1);

    const posted = await memKnex('autopilot_posts').where({ id: target.id }).first();
    expect(posted.status).toBe('posted');
    expect(posted.posted_message_id).toBeTruthy();
    expect(sent.some((m) => String(m.chatId) === '-1001')).toBe(true);
  });

  it('шаг 6: расход на модель записан в аудит', async () => {
    const spend = await repo.spendSince(memKnex, new Date('2026-09-01T00:00:00Z'));
    // Кэш-чтение стоит дешевле входа, но не ноль: если учёт сломан, тут будет 0.
    expect(spend).toBeGreaterThan(0);
    const events = await memKnex('autopilot_events').whereNotNull('cost_usd');
    expect(events.length).toBeGreaterThan(0);
  });

  it('шаг 7: замер считает ответы на опубликованный пост', async () => {
    const posted = await memKnex('autopilot_posts').where('status', 'posted').first();
    await memKnex('autopilot_posts')
      .where({ id: posted.id })
      .update({ posted_at: new Date('2026-09-07T08:00:00Z') });

    // Два ответа в логе чата на это сообщение.
    for (const messageId of [9001, 9002]) {
      await memKnex('chat_log').insert({
        chat_id: -1001,
        message_id: messageId,
        from_id: 42,
        from_name: 'Евгений',
        text: 'в лычи конечно',
        reply_to_message_id: posted.posted_message_id,
        sent_at: new Date('2026-09-07T09:00:00Z'),
      });
    }

    const measured = await measureOutcomes(telegram, new Date('2026-09-09T08:40:00Z'));
    expect(measured).toBe(1);

    const outcome = await memKnex('autopilot_outcomes').where({ post_id: posted.id }).first();
    expect(outcome.replies).toBe(2);
  });

  it('шаг 8: правка владельца доезжает до промпта следующих генераций', async () => {
    await repo.addOwnerFeedback(memKnex, {
      verdict: 'rewrite',
      comment: 'слишком длинно, режь вдвое',
    });
    const feedback = await repo.recentOwnerFeedback(memKnex);
    expect(feedback.join(' ')).toContain('режь вдвое');
  });

  it('шаг 9: глушилка действительно останавливает публикацию', async () => {
    const guards = await import('../../src/features/autopilot/guards');
    await guards.setMute(memKnex, 'posts', new Date('2026-09-10T00:00:00Z'));

    const verdict = await guards.canPublish(memKnex, 'group', new Date('2026-09-09T09:00:00Z'));
    expect(verdict.ok).toBe(false);
    expect(verdict.reason).toContain('глушилка');

    // Отказ обязан попасть в аудит: иначе тишина неотличима от поломки.
    const blocks = await memKnex('autopilot_events').where('kind', 'guard_block');
    expect(blocks.length).toBeGreaterThan(0);

    await guards.clearMute(memKnex);
    const after = await guards.canPublish(memKnex, 'group', new Date('2026-09-09T09:00:00Z'));
    expect(after.ok).toBe(true);
  });
});
