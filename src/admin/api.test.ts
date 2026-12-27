import { beforeEach, describe, expect, it, vi } from 'vitest';

const { roles, listAudit, readCollection, listCollections, saveCollection } = vi.hoisted(() => ({
  roles: { current: [] as string[] },
  listAudit: vi.fn(async (_query: unknown) => [] as unknown[]),
  readCollection: vi.fn(),
  listCollections: vi.fn(),
  saveCollection: vi.fn(),
}));

vi.mock('../core/bot', () => ({ bot: { telegram: {} } }));
vi.mock('../core/redis', () => ({ redis: {} }));
vi.mock('../db/client', () => ({
  db: () => ({ where: () => ({ first: async () => ({ first_name: 'Тест', username: 'test' }) }) }),
}));
vi.mock('../db/repos/user-roles', () => ({ getRolesForUser: async () => roles.current }));
vi.mock('../features/audit', () => ({ listAudit, recordAudit: vi.fn() }));
vi.mock('./auth', async (original) => ({
  ...(await original<typeof Auth>()),
  readSession: async () => 7,
  dropSession: vi.fn(),
}));
vi.mock('./actions', () => ({
  MANUAL_TROPHIES: ['sbp_payment'],
  decideApplication: vi.fn(),
  decideSbp: vi.fn(),
  grantScroll: vi.fn(),
  grantTrophy: vi.fn(),
  setMonth: vi.fn(),
  setRole: vi.fn(),
}));
vi.mock('./collections', () => ({
  COLLECTION_STATUSES: ['actual', 'archive', 'frozen', 'working', 'taken'],
  createCollection: vi.fn(async () => ({ id: 1 })),
  listCollections,
  readCollection,
  requestBuild: vi.fn(async () => ({})),
  saveCollection,
  setGuest: vi.fn(),
  setFills: vi.fn(async () => ({})),
  addClosure: vi.fn(async () => ({})),
  removeClosure: vi.fn(async () => ({})),
  collectionsOfPayments: vi.fn(),
  collectionsOfPerson: vi.fn(),
}));
vi.mock('./data');
vi.mock('./expulsions');
vi.mock('./rosters');
vi.mock('./titles');
vi.mock('./agent-queue', () => ({
  FEED_FILTERS: ['main', 'problems', 'all'],
  readAgentQueue: async () => ({ items: [] }),
  readFeed: async () => ({ items: [], more: false }),
  readHistory: async () => ({ runs: [] }),
}));
vi.mock('./agent-control', () => ({
  LANES: ['ship'],
  RULES: ['first', 'hold'],
  readControl: async () => ({ lanes: [] }),
  changeControl: async () => ({ lanes: [] }),
  setRule: async () => ({ lanes: [] }),
}));
vi.mock('./agent-requests', () => ({
  latestRechecks: async () => [],
  recentRechecks: async () => [],
  requestRecheck: async () => ({ id: 1 }),
}));
vi.mock('./sharing', () => ({ readSharingSnapshot: async () => Buffer.from('x') }));
vi.mock('./sharing-marks', () => ({
  listSharingMarks: async () => [],
  setSharingMark: async () => [],
  setMarkSource: async () => [],
  MARK_TIERS: ['regular', 'plus', 'collection'],
  MARK_SOURCES: ['k2m', 'mpe', 'sop', 'bunker'],
}));
vi.mock('./voting', () => ({
  readVoting: async () => ({ round: null }),
  addCandidate: async () => ({}),
  removeCandidate: async () => ({}),
  setCore: async () => ({}),
  launchRound: async () => ({}),
  closeRound: async () => ({}),
  approveRound: async () => ({}),
}));
vi.mock('./month-plan', () => ({
  PLAN_STATUSES: ['planned', 'waiting', 'available', 'uploaded', 'flawed', 'missing'],
  readPlan: async () => ({ rows: [] }),
  addPlanRow: async () => ({}),
  removePlanRow: async () => ({}),
  updatePlanRow: async () => ({}),
}));
vi.mock('./release-cover', () => ({
  readReleaseMedia: async () => ({ body: Buffer.from('x'), contentType: 'image/jpeg' }),
  replaceCoverWithUpload: async () => ({ post: 'none', reason: null }),
  retryPostCover: async () => ({ post: 'none', reason: null }),
  renameRelease: async () => ({
    post: 'none',
    reason: null,
    collections: { replaced: 0, failed: [] },
  }),
}));

import { buildRoutes } from './api';
import { accessFor } from './auth';
import type * as Auth from './auth';
import { HttpError, type RequestContext } from './http';

const routes = buildRoutes();

