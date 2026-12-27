import { CHAT_XP_LIMITS } from '../core/middleware/xp-on-message';
import { logger } from '../core/observability';
import { db } from '../db/client';
import { readDeferral } from '../features/dues/service';
import { service as invitations } from '../features/invitations/service';
import { getKickstarterFiles, hasUserPurchased } from '../features/kickstarters/repo';
import { purchaseWithScroll, XP_FOR_KICKSTARTER_PURCHASE } from '../features/kickstarters/service';
import { XP_FOR_UPGRADE, xpForSubscriptionPayment } from '../features/payments/service';
import {
  joinRaidAndAward,
  leaveRaidAtomic,
  XP_FOR_COMPLETE,
  XP_FOR_CREATE,
  XP_FOR_JOIN,
} from '../features/raids/service';
import { chooseScroll, SCROLLS, type ScrollKind } from '../features/scrolls/rewards';
import {
  basePrice,
  isTestUser,
  oldBasePrice,
  sbpAmountRub,
  upgradeBaseDelta,
} from '../features/subscriptions/pricing';
import { canPayViaSbp, hasYearsOfService } from '../shared/achievements';
import { TIERS } from '../shared/loyalty-config';
import { isHistoricalPeriod, parsePeriod } from '../shared/period';
import { computePrice } from '../shared/pricing';
import { hasAllArchiveAccess, isStaff } from '../shared/user-status';

import { readAvatars } from './avatars';
import {
  askCollectionAccess,
  botLink,
  buyCollection,
  enterCollection,
  listCollectionTiles,
  readCollectionShelf,
  type DoorReply,
} from './collections';
import {
  currentPeriod,
  daysLeftInMonth,
  ensureUser,
  periodTitle,
  readBag,
  readBoard,
  readDigestPref,
  readFreshReleases,
  readGoblin,
  readKickstarter,
  readKickstarters,
  readMonthCovers,
  readMonthReleases,
  readRaid,
  readRaids,
  readShelf,
  readStoredLook,
  readTrophyDates,
  type RaidCard,
  type Tier,
  writeDigestPref,
  writeLook,
  type GoblinState,
} from './data';
import { announceTrophies, announceXp, refreshRaidCard, sendKickstarterFiles } from './effects';
import type { Handler, JsonReply } from './http';
import { checkInitData, deriveSecret } from './init-data';
import { createInvoiceLink } from './invoice-link';
import {
  BADGE_SLOTS,
  badgeTitles,
  checkLookChoice,
  earnedBadges,
  reachedFrames,
  resolveLook,
  trophyCards,
} from './look';
import {
  claimInitData,
  createSession,
  readSession,
  setSessionView,
  touchSession,
  type Session,
} from './sessions';
import { GOBLIN_KINDS, listGoblins, readViewTarget, type GoblinKind } from './view-as';

const FRESH_DAYS = 7;

const isScrollKind = (id: string): id is ScrollKind => id in SCROLLS;

/**
 * Маршруты мини-апки. Всё, что решает про деньги и доступ, считается здесь:
 * клиент присылает только «какой месяц», но никогда «мне можно» или «сколько стоит».
 */

type MemberGate =
  | { ok: true; session: Session; roles: string[]; staff: boolean; sbp: boolean }
  | { ok: false; reply: JsonReply };

const deny = (reason: string, status = 401): JsonReply => ({ status, body: { error: reason } });

// Сбои телеграма — 503, а не 502: ответ 502 Cloudflare подменяет своей страницей, и клиент
// не узнаёт, что случилось.
const DOOR_STATUS: Record<Exclude<DoorReply['status'], 'ok'>, number> = {
  no_collection: 404,
  no_access: 403,
  not_for_sale: 409,
  sold_out: 409,
  failed: 503,
};

const doorReply = (reply: DoorReply): JsonReply =>
  reply.status === 'ok'
    ? { body: { url: reply.url } }
    : deny(reply.status, DOOR_STATUS[reply.status]);

/** Действия, которые не идут ни за чей счёт, поэтому открыты и при просмотре чужими глазами. */
const OPEN_WHILE_VIEWING = new Set(['POST /api/auth', 'POST /api/view-as']);

