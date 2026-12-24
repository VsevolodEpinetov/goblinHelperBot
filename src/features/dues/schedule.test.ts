import { describe, expect, it } from 'vitest';

import { reminderNow, remindersFor, shiftPeriod } from './schedule';

const at = (moscow: string) => new Date(`${moscow}:00+03:00`);
const stageAt = (moscow: string) => reminderNow(at(moscow))?.reminder.stage ?? null;

describe('когда бот напоминает об оплате', () => {
  it('до декабря 2026 молчит, в декабре пишет один раз, 27-го', () => {
    expect(stageAt('2026-11-27T13:00')).toBeNull();
    expect(stageAt('2026-12-15T13:00')).toBeNull();
    expect(stageAt('2026-12-26T13:00')).toBeNull();
    expect(stageAt('2026-12-27T11:59')).toBeNull();
    expect(stageAt('2026-12-27T12:00')).toBe('end');
  });

  it('в январе начинает с третьего, в остальные месяцы с первого', () => {
    expect(stageAt('2027-01-01T13:00')).toBeNull();
    expect(stageAt('2027-01-03T13:00')).toBe('start');
    expect(stageAt('2027-02-01T13:00')).toBe('start');
    expect(stageAt('2028-01-01T13:00')).toBeNull();
  });

  it('пишет с полудня до девяти вечера по Москве', () => {
    expect(stageAt('2027-01-15T11:59')).toBeNull();
    expect(stageAt('2027-01-15T12:00')).toBe('middle');
    expect(stageAt('2027-01-15T20:59')).toBe('middle');
    expect(stageAt('2027-01-15T21:00')).toBeNull();
  });

  it('пропущенный день догоняет, но не позже чем через два', () => {
    expect(stageAt('2027-01-17T13:00')).toBe('middle');
    expect(stageAt('2027-01-18T13:00')).toBeNull();
    expect(stageAt('2027-01-31T13:00')).toBe('end');
    expect(stageAt('2027-02-28T13:00')).toBe('end');
  });
});

describe('слова напоминаний', () => {
  it('декабрь 2026 никого не пугает исключением', () => {
    expect(remindersFor('2026_12').map((item) => item.text)).toEqual([
      'Привет! Декабрь заканчивается, а оплаты от тебя пока не видно. Если вылетело из головы, до 31-го ещё можно успеть. А если в этом месяце не до STLек, ничего страшного, увидимся в январе. С наступающим!',
    ]);
  });

  it('январь', () => {
    expect(remindersFor('2027_01').map((item) => item.text)).toEqual([
      'Привет! Январь открылся, можно заносить оплату',
      'И вновь привет! Уже середина января, а оплаты от тебя не видно. Если вылетело из головы, то сейчас самое время.',
      'Январь заканчивается, а оплаты от тебя всё нет. Если до конца месяца её не будет, то 1 февраля, к сожалению, мне придётся убрать тебя из группы. Если возникли какие-то трудности, напиши @glavgoblin',
    ]);
  });

  it('декабрь переходит в январь', () => {
    expect(remindersFor('2027_12')[2]!.text).toContain('то 1 января, к сожалению');
  });

  it('месяцы сдвигаются через год', () => {
    expect(shiftPeriod('2026_12', 1)).toBe('2027_01');
    expect(shiftPeriod('2027_01', -1)).toBe('2026_12');
  });
});