/** Голосования и план месяца: всё, что открыто ведущему опросов без других ролей. */
const VOTING_ROUTES = [
  'GET /api/me',
  'GET /api/voting',
  'POST /api/voting/candidate',
  'POST /api/voting/core',
  'POST /api/voting/launch',
  'POST /api/voting/close',
  'POST /api/voting/approve',
  'GET /api/plan',
  'POST /api/plan/add',
  'POST /api/plan/remove',
  'POST /api/plan/update',
];
const POLL_ACTIONS = VOTING_ROUTES.filter((route) => route.startsWith('POST /api/voting/'));

/** Всё, что открыто архивариусу. Любой другой маршрут обязан отвечать ему «нет такого адреса». */
const ARCHIVE_ROUTES = new Set([
  'GET /api/me',
  'GET /api/releases',
  'GET /api/release',
  'GET /api/release/media',
  'POST /api/release/cover',
  'POST /api/release/cover/post',
  'POST /api/release/rename',
  'GET /api/sharing',
  'GET /api/sharing/marks',
  'POST /api/sharing/mark',
  'POST /api/sharing/mark/source',
  'GET /api/collections',
  'GET /api/collection',
  'POST /api/collection/create',
  'POST /api/collection/save',
  'POST /api/collection/build',
  'POST /api/collection/fill',
  'POST /api/collection/skip',
  'POST /api/collection/closure',
  'GET /api/journal',
  'GET /api/queue',
  'GET /api/queue/item',
  'GET /api/queue/feed',
  'POST /api/recheck',
  ...VOTING_ROUTES,
]);
const SESSION_ROUTES = new Set(['POST /api/session', 'POST /api/logout']);

const call = (
  route: string,
  input: { query?: string; body?: unknown; door?: RequestContext['door'] } = {},
) =>
  routes[route]!({
    req: {} as RequestContext['req'],
    url: new URL(`http://admin${route.split(' ')[1]}?${input.query ?? 'id=1'}`),
    body: input.body ?? {},
    sessionToken: 'session',
    remoteAddress: 'test',
    door: input.door ?? 'private',
  });

const failure = async (run: Promise<unknown>): Promise<unknown> =>
  run.then(
    () => null,
    (err) => err,
  );

const card = {
  id: 1,
  studio: 'Studio',
  subscribers: 120,
  priceStars: 500,
  priceRub: 650,
  seatLimit: 40,
  listed: true,
  guests: [
    { userId: 5, name: 'Гость', username: null, source: 'stars', joined: true, grantedAt: '' },
  ],
  roster: { chatId: '-1', people: [{ id: 5 }] },
};

beforeEach(() => {
  roles.current = ['archivist'];
  listAudit.mockClear();
  saveCollection.mockReset();
  readCollection.mockResolvedValue(card);
  listCollections.mockResolvedValue([card]);
});

describe('уровни доступа', () => {
  it('совет — super, архив — archivist, остальным входа нет', () => {
    expect(accessFor(['super'])).toBe('council');
    expect(accessFor(['archivist'])).toBe('archive');
    expect(accessFor(['super', 'archivist'])).toBe('council');
    expect(accessFor(['admin', 'adminPlus', 'goblin'])).toBeNull();
    expect(accessFor(['adminPolls'])).toBe('polls');
  });
});

describe('ведущий опросов', () => {
  beforeEach(() => {
    roles.current = ['adminPolls'];
  });

  it.each(
    Object.keys(routes).filter(
      (route) => !VOTING_ROUTES.includes(route) && !SESSION_ROUTES.has(route),
    ),
  )('%s ему закрыт', async (route) => {
    expect(await failure(call(route))).toMatchObject({ status: 404, code: 'not_found' });
  });

  it.each(POLL_ACTIONS)('%s ему открыт', async (route) => {
    expect(
      await failure(call(route, { body: { period: '2026_12', name: 'X', on: true, winners: [] } })),
    ).toBeNull();
  });

  it('ходит через дверь за Cloudflare', async () => {
    expect(
      await failure(call('GET /api/voting', { query: 'period=2026_12', door: 'public' })),
    ).toBeNull();
  });

  it.each(POLL_ACTIONS)('%s открыт совету и без роли adminPolls', async (route) => {
    roles.current = ['super'];
    expect(
      await failure(call(route, { body: { period: '2026_12', name: 'X', on: true, winners: [] } })),
    ).toBeNull();
  });
});

