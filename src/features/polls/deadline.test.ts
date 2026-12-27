import { describe, expect, it } from 'vitest';

import { closesAt, reopensAt } from './deadline';

const msk = (text: string): Date => new Date(`${text}:00+03:00`);

describe('открытие темы', () => {
  it('1-го числа следующего месяца в 10:00 МСК, через границу года тоже', () => {
    expect(reopensAt('2026_12')).toEqual(msk('2027-01-01T10:00'));
    expect(reopensAt('2027_01')).toEqual(msk('2027-02-01T10:00'));
  });
});

describe('срок голосования', () => {
  it('27-го в 21:00 МСК', () => {
    const closing = closesAt({ period: '2026_12', openedAt: msk('2026-12-19T22:04') });
    expect(closing).toEqual(msk('2026-12-27T21:00'));
  });

  it('в феврале тоже 27-го', () => {
    const closing = closesAt({ period: '2027_02', openedAt: msk('2027-02-15T12:00') });
    expect(closing).toEqual(msk('2027-02-27T21:00'));
  });

  it('запущенное впритык или после срока получает двое суток', () => {
    const late = closesAt({ period: '2026_12', openedAt: msk('2026-12-26T10:00') });
    expect(late).toEqual(msk('2026-12-28T21:00'));
    // 01:00 по Москве — это ещё вчера по UTC: день берётся московский.
    const after = closesAt({ period: '2026_12', openedAt: msk('2026-12-31T01:00') });
    expect(after).toEqual(msk('2027-01-02T21:00'));
  });
});
