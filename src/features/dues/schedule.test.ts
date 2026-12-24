import { describe, expect, it } from 'vitest';

import { reminderNow, remindersFor, shiftPeriod } from './schedule';

const at = (moscow: string) => new Date(`${moscow}:00+03:00`);
const stageAt = (moscow: string) => reminderNow(at(moscow))?.reminder.stage ?? null;

describe('когда бот напоминает об оплате', () => {
  it('до января 2027 молчит, хотя число подходящее', () => {
    expect(stageAt('2026-12-27T13:00')).toBeNull();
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
  it('январь', () => {
    expect(remindersFor('2027_01').map((item) => item.text)).toEqual([
      'Привет! Январь открылся, можно заносить оплату',
      'И вновь привет! Уже середина января, а оплаты от тебя не видно. Если вылетело из головы, то сейчас самое время внести оплату.',
      'Январь заканчивается, а от тебя ни оплаты, ни каких-либо сообщений. Если до конца месяца оплаты не будет, то 1 февраля, к сожалению, мне придется убрать тебя из группы. Если возникли какие-то трудности, то напиши @glavgoblin',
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
