import { describe, expect, it } from 'vitest';

import { decodePayload, encodePayload } from '../payments/service';

import { collectionKeyName, saleRefusal, seatsLeft, type SaleCollection } from './access';

const collection: SaleCollection = {
  id: 7,
  studio: 'Artisan Guild',
  chatId: '-1002130590807',
  priceStars: 500,
  seatLimit: null,
  listed: true,
};

describe('seatsLeft', () => {
  it('has no number without a limit', () => {
    expect(seatsLeft({ seatLimit: null, members: 900, pending: 5 })).toBeNull();
  });

  it('counts channel members and people who hold access but have not joined yet', () => {
    expect(seatsLeft({ seatLimit: 50, members: 40, pending: 3 })).toBe(7);
    expect(seatsLeft({ seatLimit: 50, members: 49, pending: 4 })).toBe(0);
  });
});

describe('saleRefusal', () => {
  it('sells a listed collection with a price and a channel', () => {
    expect(saleRefusal({ collection, owned: false, left: null })).toBeNull();
    expect(saleRefusal({ collection, owned: false, left: 1 })).toBeNull();
  });

  it('does not sell without a price, a channel or a place in the catalogue', () => {
    for (const patch of [{ priceStars: null }, { chatId: null }, { listed: false }]) {
      expect(
        saleRefusal({ collection: { ...collection, ...patch }, owned: false, left: null }),
      ).toBe('not_for_sale');
    }
    expect(saleRefusal({ collection: null, owned: false, left: null })).toBe('not_for_sale');
  });

  it('never sells twice and stops when seats run out', () => {
    expect(saleRefusal({ collection, owned: true, left: 5 })).toBe('already_owned');
    expect(saleRefusal({ collection, owned: false, left: 0 })).toBe('sold_out');
  });
});

describe('collection payment payload', () => {
  it('round-trips and fits the invoice payload limit', () => {
    const payload = { t: 'col', userId: 9_999_999_999, collectionId: 2_000_000_000 } as const;
    expect(decodePayload(encodePayload(payload))).toEqual(payload);
  });

  it('names the key after the buyer and the collection', () => {
    expect(collectionKeyName({ userId: 42, collectionId: 7 })).toBe('u42_col7');
  });
});
