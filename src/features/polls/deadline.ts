/**
 * Когда голосование закрывается само: 27-го в 21:00 по Москве, каждый месяц. Голосование,
 * запущенное впритык к сроку или после него, получает двое суток: иначе оно закрылось бы
 * сразу после запуска.
 */

const CLOSE_DAY = 27;
const CLOSE_HOUR = 21;
const REOPEN_HOUR = 10;
const MIN_DAYS_OPEN = 2;
const HOUR_MS = 60 * 60 * 1000;
const DAY_MS = 24 * HOUR_MS;
const MSK_OFFSET_MS = 3 * HOUR_MS;

export function closesAt(input: { period: string; openedAt: Date }): Date {
  const [year, month] = input.period.split('_').map(Number) as [number, number];
  const planned = Date.UTC(year, month - 1, CLOSE_DAY);
  const openedDay = Math.floor((input.openedAt.getTime() + MSK_OFFSET_MS) / DAY_MS) * DAY_MS;
  const day = Math.max(planned, openedDay + MIN_DAYS_OPEN * DAY_MS);
  return new Date(day + CLOSE_HOUR * HOUR_MS - MSK_OFFSET_MS);
}

/** Когда тема открывается для предложений на следующий месяц: 1-го в 10:00 по Москве. */
export function reopensAt(period: string): Date {
  const [year, month] = period.split('_').map(Number) as [number, number];
  return new Date(Date.UTC(year, month, 1) + REOPEN_HOUR * HOUR_MS - MSK_OFFSET_MS);
}
