import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('../../db/client', () => ({ db: vi.fn() }));
vi.mock('../achievements/service', () => ({ getUserAchievements: vi.fn(async () => []) }));
vi.mock('../../shared/achievements', () => ({
  canPayViaSbp: () => true,
  hasYearsOfService: () => true,
}));
vi.mock('../onboarding/menus', () => ({ homeButton: vi.fn() }));
vi.mock('../payments', () => ({ SBP_SCENE_ID: 'sbp' }));
vi.mock('./repo', () => ({
  getSubscriptionStatus: vi.fn(async () => ({ hasPlus: false, hasRegular: false })),
}));
vi.mock('./pricing', () => ({
  sbpAmountRub: ({ kind, yearsOfService }: { kind: string; yearsOfService: boolean }) =>
    (kind === 'old' ? 3600 : 1200) / (yearsOfService ? 2 : 1),
}));
vi.mock('../../core/config', () => ({ featureConfig: () => ({ adminNotificationsChat: '-1' }) }));

import { planMonthSbp } from './sbp-start';

describe('цена месяца по СБП', () => {
  beforeEach(() => void vi.useFakeTimers({ now: new Date('2026-12-24T09:00:00Z') }));
  afterEach(() => void vi.useRealTimers());

  it.each([
    ['2026_11', 'old', 1800],
    ['2026_12', 'sub', 600],
    ['2027_01', 'sub', 600],
    ['2027_02', 'sub', 600],
  ])('%s: %s', async (period, kind, amount) => {
    const plan = await planMonthSbp({ userId: 1, period, tier: 'regular' });
    expect(plan).toMatchObject({ ok: true, draft: { kind, amount } });
  });
});
