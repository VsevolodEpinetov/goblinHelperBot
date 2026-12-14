import { describe, expect, it } from 'vitest';

import { BuildResult, SyncInput } from '../admin/collections-cli';

import { sortEntries, yearsLabel } from './collections';

describe('yearsLabel', () => {
  it('spans the first and the last year and skips posts outside months', () => {
    expect(yearsLabel(['2023_05', null, '2021_09', '2026_08'])).toBe('2021–2026');
  });

  it('shows one year once and nothing when no post has a month', () => {
    expect(yearsLabel(['2024_01', '2024_12'])).toBe('2024');
    expect(yearsLabel([null])).toBeNull();
  });
});

describe('sortEntries', () => {
  it('puts fresh months first, keeps posting order inside a month, leaves loose posts last', () => {
    const rows = [
      { period: null, message_id: 5 },
      { period: '2024_02', message_id: 40 },
      { period: '2026_08', message_id: 90 },
      { period: '2024_02', message_id: 30 },
      { period: '2026_08', message_id: 80 },
    ];
    expect(sortEntries(rows).map((row) => row.message_id)).toEqual([80, 90, 30, 40, 5]);
  });
});

describe('SyncInput', () => {
  it('accepts a scanned channel with posts and an auto fill', () => {
    const parsed = SyncInput.parse({
      collections: [
        { studio: 'CA 3D Studios', chatId: '-1002047573481', lairRole: 'admin', canPost: true },
      ],
      items: [
        {
          chatId: '-1002047573481',
          period: '2026_08',
          pack: 'Solid Snake',
          messageId: 2413,
          cover: '0123456789abcdef.webp',
          publishedAt: '2026-09-29T10:00:00.000Z',
        },
      ],
      fills: [{ collectionId: 3, period: '2026_12' }],
    });
    expect(parsed.collections[0]?.lairNames).toEqual([]);
    expect(parsed.items[0]?.period).toBe('2026_08');
  });

  it('rejects a chat that is not a channel, a bad period and a foreign media name', () => {
    const item = {
      period: null,
      pack: null,
      messageId: 1,
      cover: null,
      publishedAt: '2026-01-01T00:00:00.000Z',
    };
    expect(SyncInput.safeParse({ items: [{ ...item, chatId: '-42' }] }).success).toBe(false);
    expect(SyncInput.safeParse({ items: [{ ...item, period: '2026-08' }] }).success).toBe(false);
    expect(SyncInput.safeParse({ items: [{ ...item, cover: '../secret.webp' }] }).success).toBe(
      false,
    );
  });
});

describe('BuildResult', () => {
  it('needs a known status', () => {
    expect(BuildResult.safeParse({ id: 1, status: 'done', chatId: '-1003000000000' }).success).toBe(
      true,
    );
    expect(BuildResult.safeParse({ id: 1, status: 'queued' }).success).toBe(false);
  });
});
