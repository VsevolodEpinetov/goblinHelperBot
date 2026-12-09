import { describe, expect, it } from 'vitest';

import { chooseScroll, SCROLLS, tiersReached } from './rewards';

const cap = SCROLLS.common.capStars;

describe('chooseScroll', () => {
  it('spends a common scroll on a kickstarter it covers, even when a rare one is held', () => {
    expect(chooseScroll({ cost: 300, balances: { common: 1, rare: 2 } })).toEqual({
      ok: true,
      kind: 'common',
    });
  });

  it('treats the ceiling itself as covered', () => {
    expect(chooseScroll({ cost: cap, balances: { common: 1 } })).toEqual({
      ok: true,
      kind: 'common',
    });
  });

  it('falls back to a rare scroll above the ceiling', () => {
    expect(chooseScroll({ cost: cap + 1, balances: { common: 3, rare: 1 } })).toEqual({
      ok: true,
      kind: 'rare',
    });
  });

  it('uses a rare scroll on a cheap kickstarter when no common one is left', () => {
    expect(chooseScroll({ cost: 60, balances: { common: 0, rare: 1 } })).toEqual({
      ok: true,
      kind: 'rare',
    });
  });

  it('says the scroll is too weak rather than that there are none', () => {
    expect(chooseScroll({ cost: 1815, balances: { common: 5 } })).toEqual({
      ok: false,
      reason: 'too_weak',
    });
  });

  it('ignores retired scroll kinds', () => {
    expect(chooseScroll({ cost: 100, balances: { kickstarter: 4 } })).toEqual({
      ok: false,
      reason: 'no_scrolls',
    });
  });
});

describe('tiersReached', () => {
  it('lists one tier for an ordinary step up', () => {
    expect(tiersReached({ fromTier: 'wood', toTier: 'bronze' })).toEqual(['bronze']);
  });

  it('lists every tier jumped over by a big grant', () => {
    expect(tiersReached({ fromTier: 'wood', toTier: 'silver' })).toEqual(['bronze', 'silver']);
  });

  it('gives nothing for a drop or an unknown tier', () => {
    expect(tiersReached({ fromTier: 'gold', toTier: 'silver' })).toEqual([]);
    expect(tiersReached({ fromTier: 'mud', toTier: 'gold' })).toEqual([]);
  });
});
