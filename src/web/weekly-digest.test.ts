import { describe, expect, it } from 'vitest';

import { ReleaseInput } from './record-release';
import { digestText, isoWeek } from './weekly-digest';

describe('isoWeek', () => {
  it('numbers an ordinary week', () => {
    expect(isoWeek(new Date('2026-12-08T10:00:00Z'))).toBe('2026-W50');
  });

  it('puts the first days of January into the last week of the old year when ISO says so', () => {
    // 2027-01-01 is a Friday: its week belongs to 2026.
    expect(isoWeek(new Date('2027-01-01T10:00:00Z'))).toBe('2026-W53');
  });

  it('puts late December into week 1 of the next year when ISO says so', () => {
    // 2025-12-29 is a Monday of the week holding 2026-01-01 (Thursday).
    expect(isoWeek(new Date('2025-12-29T10:00:00Z'))).toBe('2026-W01');
  });
});

describe('digestText', () => {
  const base = { monthTitle: 'Декабрь 2026', studios: ['Loot Studios', 'Bestiarum'], models: 42 };

  it('nudges a goblin who has not taken the month', () => {
    const text = digestText({ ...base, paidCurrent: false });
    expect(text).toContain('Декабрь 2026 у тебя ещё не взят');
    expect(text).toContain('Всего моделей за неделю: 42.');
  });

  it('only reassures a goblin who already has the month', () => {
    const text = digestText({ ...base, paidCurrent: true });
    expect(text).toContain('уже лежит в твоём канале');
    expect(text).not.toContain('не взят');
  });

  it('escapes studio names and folds a long list', () => {
    const studios = ['<b>Evil</b>', 'A', 'B', 'C', 'D', 'E', 'F', 'G'];
    const text = digestText({ ...base, studios, paidCurrent: true });
    expect(text).toContain('&lt;b&gt;Evil&lt;/b&gt;');
    expect(text).toContain('и ещё 2');
  });

  it('never leaves two blank lines in a row when there is no model count', () => {
    const text = digestText({ ...base, models: 0, paidCurrent: true });
    expect(text).not.toContain('\n\n\n');
  });
});

describe('ReleaseInput', () => {
  const valid = {
    period: '2026_12',
    studio: 'Loot Studios',
    cover: '0123456789abcdef.webp',
    models: 3,
    previews: [{ name: 'Orc', image: 'fedcba9876543210.webp' }],
  };

  it('accepts a release from the pipeline', () => {
    expect(ReleaseInput.parse(valid).pack).toBeNull();
  });

  it('rejects a media name that could walk out of the media folder', () => {
    expect(() => ReleaseInput.parse({ ...valid, cover: '../../etc/passwd' })).toThrow();
    expect(() =>
      ReleaseInput.parse({ ...valid, previews: [{ name: 'x', image: '../a.webp' }] }),
    ).toThrow();
  });

  it('rejects a malformed period', () => {
    expect(() => ReleaseInput.parse({ ...valid, period: '202612' })).toThrow();
  });
});
