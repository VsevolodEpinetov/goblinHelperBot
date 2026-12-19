import { describe, expect, it, vi } from 'vitest';

vi.mock('../db/client', () => ({ db: {} }));
vi.mock('./avatars', () => ({ avatarUrl: (image: string | null) => image }));
vi.mock('./data', () => ({ currentPeriod: () => '2026_12' }));

import { goblinName, goblinStatus, parseViewerIds, pickGoblins, type GoblinRow } from './view-as';

const goblin = (patch: Partial<GoblinRow> & { id: number }): GoblinRow => ({
  username: null,
  firstName: null,
  lastName: null,
  xp: 0,
  roles: ['goblin'],
  paidTiers: [],
  avatar: null,
  ...patch,
});

describe('parseViewerIds', () => {
  it('reads a comma list and drops junk', () => {
    expect([...parseViewerIds(' 91430770, abc, -5, 0, 42 ')]).toEqual([91430770, 42]);
  });

  it('is empty when the variable is missing', () => {
    expect(parseViewerIds(undefined).size).toBe(0);
  });
});

describe('goblinStatus', () => {
  it('calls anyone without a member role an outsider, even a paid one', () => {
    expect(goblinStatus({ roles: ['pending'], paidTiers: ['regular'] })).toBe('outsider');
  });

  it('prefers plus over regular', () => {
    expect(goblinStatus({ roles: ['goblin'], paidTiers: ['regular', 'plus'] })).toBe('plus');
    expect(goblinStatus({ roles: ['goblin'], paidTiers: ['regular'] })).toBe('regular');
    expect(goblinStatus({ roles: ['goblin'], paidTiers: [] })).toBe('unpaid');
  });
});

describe('goblinName', () => {
  it('falls back from full name to nick to id', () => {
    expect(goblinName({ id: 7, username: 'nick', firstName: 'Ann', lastName: 'Lee' })).toBe(
      'Ann Lee',
    );
    expect(goblinName({ id: 7, username: 'nick', firstName: null, lastName: null })).toBe('@nick');
    expect(goblinName({ id: 7, username: null, firstName: null, lastName: null })).toBe('7');
  });
});

describe('pickGoblins', () => {
  const rows = [
    goblin({ id: 1, firstName: 'Грым', xp: 10 }),
    goblin({ id: 2, username: 'Loot_Lord', xp: 500, paidTiers: ['plus'] }),
    goblin({ id: 3, firstName: 'Чужой', roles: [], xp: 900 }),
    goblin({ id: 4, firstName: 'Грымза', xp: 10, paidTiers: ['regular'] }),
  ];

  it('orders by xp, then by id', () => {
    const picked = pickGoblins({ rows, query: '', kind: 'all' });
    expect(picked.items.map((item) => item.id)).toEqual([3, 2, 1, 4]);
    expect(picked.total).toBe(4);
  });

  it('filters by kind', () => {
    const ids = (kind: 'paid' | 'unpaid' | 'outsider') =>
      pickGoblins({ rows, query: '', kind }).items.map((item) => item.id);
    expect(ids('paid')).toEqual([2, 4]);
    expect(ids('unpaid')).toEqual([1]);
    expect(ids('outsider')).toEqual([3]);
  });

  it('searches name, nick with @ and id, ignoring case', () => {
    const ids = (query: string) =>
      pickGoblins({ rows, query, kind: 'all' }).items.map((item) => item.id);
    expect(ids('грым')).toEqual([1, 4]);
    expect(ids('@loot')).toEqual([2]);
    expect(ids('3')).toEqual([3]);
  });

  it('cuts the list but reports the full count', () => {
    const picked = pickGoblins({ rows, query: '', kind: 'all', limit: 2 });
    expect(picked.items).toHaveLength(2);
    expect(picked.total).toBe(4);
  });
});
