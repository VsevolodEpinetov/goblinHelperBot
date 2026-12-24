import type { Knex } from 'knex';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import {
  listDebtors,
  readDeferral,
  sendDueReminders,
  setDeferral,
  switchReminders,
} from '../../src/features/dues/service';

import { setupTestDb } from './setup';

const MAIN = '-1007';
const PERIOD = '2027_01';
const MIDDLE = new Date('2027-01-15T13:00:00+03:00');
const DEBTOR = 1;
const PAID = 2;
const COUNCIL = 3;
const FRIEND = 4;
const LEFT = 5;
const NEWBIE = 6;
const TRANSFER = 7;
const SECOND = 8;
const FORMER = 9;

const refusal = (code: number) =>
  Object.assign(new Error(String(code)), { response: { error_code: code } });

describe('должники и напоминания', () => {
  let db: Knex;
  let cleanup: () => Promise<void>;

  beforeEach(async () => {
    vi.stubEnv('MAIN_GROUP_ID', MAIN);
    ({ db, cleanup } = await setupTestDb());
    await db.migrate.latest();
    const roles: Record<number, string> = {
      [DEBTOR]: 'goblin',
      [PAID]: 'goblin',
      [COUNCIL]: 'admin',
      [FRIEND]: 'friend',
      [LEFT]: 'goblin',
      [NEWBIE]: 'pending',
      [TRANSFER]: 'goblin',
      [SECOND]: 'goblin',
      [FORMER]: 'former',
    };
    const ids = Object.keys(roles).map(Number);
    await db('users').insert(ids.map((id) => ({ id, first_name: `Гоблин ${id}` })));
    await db('user_roles').insert(ids.map((id) => ({ user_id: id, role: roles[id] })));
    await db('chat_rosters').insert({
      chat_id: MAIN,
      title: 'Логово',
      chat_type: 'supergroup',
      lair_role: 'creator',
      readable: true,
    });
    await db('chat_members').insert(
      ids.map((id) => ({
        chat_id: MAIN,
        user_id: id,
        gone_at: id === LEFT ? new Date() : null,
      })),
    );
    await db('months').insert({ period: PERIOD, type: 'regular', chat_id: '-1008' });
    await db('user_groups').insert([
      { user_id: PAID, period: PERIOD, type: 'regular' },
      { user_id: DEBTOR, period: '2026_11', type: 'regular' },
      { user_id: DEBTOR, period: '2027_02', type: 'regular' },
    ]);
    await db('payment_tracking').insert({
      user_id: TRANSFER,
      source: 'sbp',
      status: 'pending',
      period: PERIOD,
      type: 'subscription',
      amount: 500,
      currency: 'RUB',
    });
  });

  afterEach(async () => {
    vi.unstubAllEnvs();
    await cleanup();
  });

  it('должник сидит в группе и не платил; совет, друзья, ушедшие, бывшие и новички не в счёт', async () => {
    const debtors = await listDebtors(PERIOD);
    expect(debtors.map((debtor) => debtor.userId).sort()).toEqual([DEBTOR, TRANSFER, SECOND]);
    expect(debtors.find((debtor) => debtor.userId === DEBTOR)?.lastPeriod).toBe('2026_11');
    expect(debtors.find((debtor) => debtor.userId === TRANSFER)?.transferPending).toBe(true);
  });

  it('пока рассылку не включили, никому не пишет', async () => {
    const send = vi.fn();
    await sendDueReminders({ send, now: MIDDLE });
    expect(send).not.toHaveBeenCalled();
  });

  it('пишет каждому один раз, минуя отсрочку и перевод на проверке', async () => {
    await switchReminders(true);
    await setDeferral({ actorId: COUNCIL, userId: SECOND, until: PERIOD });
    const send = vi.fn(async () => undefined);
    await sendDueReminders({ send, now: MIDDLE });
    await sendDueReminders({ send, now: MIDDLE });
    expect(send).toHaveBeenCalledOnce();
    expect(send).toHaveBeenCalledWith(expect.objectContaining({ userId: DEBTOR }));
  });

  it('в декабре 2026 пишет один раз и не грозит исключением', async () => {
    await switchReminders(true);
    await db('months').insert({ period: '2026_12', type: 'regular', chat_id: '-1009' });
    await setDeferral({ actorId: COUNCIL, userId: SECOND, until: PERIOD });
    const send = vi.fn(async (_message: { userId: number; text: string }) => undefined);
    await sendDueReminders({ send, now: new Date('2026-12-26T13:00:00+03:00') });
    expect(send).not.toHaveBeenCalled();
    await sendDueReminders({ send, now: new Date('2026-12-27T13:00:00+03:00') });
    await sendDueReminders({ send, now: new Date('2026-12-28T13:00:00+03:00') });
    const messages = send.mock.calls.map(([message]) => message);
    expect(messages.map((message) => message.userId).sort()).toEqual([DEBTOR, PAID, TRANSFER]);
    expect(messages.every((message) => !message.text.includes('убрать'))).toBe(true);
  });

  it('истёкшая и снятая отсрочка больше не держит', async () => {
    await setDeferral({ actorId: COUNCIL, userId: SECOND, until: PERIOD });
    expect(await readDeferral(SECOND, PERIOD)).toBe(PERIOD);
    expect(await readDeferral(SECOND, '2027_02')).toBeNull();
    await setDeferral({ actorId: COUNCIL, userId: SECOND, until: '2027_03' });
    expect(await readDeferral(SECOND, '2027_02')).toBe('2027_03');
    await setDeferral({ actorId: COUNCIL, userId: SECOND, until: null });
    expect(await readDeferral(SECOND, PERIOD)).toBeNull();
  });

  it('кто закрыл бота, помечен и больше не беспокоится, остальные получают своё', async () => {
    await switchReminders(true);
    const send = vi.fn(async ({ userId }: { userId: number }) => {
      if (userId === DEBTOR) throw refusal(403);
    });
    expect(await sendDueReminders({ send, now: MIDDLE })).toEqual({ sent: 1, failed: 1 });
    const debtor = (await listDebtors(PERIOD)).find((item) => item.userId === DEBTOR);
    expect(debtor?.reminders).toEqual([
      expect.objectContaining({ stage: 'middle', status: 'failed', note: 'заблокировал бота' }),
    ]);
    await sendDueReminders({ send, now: MIDDLE });
    expect(send).toHaveBeenCalledTimes(2);
  });

  it('при сбое телеграма останавливается и повторяет позже', async () => {
    await switchReminders(true);
    const broken = vi.fn(async () => {
      throw refusal(429);
    });
    await sendDueReminders({ send: broken, now: MIDDLE });
    expect(broken).toHaveBeenCalledOnce();
    const send = vi.fn(async () => undefined);
    expect(await sendDueReminders({ send, now: MIDDLE })).toEqual({ sent: 2, failed: 0 });
  });

  it('без канала месяца платить некуда, напоминания ждут', async () => {
    await switchReminders(true);
    await db('months').delete();
    const send = vi.fn();
    await sendDueReminders({ send, now: MIDDLE });
    expect(send).not.toHaveBeenCalled();
  });
});