export function buildRoutes(
  botToken: string,
  viewerIds: ReadonlySet<number> = new Set(),
): Record<string, Handler> {
  const secret = deriveSecret(botToken);

  /** Право смотреть чужими глазами сверяется на каждом запросе: убрали из списка — режим гаснет. */
  const isViewing = (session: Session): session is Session & { viewAs: number } =>
    session.viewAs !== undefined && viewerIds.has(session.userId);

  /** Сессия, в которой на месте вошедшего стоит тот, чьими глазами он смотрит. */
  async function seenThrough(session: Session): Promise<Session> {
    if (!isViewing(session)) return session;
    const target = await readViewTarget(session.viewAs);
    if (!target) return session;
    return {
      ...session,
      userId: target.id,
      username: target.username,
      firstName: target.firstName,
    };
  }

  /** Общее начало защищённых маршрутов: сессия → свежие роли из базы. */
  async function withGoblin(bearer: string | undefined) {
    const viewer = await readSession(bearer);
    if (!viewer || !bearer) return null;
    await touchSession(bearer);
    const session = await seenThrough(viewer);
    const goblin = await readGoblin(session.userId);
    return { session, goblin, viewer };
  }

  /** Вошедший, которому можно смотреть чужими глазами; остальным этих маршрутов как бы нет. */
  async function withViewer(bearer: string | undefined): Promise<Session | null> {
    const viewer = await readSession(bearer);
    if (!viewer || !bearer || !viewerIds.has(viewer.userId)) return null;
    await touchSession(bearer);
    return viewer;
  }

  /**
   * Чужими глазами только смотрят: покупка, свиток или рейд ушли бы за счёт другого гоблина.
   * Закрыто всё, что не перечислено в OPEN_WHILE_VIEWING, — новый POST закрыт по умолчанию.
   */
  function viewOnly(routes: Record<string, Handler>): Record<string, Handler> {
    const guarded: Record<string, Handler> = {};
    for (const [key, handler] of Object.entries(routes)) {
      guarded[key] =
        key.startsWith('GET ') || OPEN_WHILE_VIEWING.has(key)
          ? handler
          : async (ctx) => {
              const session = await readSession(ctx.bearer);
              if (session && isViewing(session)) return deny('view_only', 403);
              return handler(ctx);
            };
    }
    return guarded;
  }

  /** Кикстартеры и рейды — логово для своих. Неоплаченный текущий месяц его не закрывает. */
  async function withMember(bearer: string | undefined): Promise<MemberGate> {
    const found = await withGoblin(bearer);
    if (!found) return { ok: false, reply: deny('no_session') };
    if (!found.goblin.approved) {
      return { ok: false, reply: deny('locked', 403) };
    }
    return {
      ok: true,
      session: found.session,
      roles: found.goblin.roles,
      staff: isStaff(found.goblin.roles),
      sbp: canPayViaSbp(found.goblin.achievements),
    };
  }

  function priceFor(input: {
    period: string;
    tier: Tier;
    goblin: { achievements: string[] };
    userId: number;
    /** Расширенный поверх своего обычного в текущем месяце: платится только разница, как в боте. */
    upgrade: boolean;
  }) {
    const today = parsePeriod(currentPeriod());
    const target = parsePeriod(input.period);
    const past = isHistoricalPeriod(target, today);
    const tierBase = past ? oldBasePrice(input.tier) : basePrice(input.tier);
    const base = input.upgrade ? upgradeBaseDelta() : tierBase;
    const price = computePrice({
      basePrice: base,
      yearsOfService: input.goblin.achievements.includes('years_of_service'),
      isTestUser: isTestUser(input.userId),
    });
    return { base, final: price.final, discount: price.discountPercent };
  }

  /** Как в боте: расширение за разницу — только в текущем месяце и только поверх своего обычного. */
  function isUpgrade(input: { period: string; tier: Tier; owned: readonly Tier[] }): boolean {
    if (input.tier !== 'plus' || input.owned.includes('plus')) return false;
    if (!input.owned.includes('regular')) return false;
    return !isHistoricalPeriod(parsePeriod(input.period), parsePeriod(currentPeriod()));
  }

  return viewOnly({
    /** Обмен подписи телеграма на сессию. Подпись одноразовая. */
    'POST /api/auth': async ({ body }) => {
      const initData =
        typeof body === 'object' && body !== null && 'initData' in body
          ? String((body as { initData: unknown }).initData ?? '')
          : '';

      const checked = checkInitData({ initData, secret });
      if (!checked.ok) return deny(`init_data_${checked.reason}`);

      // Ту же подпись второй раз на сессию не меняем.
      if (!(await claimInitData(checked.hash))) return deny('init_data_replayed');

      await ensureUser({
        id: checked.user.id,
        username: checked.user.username,
        firstName: checked.user.firstName,
        lastName: checked.user.lastName,
      });

      const { token, ttl } = await createSession(checked.user);
      const goblin = await readGoblin(checked.user.id);

      return {
        body: {
          token,
          ttl,
          canViewAs: viewerIds.has(checked.user.id),
          goblin: {
            id: checked.user.id,
            name: checked.user.firstName ?? checked.user.username ?? 'гоблин',
            approved: goblin.approved,
            paidCurrent: goblin.paidCurrent,
          },
        },
      };
    },

    /** Кто я: ранг, опыт, трофеи, права. Роли читаются заново, не из токена. */
    'GET /api/me': async ({ bearer }) => {
      const found = await withGoblin(bearer);
      if (!found) return deny('no_session');
      const { session, goblin, viewer } = found;

      return {
        body: {
          // Есть только у того, кому можно смотреть чужими глазами; active — смотрит ли сейчас.
          viewAs: viewerIds.has(viewer.userId)
            ? { active: session.userId !== viewer.userId }
            : null,
          id: session.userId,
          name: session.firstName ?? session.username ?? 'гоблин',
          username: session.username ?? null,
          approved: goblin.approved,
          paidCurrent: goblin.paidCurrent,
          // Плашка «месяц не оплачен»: только принятым, кто за него ещё не платил и без отсрочки.
          due:
            goblin.approved &&
            !goblin.paidCurrent &&
            !(await readDeferral(session.userId, currentPeriod()))
              ? { first: !goblin.everPaid, daysLeft: daysLeftInMonth() }
              : null,
          // Чужака мини-апка отправляет в бота на обряд: имя бота у стенда и прода разное.
          botUrl: await botLink({ botToken }),
          rank: {
            tier: goblin.tierName,
            title: goblin.tierTitle,
            level: goblin.level,
            xp: goblin.xp,
            xpToNext: goblin.xpToNext,
            nextTierAt: goblin.nextTierAt,
          },
          achievements: goblin.achievements,
          prefs: { weeklyDigest: await readDigestPref(session.userId) },
          look: await lookBody({ userId: session.userId, goblin }),
          trophies: trophyCards(await readTrophyDates(session.userId)),
        },
      };
    },

    /** Кого можно выбрать: поиск по имени, нику и id, отбор по тому, как гоблин видит логово. */
    'GET /api/view-as/goblins': async ({ bearer, url }) => {
      const viewer = await withViewer(bearer);
      if (!viewer) return deny('not_found', 404);
      const kindRaw = url.searchParams.get('kind') ?? 'all';
      const kind = GOBLIN_KINDS.find((known) => known === kindRaw) ?? ('all' satisfies GoblinKind);
      const query = (url.searchParams.get('q') ?? '').slice(0, 64);
      return { body: await listGoblins({ query, kind }) };
    },

    /** Выбрать, чьими глазами смотреть; пустой id — снова своими. */
    'POST /api/view-as': async ({ bearer, body }) => {
      const viewer = await withViewer(bearer);
      if (!viewer || !bearer) return deny('not_found', 404);
      const raw = readField(body, 'id');
      if (raw === '') {
        await setSessionView({ token: bearer, viewAs: null });
        return { body: { viewing: null } };
      }
      const target = await readViewTarget(Number(raw));
      if (!target) return deny('no_goblin', 404);
      const own = target.id === viewer.userId;
      await setSessionView({ token: bearer, viewAs: own ? null : target.id });
      logger.info({ viewer: viewer.userId, target: target.id }, 'web: взгляд чужими глазами');
      return { body: { viewing: own ? null : target.id } };
    },

    /** Облик: рамка из пройденных ступеней и до трёх заработанных печатей. */
    'POST /api/look': async ({ bearer, body }) => {
      const found = await withGoblin(bearer);
      if (!found) return deny('no_session');
      const fields = (typeof body === 'object' && body !== null ? body : {}) as Record<
        string,
        unknown
      >;
      const checked = checkLookChoice({
        frame: fields.frame,
        badges: fields.badges,
        xp: found.goblin.xp,
        achievements: found.goblin.achievements,
      });
      if (!checked.ok) return { status: 400, body: { error: checked.error } };
      await writeLook({ userId: found.session.userId, look: checked.look });
      return { body: await lookBody({ userId: found.session.userId, goblin: found.goblin }) };
    },

    /** Подписка на недельную сводку. Отписка тут же, без переписки с ботом (P74). */
    'POST /api/prefs': async ({ bearer, body }) => {
      const found = await withGoblin(bearer);
      if (!found) return deny('no_session');
      const value = readField(body, 'weeklyDigest');
      if (value !== 'true' && value !== 'false')
        return { status: 400, body: { error: 'bad_request' } };
      await writeDigestPref({ userId: found.session.userId, enabled: value === 'true' });
      return { body: { weeklyDigest: value === 'true' } };
    },

    /** Один месяц: оба тарифа, что дают и сколько стоят. */
    'GET /api/month': async ({ bearer, url }) => {
      const found = await withGoblin(bearer);
      if (!found) return deny('no_session');
      const { session, goblin } = found;

      const period = url.searchParams.get('period') ?? '';
      if (!/^\d{4}_\d{2}$/.test(period)) return { status: 400, body: { error: 'bad_period' } };

      const months = await readShelf({ userId: session.userId, roles: goblin.roles });
      const month = months.find((item) => item.period === period);
      if (!month) return { status: 404, body: { error: 'no_month' } };
      if (month.locked) return { status: 403, body: { error: 'locked' } };

      const past = isHistoricalPeriod(parsePeriod(period), parsePeriod(currentPeriod()));
      // СБП открыт только трофеем — решение Q5.
      const sbpAvailable = canPayViaSbp(goblin.achievements);
      const tiers = await Promise.all(
        month.offered.map(async (tier) => {
          const owned = month.owned.includes(tier);
          const upgrade = isUpgrade({ period, tier, owned: month.owned });
          const price = priceFor({ period, tier, goblin, userId: session.userId, upgrade });
          const priceRub =
            sbpAvailable && !owned
              ? (sbpAmountRub({
                  tier,
                  kind: past ? 'old' : 'sub',
                  upgrade,
                  yearsOfService: hasYearsOfService(goblin.achievements),
                }) ?? null)
              : null;
          return {
            tier,
            owned,
            upgrade,
            price: price.final,
            wasPrice: price.discount > 0 ? price.base : null,
            xp: upgrade ? XP_FOR_UPGRADE : xpForSubscriptionPayment(past ? 'old' : 'sub', tier),
            gives: upgrade
              ? ['Второй канал месяца — навсегда']
              : tier === 'plus'
                ? ['Оба канала месяца навсегда']
                : ['Канал месяца навсегда'],
            canBuy: !owned && goblin.approved,
            // Скрин перевода принимает бот: в мини-апке чата нет.
            priceRub,
            // Цена в рублях необязательна (SBP_PRICE_*_RUB): без неё кнопка остаётся, как в боте.
            sbpUrl:
              sbpAvailable && !owned
                ? await botLink({ botToken, start: `monsbp_${period}_${tier}` })
                : null,
          };
        }),
      );

      return {
        body: {
          period: month.period,
          title: month.title,
          isCurrent: month.isCurrent,
          tiers,
          sbpAvailable,
          // Что внутри месяца видно и до покупки: это и есть витрина. Ссылка на пост —
          // только купившему: остальных канал всё равно не пустит.
          releases: await readMonthReleases({ period: month.period, owned: month.owned }),
        },
      };
    },

    /** Витрина: месяцы, цены и что с ними можно делать. */
    'GET /api/shelf': async ({ bearer }) => {
      const found = await withGoblin(bearer);
      if (!found) return deny('no_session');
      const { session, goblin } = found;

      const months = await readShelf({ userId: session.userId, roles: goblin.roles });
      const covers = await readMonthCovers(months.map((month) => month.period));
      const shelf = months.map((month) => ({
        period: month.period,
        title: month.title,
        isCurrent: month.isCurrent,
        locked: month.locked,
        covers: covers.get(month.period) ?? [],
        tiers: month.offered.map((tier) => {
          const owned = month.owned.includes(tier);
          const price = priceFor({
            period: month.period,
            tier,
            goblin,
            userId: session.userId,
            upgrade: isUpgrade({ period: month.period, tier, owned: month.owned }),
          });
          return {
            tier,
            owned,
            // Цену запертого месяца не показываем: сперва текущий.
            price: month.locked ? null : price.final,
            wasPrice: month.locked || price.discount === 0 ? null : price.base,
            canBuy: !owned && !month.locked && goblin.approved,
          };
        }),
      }));

      return {
        body: {
          current: currentPeriod(),
          unlocked: goblin.approved,
          months: shelf,
          fresh: await readFreshReleases({
            period: currentPeriod(),
            since: new Date(Date.now() - FRESH_DAYS * 86_400_000),
          }),
        },
      };
    },

    /** Инвентарь: что лежит у гоблина в инвентаре. Пока только свитки. */
    'GET /api/bag': async ({ bearer }) => {
      const found = await withGoblin(bearer);
      if (!found) return deny('no_session');
      const items = await readBag(found.session.userId);
      return {
        body: {
          slots: 12,
          // Виды, которых нет в справочнике, не показываем: потратить их нельзя.
          items: items
            .filter((item) => isScrollKind(item.scrollId))
            .map((item) => {
              const kind = item.scrollId as ScrollKind;
              return {
                id: kind,
                title: SCROLLS[kind].title,
                amount: item.amount,
                rarity: kind,
                capStars: SCROLLS[kind].capStars,
              };
            }),
        },
      };
    },

    /** Доска почёта: топ за неделю и за всё время, обе сразу — переключение без запроса. */
    'GET /api/board': async ({ bearer }) => {
      const found = await withGoblin(bearer);
      if (!found) return deny('no_session');
      // Имена на доске видят только свои.
      if (!found.goblin.approved) return { status: 403, body: { error: 'locked' } };
      const userId = found.session.userId;
      const [week, allTime] = await Promise.all([
        readBoard({ userId, since: new Date(Date.now() - FRESH_DAYS * 86_400_000) }),
        readBoard({ userId, since: null }),
      ]);
      return { body: { week, allTime } };
    },

    /**
     * Лестница рангов и за что капает опыт. Цифры берутся из тех же констант,
     * которыми бот начисляет опыт, — лестница не может разойтись с начислением.
     */
    'GET /api/ranks': async ({ bearer }) => {
      const found = await withGoblin(bearer);
      if (!found) return deny('no_session');
      return {
        body: {
          tiers: TIERS.map((tier) => ({
            name: tier.name,
            title: tier.displayName,
            xpMin: tier.xpMin,
            xpMax: tier.xpMax,
            levels: tier.levels,
            levelStep: tier.levelStep ?? null,
          })),
          sources: [
            { label: 'Расширенный месяц', xp: xpForSubscriptionPayment('sub', 'plus') },
            { label: 'Обычный месяц', xp: xpForSubscriptionPayment('sub', 'regular') },
            { label: 'Апгрейд до расширенного', xp: XP_FOR_UPGRADE },
            { label: 'Месяц из архива', xp: xpForSubscriptionPayment('old', 'regular') },
            { label: 'Кикстартер', xp: XP_FOR_KICKSTARTER_PURCHASE },
            { label: 'Довести свой рейд', xp: XP_FOR_COMPLETE },
            { label: 'Собрать рейд', xp: XP_FOR_CREATE },
            { label: 'Пойти в рейд', xp: XP_FOR_JOIN },
            {
              label: 'Сообщение в группе',
              xp: CHAT_XP_LIMITS.perMessage,
              note: `не больше ${CHAT_XP_LIMITS.daily} в день и ${CHAT_XP_LIMITS.weekly} в неделю`,
            },
          ],
        },
      };
    },

    /** Список кикстартеров: что открыто к выкупу и что уже взято. */
    'GET /api/collections': async ({ bearer }) => {
      const gate = await withMember(bearer);
      if (!gate.ok) return gate.reply;
      return { body: { items: await listCollectionTiles({ sbp: gate.sbp }) } };
    },

    'GET /api/collection': async ({ bearer, url }) => {
      const gate = await withMember(bearer);
      if (!gate.ok) return gate.reply;
      const id = Number(url.searchParams.get('id'));
      if (!Number.isInteger(id) || id <= 0) return deny('bad_request', 400);
      const shelf = await readCollectionShelf({
        id,
        userId: gate.session.userId,
        staff: gate.staff,
        sbp: gate.sbp,
        botToken,
      });
      return shelf ? { body: shelf } : deny('no_collection', 404);
    },

    /** Взять ключ в канал коллекции: тем, кто купил доступ или кого впустил совет. */
    'POST /api/collection/enter': async ({ bearer, body }) => {
      const gate = await withMember(bearer);
      if (!gate.ok) return gate.reply;
      const id = readId(body);
      if (!id) return deny('bad_request', 400);
      return doorReply(
        await enterCollection({
          id,
          userId: gate.session.userId,
          staff: gate.staff,
          sbp: gate.sbp,
          botToken,
        }),
      );
    },

    /** Купить доступ в коллекцию за звёзды: право войти запишет бот по successful_payment. */
    'POST /api/buy/collection': async ({ bearer, body }) => {
      const gate = await withMember(bearer);
      if (!gate.ok) return gate.reply;
      const id = readId(body);
      if (!id) return deny('bad_request', 400);
      return doorReply(
        await buyCollection({
          id,
          userId: gate.session.userId,
          staff: gate.staff,
          sbp: gate.sbp,
          botToken,
        }),
      );
    },

    /** Попросить совет впустить в закрытую коллекцию. */
    'POST /api/collection/ask': async ({ bearer, body }) => {
      const gate = await withMember(bearer);
      if (!gate.ok) return gate.reply;
      const id = readId(body);
      if (!id) return deny('bad_request', 400);
      const reply = await askCollectionAccess({
        id,
        userId: gate.session.userId,
        staff: gate.staff,
        sbp: gate.sbp,
        botToken,
        who: { username: gate.session.username, firstName: gate.session.firstName },
      });
      if (reply.status === 'sent' || reply.status === 'already') return { body: reply };
      return deny(
        reply.status,
        reply.status === 'failed' ? 503 : reply.status === 'no_collection' ? 404 : 403,
      );
    },

    'GET /api/kickstarters': async ({ bearer }) => {
      const found = await withGoblin(bearer);
      if (!found) return deny('no_session');
      // Вторая экономика открыта только своим — как и всё, кроме витрины.
      if (!found.goblin.approved) return { status: 403, body: { error: 'locked' } };

      const [cards, bag] = await Promise.all([
        readKickstarters(found.session.userId),
        readBag(found.session.userId),
      ]);
      const balances = Object.fromEntries(bag.map((item) => [item.scrollId, item.amount]));
      return {
        body: {
          scrolls: { common: balances.common ?? 0, rare: balances.rare ?? 0 },
          commonCap: SCROLLS.common.capStars,
          items: cards.map((card) => {
            const choice = chooseScroll({ cost: card.cost, balances });
            return {
              id: card.id,
              name: card.name,
              creator: card.creator,
              cost: card.cost,
              owned: card.owned,
              cover: card.cover,
              link: card.link,
              launchedAt: card.launchedAt,
              backers: card.backers,
              blurb: card.blurb,
              ownedAt: card.ownedAt,
              files: card.files,
              // Какой свиток уйдёт, если выкупать сейчас; null — нечем.
              scroll: choice.ok ? choice.kind : null,
              // Каким свитком берётся в принципе — видно и без свитков на руках.
              needs: card.cost <= SCROLLS.common.capStars ? 'common' : 'rare',
            };
          }),
        },
      };
    },

    /** Личный ключ в канал своего месяца — тот же, что бот даёт после оплаты. */
    'POST /api/month/enter': async ({ bearer, body }) => {
      const gate = await withMember(bearer);
      if (!gate.ok) return gate.reply;
      const period = readField(body, 'period');
      const tier = readField(body, 'tier');
      if (!/^\d{4}_\d{2}$/.test(period) || (tier !== 'regular' && tier !== 'plus')) {
        return deny('bad_request', 400);
      }
      const userId = gate.session.userId;
      const months = await readShelf({ userId, roles: gate.roles });
      const month = months.find((item) => item.period === period);
      if (!month?.owned.includes(tier)) return deny('month_not_owned', 403);
      try {
        const key = await invitations.getOrCreateInvitationLink({ userId, period, type: tier });
        return key.status === 'no_chat' ? deny('no_month', 404) : { body: { url: key.link } };
      } catch {
        return deny('failed', 503);
      }
    },

    /** Ключ в общую группу: тем, за кем числится хоть один архив. */
    'POST /api/group/enter': async ({ bearer }) => {
      const found = await withGoblin(bearer);
      if (!found) return deny('no_session');
      const { goblin, session } = found;
      if (!goblin.approved) return deny('locked', 403);
      if (!goblin.everPaid && !hasAllArchiveAccess(goblin.roles)) return deny('group_unpaid', 403);
      try {
        const key = await invitations.createMainGroupLink(session.userId);
        return key.status === 'created' ? { body: { url: key.link } } : deny('failed', 503);
      } catch {
        return deny('failed', 503);
      }
    },

    /** Купить месяц за звёзды: сервер считает цену и отдаёт ссылку-инвойс. */
    'POST /api/buy/month': async ({ bearer, body }) => {
      const found = await withGoblin(bearer);
      if (!found) return deny('no_session');
      const { session, goblin } = found;
      if (!goblin.approved) return deny('not_approved', 403);

      const period = readField(body, 'period');
      const tier = readField(body, 'tier');
      if (!/^\d{4}_\d{2}$/.test(period) || (tier !== 'regular' && tier !== 'plus')) {
        return { status: 400, body: { error: 'bad_request' } };
      }

      const months = await readShelf({ userId: session.userId, roles: goblin.roles });
      const month = months.find((item) => item.period === period);
      if (!month) return { status: 404, body: { error: 'no_month' } };
      if (month.locked) return { status: 403, body: { error: 'locked' } };
      if (!month.offered.includes(tier))
        return { status: 404, body: { error: 'tier_unavailable' } };
      if (month.owned.includes(tier)) return { status: 409, body: { error: 'already_owned' } };

      const today = parsePeriod(currentPeriod());
      const past = isHistoricalPeriod(parsePeriod(period), today);
      const upgrade = isUpgrade({ period, tier, owned: month.owned });
      const price = priceFor({ period, tier, goblin, userId: session.userId, upgrade });
      const tierWord = tier === 'plus' ? 'расширенный' : 'обычный';

      try {
        const url = await createInvoiceLink({
          botToken,
          // Тип платежа тот же, что у бота: прошлый месяц — 'old', текущий — 'sub',
          // расширение поверх своего обычного — 'upgrade' (оплачивается разница).
          payload: upgrade
            ? { t: 'upgrade', userId: session.userId, period }
            : past
              ? { t: 'old', userId: session.userId, period, tier }
              : { t: 'sub', userId: session.userId, period, tier },
          priceStars: price.final,
          title: upgrade
            ? `${periodTitle(period)} · расширение`
            : `${periodTitle(period)} · ${tierWord}`,
          description: upgrade
            ? 'Второй канал месяца поверх обычного. Доступ навсегда.'
            : tier === 'plus'
              ? 'Оба канала месяца. Доступ навсегда.'
              : 'Канал месяца. Доступ навсегда.',
        });
        return { body: { url } };
      } catch {
        return { status: 503, body: { error: 'invoice_failed' } };
      }
    },

    /** Купить кикстартер за звёзды. Выкуп свитком — отдельный путь, см. P79. */
    'POST /api/buy/kickstarter': async ({ bearer, body }) => {
      const found = await withGoblin(bearer);
      if (!found) return deny('no_session');
      const { session, goblin } = found;
      if (!goblin.approved) return deny('locked', 403);

      const idRaw = readField(body, 'id');
      const kickstarterId = Number(idRaw);
      if (!Number.isInteger(kickstarterId) || kickstarterId <= 0) {
        return { status: 400, body: { error: 'bad_request' } };
      }

      const kickstarter = await readKickstarter(session.userId, kickstarterId);
      if (!kickstarter) return { status: 404, body: { error: 'no_kickstarter' } };
      if (kickstarter.owned) return { status: 409, body: { error: 'already_owned' } };

      try {
        const url = await createInvoiceLink({
          botToken,
          payload: { t: 'ks', userId: session.userId, kickstarterId },
          priceStars: kickstarter.cost,
          title: kickstarter.name,
          description: 'Кикстартер логова. Файлы придут в личку от бота.',
        });
        return { body: { url } };
      } catch {
        return { status: 503, body: { error: 'invoice_failed' } };
      }
    },

    /** Выкуп кикстартера свитком: та же транзакция, что у кнопки в боте. */
    'POST /api/kickstarter/scroll': async ({ bearer, body }) => {
      const member = await withMember(bearer);
      if (!member.ok) return member.reply;
      const kickstarterId = readId(body);
      if (!kickstarterId) return { status: 400, body: { error: 'bad_request' } };

      const result = await purchaseWithScroll({
        userId: member.session.userId,
        kickstarterId,
      });
      if (result.status === 'not_found') return { status: 404, body: { error: 'no_kickstarter' } };
      if (result.status === 'insufficient_scrolls') {
        return { status: 409, body: { error: 'no_scrolls' } };
      }
      if (result.status === 'scroll_too_weak') {
        return { status: 409, body: { error: 'scroll_too_weak' } };
      }
      if (result.status === 'purchased') {
        announceTrophies({ userId: member.session.userId, source: 'kickstarter_purchase' });
      }
      // Повторный выкуп свиток не списывает, а файлы шлёт снова — как в боте.
      const delivery = await sendKickstarterFiles({
        userId: member.session.userId,
        fileIds: result.fileIds,
      });
      return { body: { status: result.status, ...delivery } };
    },

    /** Прислать файлы выкупленного кикстартера ещё раз. */
    'POST /api/kickstarter/files': async ({ bearer, body }) => {
      const member = await withMember(bearer);
      if (!member.ok) return member.reply;
      const kickstarterId = readId(body);
      if (!kickstarterId) return { status: 400, body: { error: 'bad_request' } };
      if (!(await hasUserPurchased(db, member.session.userId, kickstarterId))) {
        return { status: 403, body: { error: 'not_owned' } };
      }
      const files = await getKickstarterFiles(db, kickstarterId);
      const delivery = await sendKickstarterFiles({
        userId: member.session.userId,
        fileIds: files.map((file) => file.fileId),
      });
      return { body: delivery };
    },

    /** Рейды: открытые и те, где гоблин был или которые сам собирал. */
    'GET /api/raids': async ({ bearer }) => {
      const member = await withMember(bearer);
      if (!member.ok) return member.reply;
      const raids = await readRaids(member.session.userId);
      return { body: { raids } };
    },

    'POST /api/raid/join': async ({ bearer, body }) => {
      const member = await withMember(bearer);
      if (!member.ok) return member.reply;
      const raidId = readId(body);
      if (!raidId) return { status: 400, body: { error: 'bad_request' } };
      const raid = await readRaid(member.session.userId, raidId);
      if (!raid) return { status: 404, body: { error: 'no_raid' } };
      // Кнопку у закрытого рейда бот не рисует, а вебу нельзя верить на слово.
      if (raid.status !== 'open') return { status: 409, body: { error: 'raid_closed' } };

      const { session } = member;
      const { result, xp } = await joinRaidAndAward(raidId, {
        userId: session.userId,
        username: session.username ?? null,
        firstName: session.firstName ?? null,
        lastName: null,
      });
      if (xp) announceXp({ userId: session.userId, xp, source: 'raid_join' });
      if (result === 'joined') refreshRaidCard(raidId);
      return { body: { result, raid: await readRaidOrThrow(session.userId, raidId) } };
    },

    'POST /api/raid/leave': async ({ bearer, body }) => {
      const member = await withMember(bearer);
      if (!member.ok) return member.reply;
      const raidId = readId(body);
      if (!raidId) return { status: 400, body: { error: 'bad_request' } };
      const raid = await readRaid(member.session.userId, raidId);
      if (!raid) return { status: 404, body: { error: 'no_raid' } };
      if (raid.status !== 'open') return { status: 409, body: { error: 'raid_closed' } };

      const result = await leaveRaidAtomic(raidId, member.session.userId);
      if (result === 'left') refreshRaidCard(raidId);
      return {
        body: { result, raid: await readRaidOrThrow(member.session.userId, raidId) },
      };
    },
  });
}

