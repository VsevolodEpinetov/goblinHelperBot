import { describe, expect, it, vi } from 'vitest';

vi.mock('../db/client', () => ({ db: vi.fn() }));
vi.mock('./avatars', () => ({ readAvatars: vi.fn(), avatarUrl: vi.fn() }));

import { currentPeriod, daysLeftInMonth } from './data';

describe('месяц мини-апки живёт по Москве', () => {
  it('новый месяц начинается в полночь по Москве, а не по UTC', () => {
    expect(currentPeriod(new Date('2026-12-31T20:59:59Z'))).toBe('2026_12');
    expect(currentPeriod(new Date('2026-12-31T21:00:00Z'))).toBe('2027_01');
  });

  it('дни до конца месяца считаются вместе с сегодняшним', () => {
    expect(daysLeftInMonth(new Date('2026-12-24T09:00:00Z'))).toBe(8);
    expect(daysLeftInMonth(new Date('2026-12-31T20:00:00Z'))).toBe(1);
    expect(daysLeftInMonth(new Date('2026-12-31T21:30:00Z'))).toBe(31);
  });
});
