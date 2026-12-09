import { describe, expect, it } from 'vitest';

import { longestStreak, trophiesForSource } from './auto';

describe('longestStreak', () => {
  it('counts consecutive months across a year boundary', () => {
    expect(longestStreak(['2025_11', '2025_12', '2026_01', '2026_02'])).toBe(4);
  });

  it('breaks the run on a missed month and keeps the longest', () => {
    expect(longestStreak(['2026_01', '2026_02', '2026_04', '2026_05', '2026_06'])).toBe(3);
  });

  it('ignores duplicates from regular plus plus groups and malformed periods', () => {
    expect(longestStreak(['2026_01', '2026_01', '2026_02', 'old', ''])).toBe(2);
  });

  it('is zero with nothing owned', () => {
    expect(longestStreak([])).toBe(0);
  });
});

describe('trophiesForSource', () => {
  it('checks only the trophies that source can move', () => {
    expect(trophiesForSource('message_activity')).toEqual(['chat_voice']);
    expect(trophiesForSource('payment_sub')).toEqual(['collector', 'veteran']);
    expect(trophiesForSource('kickstarter_purchase')).toEqual(['ks_hunter']);
  });

  it('checks nothing for sources that lead to no trophy', () => {
    expect(trophiesForSource('raid_create')).toEqual([]);
    expect(trophiesForSource('retroactive_calculation')).toEqual([]);
  });
});