async function readRaidOrThrow(userId: number, raidId: number): Promise<RaidCard> {
  const raid = await readRaid(userId, raidId);
  if (!raid) throw new Error(`raid ${raidId} vanished mid-request`);
  return raid;
}

function readId(body: unknown): number | null {
  const value = Number(readField(body, 'id'));
  return Number.isInteger(value) && value > 0 ? value : null;
}

/** Достаёт строковое поле из тела запроса, не доверяя его типу. */
/** Облик для профиля: что надето, что можно надеть и своё фото. */
async function lookBody(input: { userId: number; goblin: GoblinState }) {
  const [stored, avatars] = await Promise.all([
    readStoredLook(input.userId),
    readAvatars([input.userId]),
  ]);
  return {
    ...resolveLook({
      stored,
      currentTier: input.goblin.tierName,
      xp: input.goblin.xp,
      achievements: input.goblin.achievements,
    }),
    avatar: avatars.get(input.userId) ?? null,
    frames: reachedFrames(input.goblin.xp),
    earned: earnedBadges(input.goblin.achievements),
    badgeTitles: badgeTitles(),
    slots: BADGE_SLOTS,
  };
}

function readField(body: unknown, key: string): string {
  if (typeof body !== 'object' || body === null) return '';
  const value = (body as Record<string, unknown>)[key];
  return value == null ? '' : String(value);
}
