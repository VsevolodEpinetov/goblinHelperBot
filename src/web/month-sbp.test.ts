import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('../db/client', () => ({ db: vi.fn() }));
vi.mock('./avatars', () => ({ readAvatars: vi.fn(), avatarUrl: vi.fn() }));
vi.mock('./sessions', async (original) => ({
  ...(await original<object>()),
  readSession: vi.fn(async () => ({ userId: 1 })),
  touchSession: vi.fn(),
}));
vi.mock('./data', async (original) => ({
  ...(await original<object>()),
  readGoblin: vi.fn(),
  readShelf: vi.fn(),
  readMonthReleases: vi.fn(async () => []),
}));
vi.mock('./collections', async (original) => ({
  ...(await original<object>()),
  botLink: vi.fn(async ({ start }: { start: string }) => `https://t.me/bot?start=${start}`),
}));

import { buildRoutes } from './api';
import { currentPeriod, readGoblin, readShelf } from './data';

const period = currentPeriod();

async function readTiers(input: { achievements: string[]; owned: string[] }) {
  vi.mocked(readGoblin).mockResolvedValue({
    roles: ['goblin'],
    approved: true,
    achievements: input.achievements,
  } as never);
  vi.mocked(readShelf).mockResolvedValue([
    { period, offered: ['regular', 'plus'], owned: input.owned, locked: false },
  ] as never);
  const handler = buildRoutes('1:token')['GET /api/month'];
  const reply = await handler?.({
    bearer: 'session',
    url: new URL(`http://lair/api/month?period=${period}`),
  } as never);
  const { tiers } = (reply as { body: { tiers: { priceRub: unknown; sbpUrl: unknown }[] } }).body;
  return tiers.map(({ priceRub, sbpUrl }) => ({ priceRub, sbpUrl }));
}

const link = (tier: string) => `https://t.me/bot?start=monsbp_${period}_${tier}`;

describe('GET /api/month: перевод по СБП', () => {
  beforeEach(() => {
    vi.stubEnv('SBP_PRICE_REGULAR_RUB', '');
    vi.stubEnv('SBP_PRICE_PLUS_RUB', '');
  });
  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it('с трофеем ссылка есть, даже когда цены в рублях не заданы', async () => {
    expect(await readTiers({ achievements: ['sbp_payment'], owned: [] })).toEqual([
      { priceRub: null, sbpUrl: link('regular') },
      { priceRub: null, sbpUrl: link('plus') },
    ]);
  });

  it('купленный архив ссылки не получает, доплата за расширенный получает', async () => {
    expect(await readTiers({ achievements: ['sbp_payment'], owned: ['regular'] })).toEqual([
      { priceRub: null, sbpUrl: null },
      { priceRub: null, sbpUrl: link('plus') },
    ]);
  });

  it('«Старожил» платит в рублях половину, остальные полную цену', async () => {
    vi.stubEnv('SBP_PRICE_REGULAR_RUB', '1200');
    vi.stubEnv('SBP_PRICE_PLUS_RUB', '3200');
    const prices = async (achievements: string[]) =>
      (await readTiers({ achievements, owned: [] })).map((tier) => tier.priceRub);
    expect(await prices(['sbp_payment', 'years_of_service'])).toEqual([600, 1600]);
    expect(await prices(['sbp_payment'])).toEqual([1200, 3200]);
  });

  it('без трофея ссылки нет', async () => {
    expect(await readTiers({ achievements: [], owned: [] })).toEqual([
      { priceRub: null, sbpUrl: null },
      { priceRub: null, sbpUrl: null },
    ]);
  });
});
