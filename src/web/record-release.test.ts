import { describe, expect, it } from 'vitest';

import { ReleaseLink } from './record-release';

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
