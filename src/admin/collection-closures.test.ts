import { describe, expect, it } from 'vitest';

import { closureMonths, currentPeriod } from './collection-closures';

describe('closureMonths', () => {
  it('expands a closed range including both ends', () => {
    expect(closureMonths({ id: 1, from: '2026_11', to: '2027_02' })).toEqual([
      '2026_11',
      '2026_12',
      '2027_01',
      '2027_02',
    ]);
  });

  it('runs an open closure up to the current month', () => {
    const now = new Date(Date.UTC(2026, 11, 16));
    expect(currentPeriod(now)).toBe('2026_12');
    expect(closureMonths({ id: 1, from: '2026_10', to: null }, now)).toEqual([
      '2026_10',
      '2026_11',
      '2026_12',
    ]);
  });

  it('gives nothing for an inverted range', () => {
    expect(closureMonths({ id: 1, from: '2026_10', to: '2026_09' })).toEqual([]);
  });
});
