import { describe, expect, it } from 'vitest';

import { orderOf, periodRange } from './collection-order';

const held = new Set(['2026_07', '2026_08']);

describe('порядок месяцев в коллекции', () => {
  it('календарный ряд переходит через год', () => {
    expect(periodRange({ from: '2025_11', to: '2026_02' })).toEqual([
      '2025_11',
      '2025_12',
      '2026_01',
      '2026_02',
    ]);
  });

  it('следующий за последним месяц ничего не ждёт', () => {
    expect(orderOf({ period: '2026_09', held, skipped: new Set(), firstLair: '2024_01' })).toEqual({
      late: false,
      waitsFor: [],
    });
  });

  it('месяц через пропуск ждёт все незакрытые месяцы перед собой', () => {
    expect(
      orderOf({ period: '2026_12', held, skipped: new Set(), firstLair: '2024_01' }).waitsFor,
    ).toEqual(['2026_09', '2026_10', '2026_11']);
  });

  it('пометка «релиза не было» закрывает месяц', () => {
    expect(
      orderOf({ period: '2026_12', held, skipped: new Set(['2026_09']), firstLair: '2024_01' })
        .waitsFor,
    ).toEqual(['2026_10', '2026_11']);
  });

  it('месяц раньше последнего лежащего по порядку уже не доложить', () => {
    expect(
      orderOf({ period: '2026_05', held, skipped: new Set(), firstLair: '2024_01' }).late,
    ).toBe(true);
  });

  it('пустая коллекция начинается с первого месяца студии в логове', () => {
    const empty = { held: new Set<string>(), skipped: new Set<string>(), firstLair: '2026_03' };
    expect(orderOf({ ...empty, period: '2026_03' }).waitsFor).toEqual([]);
    expect(orderOf({ ...empty, period: '2026_05' }).waitsFor).toEqual(['2026_03', '2026_04']);
  });
});
