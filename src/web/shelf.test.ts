import { describe, expect, it, vi } from 'vitest';

vi.mock('../db/client', () => ({ db: vi.fn() }));
vi.mock('./avatars', () => ({ readAvatars: vi.fn(), avatarUrl: vi.fn() }));

import { buildShelf, type Tier } from './data';

const monthRows: Array<{ period: string; type: Tier }> = [
  { period: '2023_11', type: 'regular' },
  { period: '2023_11', type: 'plus' },
  { period: '2026_12', type: 'regular' },
];

const shelfFor = (roles: string[], ownedRows: typeof monthRows = []) =>
  buildShelf({ monthRows, ownedRows, roles, now: '2026_12' });

describe('полка месяцев', () => {
  it.each(['friend', 'admin', 'adminPlus', 'super'])(
    'роль %s владеет всеми архивами без записей об оплате',
    (role) => {
      for (const month of shelfFor([role])) {
        expect(month.owned).toEqual(month.offered);
        expect(month.locked).toBe(false);
      }
    },
  );

  it('обычный гоблин владеет только купленным', () => {
    const shelf = shelfFor(['preapproved'], [{ period: '2023_11', type: 'regular' }]);
    expect(shelf.map((month) => [month.period, month.owned])).toEqual([
      ['2026_12', []],
      ['2023_11', ['regular']],
    ]);
  });

  it('чужаку прошлые месяцы закрыты', () => {
    expect(shelfFor(['pending']).map((month) => [month.period, month.locked])).toEqual([
      ['2026_12', false],
      ['2023_11', true],
    ]);
  });
});
