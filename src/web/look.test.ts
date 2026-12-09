import { describe, expect, it } from 'vitest';

import { checkLookChoice, reachedFrames, resolveLook, trophyCards } from './look';

describe('reachedFrames', () => {
  it('opens the frames of every tier already passed', () => {
    expect(reachedFrames(0)).toEqual(['wood']);
    expect(reachedFrames(6420)).toEqual(['wood', 'bronze', 'silver']);
  });
});

describe('resolveLook', () => {
  const base = {
    currentTier: 'silver',
    xp: 6420,
    achievements: ['years_of_service', 'sbp_payment'],
  };

  it('defaults to the current tier frame and all earned badges', () => {
    expect(resolveLook({ ...base, stored: null })).toEqual({
      frame: 'silver',
      badges: ['years_of_service', 'sbp_payment'],
    });
  });

  it('keeps a lower frame the goblin chose on purpose', () => {
    expect(resolveLook({ ...base, stored: { frame: 'wood', badges: null } }).frame).toBe('wood');
  });

  it('falls back when a stored choice is no longer allowed', () => {
    const look = resolveLook({
      ...base,
      achievements: ['sbp_payment'],
      stored: { frame: 'legend', badges: ['years_of_service', 'sbp_payment'] },
    });
    expect(look).toEqual({ frame: 'silver', badges: ['sbp_payment'] });
  });

  it('respects an explicitly empty showcase', () => {
    expect(resolveLook({ ...base, stored: { frame: null, badges: [] } }).badges).toEqual([]);
  });
});

describe('checkLookChoice', () => {
  const goblin = { xp: 6420, achievements: ['sbp_payment'] };

  it('accepts a passed frame and earned badges', () => {
    expect(checkLookChoice({ ...goblin, frame: 'bronze', badges: ['sbp_payment'] })).toEqual({
      ok: true,
      look: { frame: 'bronze', badges: ['sbp_payment'] },
    });
  });

  it('refuses a frame of a tier not reached yet', () => {
    expect(checkLookChoice({ ...goblin, frame: 'gold', badges: [] })).toEqual({
      ok: false,
      error: 'frame_locked',
    });
  });

  it('refuses a badge the goblin has not earned', () => {
    expect(checkLookChoice({ ...goblin, frame: 'wood', badges: ['years_of_service'] })).toEqual({
      ok: false,
      error: 'badge_locked',
    });
  });

  it('refuses more than three badges even if duplicates are sent', () => {
    expect(
      checkLookChoice({
        xp: 0,
        achievements: ['a', 'b', 'c', 'd'],
        frame: 'wood',
        badges: ['a', 'b', 'c', 'd'],
      }).ok,
    ).toBe(false);
    expect(
      checkLookChoice({ ...goblin, frame: 'wood', badges: ['sbp_payment', 'sbp_payment'] }),
    ).toEqual({ ok: true, look: { frame: 'wood', badges: ['sbp_payment'] } });
  });

  it('refuses a malformed body', () => {
    expect(checkLookChoice({ ...goblin, frame: 42, badges: 'x' }).ok).toBe(false);
  });
});

describe('trophyCards', () => {
  it('lists every trophy, earned or not, with the grant date when known', () => {
    const cards = trophyCards(new Map([['years_of_service', new Date('2025-09-09T19:39:36Z')]]));
    const byKey = Object.fromEntries(cards.map((card) => [card.key, card]));
    expect(byKey.sbp_payment).toMatchObject({ earned: false, earnedAt: null });
    expect(byKey.years_of_service).toMatchObject({
      earned: true,
      earnedAt: '2025-09-09T19:39:36.000Z',
    });
    expect(byKey.chat_voice?.howTo).toContain('1 000');
    expect(cards.every((card) => card.perk && card.howTo)).toBe(true);
  });

  it('counts a trophy without a date as earned', () => {
    const [card] = trophyCards(new Map([['sbp_payment', null]]));
    expect(card).toMatchObject({ earned: true, earnedAt: null });
  });
});
