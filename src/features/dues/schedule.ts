import { formatPeriod, parsePeriod } from '../../shared/period';

/** Когда и какими словами бот напоминает об оплате. Время московское. */

export type ReminderStage = 'start' | 'middle' | 'end';

export interface PlannedReminder {
  stage: ReminderStage;
  /** Число месяца. */
  day: number;
  /** Последнее число, когда напоминание ещё уместно: бот мог лежать в назначенный день. */
  lastDay: number;
  text: string;
}

/** С этого месяца действует правило «не оплатил — уходишь из группы». */
export const FIRST_PERIOD = '2027_01';

/** Месяц перед правилом: одно мягкое напоминание, из группы за него не убирают. */
const WARM_UP_PERIOD = '2026_12';

const SEND_FROM_HOUR = 12;
const SEND_UNTIL_HOUR = 21;
const CATCH_UP_DAYS = 2;
const MSK_OFFSET_MS = 3 * 60 * 60 * 1000;

const MONTHS: ReadonlyArray<readonly [nominative: string, genitive: string]> = [
  ['январь', 'января'],
  ['февраль', 'февраля'],
  ['март', 'марта'],
  ['апрель', 'апреля'],
  ['май', 'мая'],
  ['июнь', 'июня'],
  ['июль', 'июля'],
  ['август', 'августа'],
  ['сентябрь', 'сентября'],
  ['октябрь', 'октября'],
  ['ноябрь', 'ноября'],
  ['декабрь', 'декабря'],
];

const nameOf = (month: number): readonly [string, string] => MONTHS[(month - 1) % 12]!;
const capital = (word: string): string => word.charAt(0).toUpperCase() + word.slice(1);

export function shiftPeriod(period: string, months: number): string {
  const { year, month } = parsePeriod(period);
  const date = new Date(Date.UTC(year, month - 1 + months, 1));
  return formatPeriod({ year: date.getUTCFullYear(), month: date.getUTCMonth() + 1 });
}

export function remindersFor(period: string): PlannedReminder[] {
  if (period < WARM_UP_PERIOD) return [];
  if (period === WARM_UP_PERIOD) {
    return [
      {
        stage: 'end',
        day: 27,
        lastDay: 31,
        text: 'Привет! Декабрь заканчивается, а оплаты от тебя пока не видно. Если вылетело из головы, до 31-го ещё можно успеть. А если в этом месяце не до STLек, ничего страшного, увидимся в январе. С наступающим!',
      },
    ];
  }
  const { month } = parsePeriod(period);
  const [name, genitive] = nameOf(month);
  const [, nextGenitive] = nameOf(month + 1);
  // Первого января людям не до оплат.
  const startDay = month === 1 ? 3 : 1;
  return [
    {
      stage: 'start',
      day: startDay,
      lastDay: startDay + CATCH_UP_DAYS,
      text: `Привет! ${capital(name)} открылся, можно заносить оплату`,
    },
    {
      stage: 'middle',
      day: 15,
      lastDay: 15 + CATCH_UP_DAYS,
      text: `И вновь привет! Уже середина ${genitive}, а оплаты от тебя не видно. Если вылетело из головы, то сейчас самое время.`,
    },
    {
      stage: 'end',
      day: 27,
      lastDay: 31,
      text: `${capital(name)} заканчивается, а оплаты от тебя всё нет. Если до конца месяца её не будет, то 1 ${nextGenitive}, к сожалению, мне придётся убрать тебя из группы. Если возникли какие-то трудности, напиши @glavgoblin`,
    },
  ];
}

/** Напоминание, которому пора уйти прямо сейчас. */
export function reminderNow(now: Date): { period: string; reminder: PlannedReminder } | null {
  const moscow = new Date(now.getTime() + MSK_OFFSET_MS);
  const period = formatPeriod({ year: moscow.getUTCFullYear(), month: moscow.getUTCMonth() + 1 });
  const hour = moscow.getUTCHours();
  if (hour < SEND_FROM_HOUR || hour >= SEND_UNTIL_HOUR) return null;
  const day = moscow.getUTCDate();
  const reminder = remindersFor(period).find((item) => day >= item.day && day <= item.lastDay);
  return reminder ? { period, reminder } : null;
}