describe('архивариус', () => {
  const closed = Object.keys(routes).filter(
    (route) => !ARCHIVE_ROUTES.has(route) && !SESSION_ROUTES.has(route),
  );

  it('список открытых маршрутов совпадает с настоящими', () => {
    for (const route of ARCHIVE_ROUTES) expect(Object.keys(routes)).toContain(route);
    expect(closed.length).toBeGreaterThan(15);
  });

  it.each(closed)('%s отвечает как несуществующий адрес', async (route) => {
    const err = await failure(call(route));
    expect(err).toBeInstanceOf(HttpError);
    expect(err).toMatchObject({ status: 404, code: 'not_found', userMessage: undefined });
  });

  it.each([...ARCHIVE_ROUTES])('%s открыт', async (route) => {
    const err = await failure(call(route, { body: Buffer.from('image') }));
    // «Релиз не найден» с пояснением — ответ самого раздела; закрытый адрес отвечает без пояснения.
    if (err instanceof HttpError) {
      if (err.status === 404) expect(err.userMessage).toBeDefined();
    } else expect(err).toBeNull();
  });

  it('видит коллекцию без людей, цен и числа подписчиков', async () => {
    const reply = (await call('GET /api/collection')) as { body: typeof card };
    expect(reply.body).toMatchObject({
      studio: 'Studio',
      subscribers: null,
      priceStars: null,
      priceRub: null,
      seatLimit: null,
      guests: [],
      roster: null,
    });
    const list = (await call('GET /api/collections')) as { body: { items: Array<typeof card> } };
    expect(list.body.items[0]).toMatchObject({ subscribers: null, priceStars: null });
  });

  it('не может менять продажу коллекции', async () => {
    for (const sale of [{ priceStars: 1 }, { priceRub: 1 }, { seatLimit: 1 }, { listed: true }]) {
      const err = await failure(call('POST /api/collection/save', { body: { id: 1, ...sale } }));
      expect(err).toMatchObject({ status: 400 });
    }
    expect(saveCollection).not.toHaveBeenCalled();
  });

  it('ведёт коллекцию: статус, имена, автопополнение', async () => {
    saveCollection.mockResolvedValue(card);
    const body = { id: 1, status: 'working', aliases: ['Other'], autoFill: true };
    const reply = (await call('POST /api/collection/save', { body })) as { body: typeof card };
    expect(saveCollection).toHaveBeenCalledWith({ actorId: 7, ...body });
    expect(reply.body.guests).toEqual([]);
  });

  it('в журнале видит только свои разделы и без записей о людях', async () => {
    listAudit.mockResolvedValue([
      {
        id: 1,
        kind: 'collections',
        action: 'collection.save',
        detail: { studio: 'S', priceStars: 9 },
      },
    ]);
    const reply = (await call('GET /api/journal', { query: '' })) as {
      body: { items: Array<{ detail: Record<string, unknown> }> };
    };
    expect(listAudit).toHaveBeenCalledWith(
      expect.objectContaining({
        kinds: ['releases', 'sharing', 'collections', 'voting'],
        exceptActions: ['collection.guest_add', 'collection.guest_remove'],
      }),
    );
    expect(reply.body.items[0]!.detail).toEqual({ studio: 'S' });
  });

  it('чужой раздел журнала и журнал по человеку пусты', async () => {
    for (const query of ['kind=sbp', 'kind=roles', 'member=5', 'kind=releases&member=5']) {
      expect(await call('GET /api/journal', { query })).toEqual({ body: { items: [] } });
    }
    expect(listAudit).not.toHaveBeenCalled();
  });
});

describe('совет', () => {
  it('проходит в закрытые для архивариуса разделы и видит коллекцию целиком', async () => {
    roles.current = ['super'];
    const err = await failure(call('GET /api/members'));
    expect(err).toBeNull();
    const reply = (await call('GET /api/collection')) as { body: typeof card };
    expect(reply.body.priceStars).toBe(500);
    expect(reply.body.guests).toHaveLength(1);
  });

  it('через дверь за Cloudflare не проходит: её сессия там не действует', async () => {
    roles.current = ['super'];
    expect(await failure(call('GET /api/me', { door: 'public' }))).toMatchObject({ status: 401 });
    expect(await failure(call('GET /api/members', { door: 'public' }))).toMatchObject({
      status: 401,
    });
  });

  it('архивариус через дверь за Cloudflare работает как обычно', async () => {
    roles.current = ['archivist'];
    expect(await failure(call('GET /api/releases', { door: 'public' }))).toBeNull();
    expect(await failure(call('GET /api/members', { door: 'public' }))).toMatchObject({
      status: 404,
    });
  });

  it('без роли сессия гаснет', async () => {
    roles.current = ['goblin'];
    expect(await failure(call('GET /api/releases'))).toMatchObject({ status: 401 });
  });
});
