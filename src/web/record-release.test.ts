import { describe, expect, it } from 'vitest';

import { releaseUrl } from './data';
import { IndexEntry, ReleaseLink } from './record-release';

describe('ReleaseLink', () => {
  it('accepts a real post link', () => {
    expect(
      ReleaseLink.parse({
        period: '2026_11',
        studio: 'Loot Studios',
        chatId: '-1002492970591',
        messageId: '17',
      }),
    ).toBeTruthy();
  });

  it('rejects malformed period, chat and message ids', () => {
    expect(
      ReleaseLink.safeParse({ period: '2026-11', studio: 'X', chatId: '-1001', messageId: '1' })
        .success,
    ).toBe(false);
    expect(
      ReleaseLink.safeParse({ period: '2026_11', studio: 'X', chatId: '-42', messageId: '1' })
        .success,
    ).toBe(false);
    expect(
      ReleaseLink.safeParse({ period: '2026_11', studio: 'X', chatId: '-1001', messageId: 'abc' })
        .success,
    ).toBe(false);
  });
});

describe('IndexEntry', () => {
  const base = {
    period: '2026_12',
    studio: 'Knucklebones Miniatures',
    publishedAt: '2026-12-13T14:10:00.000Z',
  };

  it('accepts a release that lives only in the plus group', () => {
    const entry = IndexEntry.parse({
      ...base,
      plus: { chatId: '-1003593552947', messageId: '19' },
    });
    expect(entry.regular).toBeNull();
    expect(entry.cover).toBeNull();
  });

  it('rejects a release without any post', () => {
    expect(IndexEntry.safeParse(base).success).toBe(false);
  });
});

describe('releaseUrl', () => {
  const shared = {
    chat_id: '-1003503062575',
    message_id: '7',
    plus_chat_id: '-1003593552947',
    plus_message_id: '19',
  };
  const plusOnly = { ...shared, chat_id: null, message_id: null };

  it('gives no link to a goblin who has not bought the month', () => {
    expect(releaseUrl(shared, [])).toBeNull();
  });

  it('opens a shared release in the regular channel for both tiers', () => {
    expect(releaseUrl(shared, ['regular'])).toBe('https://t.me/c/3503062575/7');
    expect(releaseUrl(shared, ['plus'])).toBe('https://t.me/c/3503062575/7');
  });

  it('opens a plus release only for the plus tier', () => {
    expect(releaseUrl(plusOnly, ['regular'])).toBeNull();
    expect(releaseUrl(plusOnly, ['plus'])).toBe('https://t.me/c/3593552947/19');
  });
});
