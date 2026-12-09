import { describe, expect, it } from 'vitest';

import { ksCallback } from './schemas';

describe('ksCallback ksEdit', () => {
  it('accepts every field the admin menu can open, photo included', () => {
    for (const f of ['name', 'creator', 'cost', 'pledge_name', 'pledge_cost', 'link', 'photo']) {
      expect(ksCallback.parse({ a: 'ksEdit', id: 7, f })).toEqual({ a: 'ksEdit', id: 7, f });
    }
  });

  it('rejects a field with no edit screen behind it', () => {
    expect(() => ksCallback.parse({ a: 'ksEdit', id: 7, f: 'files' })).toThrow();
  });
});
