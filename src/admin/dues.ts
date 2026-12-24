import { db } from '../db/client';
import { recordAudit } from '../features/audit';
import {
  FIRST_PERIOD,
  reminderNow,
  remindersFor,
  shiftPeriod,
  type ReminderStage,
} from '../features/dues/schedule';
import {
  awaitsReminder,
  isOnSale,
  listDebtors,
  remindersOn,
  setDeferral,
  switchReminders,
  type Debtor,
} from '../features/dues/service';

import { person, thisPeriod, type Person } from './data';
import { HttpError } from './http';

/** Раздел «Не оплатили»: кто не взял месяц, что ему уже писал бот и кому совет дал отсрочку. */

const DEFER_MONTHS = 3;

export interface DuesPage {
  period: string;
  reminders: {
    on: boolean;
    /** Месяц правила: текущий или первый, где оно действует. */
    period: string;
    onSale: boolean;
    planned: Array<{ period: string; stage: ReminderStage; day: number; text: string }>;
    /** Сколько человек получат сообщение, если рассылка работает прямо сейчас. */
    dueNow: number;
  };
  deferChoices: string[];
  items: Array<Debtor & { person: Person }>;
}

const rulePeriod = (): string => {
  const period = thisPeriod();
  return period < FIRST_PERIOD ? FIRST_PERIOD : period;
};

export const deferChoices = (): string[] =>
  Array.from({ length: DEFER_MONTHS }, (_unused, index) => shiftPeriod(rulePeriod(), index));

export async function readDues(): Promise<DuesPage> {
  const period = thisPeriod();
  const reminderPeriod = rulePeriod();
  const [debtors, on, onSale] = await Promise.all([
    listDebtors(period),
    remindersOn(),
    isOnSale(reminderPeriod),
  ]);
  const users = await db('users')
    .whereIn(
      'id',
      debtors.map((debtor) => debtor.userId),
    )
    .select('id', 'first_name', 'last_name', 'username');
  const people = new Map(users.map((row) => [Number(row.id), person(row)]));
  const due = reminderNow(new Date());
  return {
    period,
    reminders: {
      on,
      period: reminderPeriod,
      onSale,
      planned: [...new Set([period, reminderPeriod])].flatMap((month) =>
        remindersFor(month).map(({ stage, day, text }) => ({ period: month, stage, day, text })),
      ),
      dueNow: due
        ? debtors.filter((debtor) => awaitsReminder(debtor, due.reminder.stage)).length
        : 0,
    },
    deferChoices: deferChoices(),
    items: debtors
      .map((debtor) => ({
        ...debtor,
        person: people.get(debtor.userId) ?? person({ id: debtor.userId }),
      }))
      // Сверху те, кто платил недавно: им чаще всего и нужна отсрочка.
      .sort((left, right) => (right.lastPeriod ?? '').localeCompare(left.lastPeriod ?? '')),
  };
}

export async function deferMember(input: {
  actorId: number;
  userId: number;
  until: string | null;
}): Promise<void> {
  if (input.until && !deferChoices().includes(input.until)) {
    throw new HttpError(400, 'bad_until', 'На этот месяц отсрочку не поставить');
  }
  if (!(await db('users').where('id', input.userId).first('id'))) {
    throw new HttpError(404, 'not_found', 'Человек не найден');
  }
  await setDeferral(input);
  await recordAudit({
    actorId: input.actorId,
    kind: 'months',
    action: input.until ? 'due.defer' : 'due.defer_cancel',
    target: { type: 'member', id: input.userId },
    detail: input.until ? { until: input.until } : {},
  });
}

export async function toggleReminders(input: { actorId: number; on: boolean }): Promise<void> {
  await switchReminders(input.on);
  await recordAudit({
    actorId: input.actorId,
    kind: 'months',
    action: input.on ? 'due.reminders_on' : 'due.reminders_off',
  });
}
