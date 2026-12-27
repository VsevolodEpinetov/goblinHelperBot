import { z } from 'zod';

import { bot } from '../core/bot';
import { db } from '../db/client';
import { getRolesForUser } from '../db/repos/user-roles';
import { listAudit, recordAudit, type AuditKind } from '../features/audit';
import { readDeferral } from '../features/dues/service';

import {
  MANUAL_TROPHIES,
  decideApplication,
  decideSbp,
  grantScroll,
  grantTrophy,
  setMonth,
  setRole,
} from './actions';
import { changeControl, LANES, readControl, RULES, setRule } from './agent-control';
import { FEED_FILTERS, readAgentQueue, readFeed, readHistory } from './agent-queue';
import { latestRechecks, recentRechecks, requestRecheck } from './agent-requests';
import {
  accessFor,
  consumeLoginToken,
  createSession,
  dropSession,
  readSession,
  runsPolls,
  type Access,
} from './auth';
import {
  COLLECTION_STATUSES,
  createCollection,
  listCollections,
  readCollection,
  requestBuild,
  saveCollection,
  setGuest,
  setFills,
  setSkip,
  addClosure,
  removeClosure,
  collectionsOfPayments,
  collectionsOfPerson,
  type CollectionItem,
} from './collections';
import {
  countApplications,
  countSbp,
  ownsSbpCollection,
  listApplications,
  listMembers,
  listMonths,
  listReleases,
  listSbp,
  ownedTiers,
  readApplication,
  readDesk,
  readMember,
  readRelease,
  readSbpProof,
  thisPeriod,
  periodShift,
} from './data';
import { deferChoices, deferMember, readDues, toggleReminders } from './dues';
import { expel, pardon, readExpulsion } from './expulsions';
import {
  HttpError,
  type BinaryReply,
  type Handler,
  type JsonReply,
  type RequestContext,
} from './http';
import { addPlanRow, PLAN_STATUSES, readPlan, removePlanRow, updatePlanRow } from './month-plan';
import {
  readReleaseMedia,
  renameRelease,
  replaceCoverWithUpload,
  retryPostCover,
} from './release-cover';
import { chatsOfPerson, listRosters, readRoster } from './rosters';
import { readSharingSnapshot } from './sharing';
import {
  listSharingMarks,
  MARK_SOURCES,
  MARK_TIERS,
  setMarkSource,
  setSharingMark,
} from './sharing-marks';
import { chatTitles } from './titles';
import {
  addCandidate,
  approveRound,
  closeRound,
  launchRound,
  readVoting,
  setCore,
  removeCandidate,
} from './voting';

interface Viewer {
  userId: number;
  access: Access;
  /** Ведущий опросов: запускает, закрывает и утверждает голосование. */
  runsPolls: boolean;
}

/** Роль читается из базы на каждом запросе: тот, с кого её сняли, выходит сразу, а не через 12 часов. */
async function viewerOf(ctx: RequestContext): Promise<Viewer> {
  const userId = await readSession(ctx.sessionToken);
  if (!userId) throw new HttpError(401, 'no_session');
  const roles = await getRolesForUser(db, userId);
  const access = accessFor(roles);
  if (!access) {
    await dropSession(ctx.sessionToken);
    throw new HttpError(401, 'no_session');
  }
  // Через дверь за Cloudflare ходят архивариусы и ведущие опросов: совет и его разделы остаются за VPN.
  if (ctx.door === 'public' && access === 'council') throw new HttpError(401, 'no_session');
  return { userId, access, runsPolls: runsPolls(roles) };
}

type Guarded = (ctx: RequestContext, viewer: Viewer) => Promise<JsonReply | BinaryReply>;

/**
 * Закрытый маршрут для того, кому он не положен, отвечает как несуществующий адрес:
 * по ответу не узнать, какие разделы в админке вообще есть.
 */
const allow =
  (levels: readonly Access[]) =>
  (run: Guarded): Handler =>
  async (ctx) => {
    const viewer = await viewerOf(ctx);
    if (!levels.includes(viewer.access)) throw new HttpError(404, 'not_found');
    return run(ctx, viewer);
  };

/** Люди, заявки, оплаты, роли, составы чатов — только совет. Так помечен любой маршрут по умолчанию. */
const council = allow(['council']);
/** Релизы, шеринг и коллекции без людей и цен — совет и архивариус. */
const archive = allow(['council', 'archive']);
/** Голосования и план месяца видят все, кого пускают в админку. */
const voting = allow(['council', 'archive', 'polls']);

function requirePolls(viewer: Viewer): void {
  if (!viewer.runsPolls) {
    throw new HttpError(
      403,
      'polls_only',
      'Это делает совет или ведущий опросов — нужна роль super или adminPolls',
    );
  }
}

/** Разделы журнала, которые видит архивариус, и действия в них, где названы люди. */
const ARCHIVE_AUDIT_KINDS = ['releases', 'sharing', 'collections', 'voting'] as const;
const ARCHIVE_HIDDEN_ACTIONS = ['collection.guest_add', 'collection.guest_remove'] as const;
const ARCHIVE_HIDDEN_DETAIL = ['listed', 'priceStars', 'priceRub', 'seatLimit'] as const;

/** Коллекция глазами архивариуса: состав и сборка есть, людей, цен и числа подписчиков нет. */
const withoutPeople = <Item extends CollectionItem>(item: Item): Item => ({
  ...item,
  subscribers: null,
  priceStars: null,
  priceRub: null,
  seatLimit: null,
  ...('guests' in item ? { guests: [], roster: null } : {}),
});

const COLLECTION_UPKEEP = {
  id: z.number().int().positive(),
  status: z.enum(COLLECTION_STATUSES).optional(),
  archivist: z.string().max(100).nullable().optional(),
  aliases: z.array(z.string().max(200)).max(20).optional(),
  autoFill: z.boolean().optional(),
};
const COLLECTION_SALE = {
  listed: z.boolean().optional(),
  priceStars: z.number().int().min(1).max(100000).nullable().optional(),
  priceRub: z.number().int().min(1).max(1000000).nullable().optional(),
  seatLimit: z.number().int().min(1).max(200000).nullable().optional(),
};

function parse<Schema extends z.ZodTypeAny>(schema: Schema, value: unknown): z.infer<Schema> {
  const result = schema.safeParse(value);
  if (!result.success) throw new HttpError(400, 'bad_request', 'Запрос не разобрать');
  return result.data;
}

const idParam = (url: URL): number =>
  parse(z.coerce.number().int().positive(), url.searchParams.get('id'));
const PERIOD = z.string().regex(/^\d{4}_(0[1-9]|1[0-2])$/);
const TIER = z.enum(['regular', 'plus']);
const AUDIT_KINDS = [
  'applications',
  'sbp',
  'roles',
  'months',
  'scrolls',
  'trophies',
  'releases',
  'sharing',
  'collections',
  'voting',
  'access',
] as const;

const COVER_UPLOAD_ROUTE = 'POST /api/release/cover';

/** Маршруты, которым тело приходит картинкой: HTTP-слой отдаёт его Buffer-ом. */
export const UPLOAD_ROUTES: ReadonlySet<string> = new Set([COVER_UPLOAD_ROUTE]);

export function buildRoutes(): Record<string, Handler> {
  return {
    /** Ссылка из лички меняется на сессию. Токен приходит в теле, а не в адресе: в логи он не попадёт. */
    'POST /api/session': async (ctx) => {
      const { token } = parse(z.object({ token: z.string().min(20).max(100) }), ctx.body);
      const userId = await consumeLoginToken(token);
      const access = userId ? accessFor(await getRolesForUser(db, userId)) : null;
      if (!userId || !access || (ctx.door === 'public' && access === 'council')) {
        throw new HttpError(
          401,
          'bad_link',
          'Ссылка устарела или уже использована — попроси новую',
        );
      }
      const session = await createSession(userId);
      await recordAudit({
        actorId: userId,
        kind: 'access',
        action: 'access.login',
        detail: { address: ctx.remoteAddress },
      });
      return { body: { ok: true }, setSession: session };
    },

    'POST /api/logout': async (ctx) => {
      await dropSession(ctx.sessionToken);
      return { body: { ok: true }, setSession: 'clear' };
    },

    'GET /api/me': voting(async (_ctx, viewer) => {
      const [user, roles] = await Promise.all([
        db('users').where('id', viewer.userId).first('first_name', 'username'),
        getRolesForUser(db, viewer.userId),
      ]);
      return {
        body: {
          id: viewer.userId,
          name: user?.first_name ?? user?.username ?? 'совет',
          roles,
          access: viewer.access,
          runsPolls: viewer.runsPolls,
          period: thisPeriod(),
        },
      };
    }),

    'GET /api/counts': council(async () => {
      const [applications, sbp, months] = await Promise.all([
        countApplications(),
        countSbp(),
        listMonths(),
      ]);
      const now = thisPeriod();
      const unbound = months.filter(
        (month) => month.period <= now && (!month.regular.chatId || !month.plus.chatId),
      ).length;
      return { body: { applications: applications.pending, sbp: sbp.pending, months: unbound } };
    }),

    'GET /api/desk': council(async () => {
      const [summary, applications, sbp, journal] = await Promise.all([
        readDesk(),
        listApplications('pending'),
        listSbp({ status: 'pending' }),
        listAudit({ limit: 5 }),
      ]);
      return { body: { summary, applications, sbp, journal } };
    }),

    'GET /api/applications': council(async (ctx) => {
      const status = parse(
        z.enum(['pending', 'approved', 'rejected']).default('pending'),
        ctx.url.searchParams.get('status') ?? undefined,
      );
      const [counts, items] = await Promise.all([countApplications(), listApplications(status)]);
      return { body: { counts, items } };
    }),

    'GET /api/application': council(async (ctx) => {
      const item = await readApplication(idParam(ctx.url));
      if (!item) throw new HttpError(404, 'not_found', 'Заявка не найдена');
      return { body: item };
    }),

    'POST /api/application/decide': council(async (ctx, viewer) => {
      const body = parse(
        z.object({ id: z.number().int().positive(), verdict: z.enum(['approve', 'reject']) }),
        ctx.body,
      );
      await decideApplication({ actorId: viewer.userId, ...body });
      return { body: { ok: true } };
    }),

    'GET /api/sbp': council(async (ctx) => {
      const status = parse(
        z.enum(['pending', 'completed', 'failed', 'closed']).default('pending'),
        ctx.url.searchParams.get('status') ?? undefined,
      );
      const [counts, items] = await Promise.all([countSbp(), listSbp({ status })]);
      return { body: { counts, items } };
    }),

    'GET /api/sbp/item': council(async (ctx) => {
      const [item] = await listSbp({ id: idParam(ctx.url) });
      if (!item) throw new HttpError(404, 'not_found', 'Перевод не найден');
      return {
        body: {
          ...item,
          owned: item.period
            ? await ownedTiers({ userId: item.person.id, period: item.period })
            : [],
          ownsCollection: await ownsSbpCollection(item.id),
        },
      };
    }),

    /** Скриншот перевода: бот берёт файл у телеграма по file_id и отдаёт как есть. */
    'GET /api/sbp/proof': council(async (ctx) => {
      const proof = await readSbpProof(idParam(ctx.url));
      if (!proof) throw new HttpError(404, 'no_proof');
      const link = await bot.telegram.getFileLink(proof.fileId);
      const response = await fetch(link);
      if (!response.ok) throw new HttpError(502, 'proof_fetch');
      const contentType = response.headers.get('content-type') ?? 'application/octet-stream';
      // Документом могли прислать что угодно; показываем только картинки.
      if (!contentType.startsWith('image/') && !/\.(jpe?g|png|webp)$/i.test(link.pathname)) {
        throw new HttpError(
          415,
          'not_image',
          'Скриншот прислан файлом не-картинкой — смотри в чате совета',
        );
      }
      const type = contentType.startsWith('image/') ? contentType : 'image/jpeg';
      return { binary: Buffer.from(await response.arrayBuffer()), contentType: type };
    }),

    'POST /api/sbp/decide': council(async (ctx, viewer) => {
      const body = parse(
        z.object({
          id: z.number().int().positive(),
          verdict: z.enum(['confirm', 'reject', 'close']),
        }),
        ctx.body,
      );
      return { body: await decideSbp({ actorId: viewer.userId, ...body }) };
    }),

    'GET /api/members': council(async () => ({
      body: { items: await listMembers(), period: thisPeriod() },
    })),

    'GET /api/member': council(async (ctx) => {
      const member = await readMember(idParam(ctx.url));
      if (!member) throw new HttpError(404, 'not_found', 'Человек не найден');
      const [chats, expulsion, collections, paidCollections, until] = await Promise.all([
        chatsOfPerson(member.id),
        readExpulsion(member.id),
        collectionsOfPerson(member.id),
        collectionsOfPayments(member.id),
        readDeferral(member.id, thisPeriod()),
      ]);
      const deferral = { until, choices: deferChoices() };
      return { body: { ...member, chats, expulsion, collections, paidCollections, deferral } };
    }),

    'GET /api/dues': council(async () => ({ body: await readDues() })),

    'POST /api/dues/reminders': council(async (ctx, viewer) => {
      const { on } = parse(z.object({ on: z.boolean() }), ctx.body);
      await toggleReminders({ actorId: viewer.userId, on });
      return { body: { ok: true } };
    }),

    /** Отсрочка по названный месяц включительно; null снимает её. */
    'POST /api/dues/defer': council(async (ctx, viewer) => {
      const body = parse(
        z.object({ id: z.number().int().positive(), until: PERIOD.nullable() }),
        ctx.body,
      );
      await deferMember({ actorId: viewer.userId, userId: body.id, until: body.until });
      return { body: { ok: true } };
    }),

    /** Выгнать отовсюду. Работает и для того, кого бот не знает: id берётся из состава чата. */
    'POST /api/member/expel': council(async (ctx, viewer) => {
      const body = parse(z.object({ id: z.number().int().positive() }), ctx.body);
      return { body: await expel({ actorId: viewer.userId, userId: body.id }) };
    }),

    'POST /api/member/pardon': council(async (ctx, viewer) => {
      const body = parse(z.object({ id: z.number().int().positive() }), ctx.body);
      await pardon({ actorId: viewer.userId, userId: body.id });
      return { body: { ok: true } };
    }),

    'POST /api/member/role': council(async (ctx, viewer) => {
      const body = parse(
        z.object({
          id: z.number().int().positive(),
          role: z.string().min(1).max(32),
          grant: z.boolean(),
        }),
        ctx.body,
      );
      await setRole({
        actorId: viewer.userId,
        userId: body.id,
        role: body.role,
        grant: body.grant,
      });
      return { body: { ok: true } };
    }),

    'POST /api/member/month': council(async (ctx, viewer) => {
      const body = parse(
        z.object({
          id: z.number().int().positive(),
          period: PERIOD,
          tier: TIER,
          grant: z.boolean(),
        }),
        ctx.body,
      );
      if (body.grant && body.period > periodShift(thisPeriod(), 2)) {
        throw new HttpError(400, 'future', 'Так далеко вперёд месяцев ещё нет');
      }
      return {
        body: await setMonth({
          actorId: viewer.userId,
          userId: body.id,
          period: body.period,
          tier: body.tier,
          grant: body.grant,
        }),
      };
    }),

    'POST /api/member/scroll': council(async (ctx, viewer) => {
      const body = parse(
        z.object({
          id: z.number().int().positive(),
          kind: z.enum(['common', 'rare']),
          amount: z.number().int(),
        }),
        ctx.body,
      );
      return {
        body: await grantScroll({
          actorId: viewer.userId,
          userId: body.id,
          kind: body.kind,
          amount: body.amount,
        }),
      };
    }),

    'POST /api/member/trophy': council(async (ctx, viewer) => {
      const body = parse(
        z.object({ id: z.number().int().positive(), key: z.enum(MANUAL_TROPHIES) }),
        ctx.body,
      );
      await grantTrophy({ actorId: viewer.userId, userId: body.id, key: body.key });
      return { body: { ok: true } };
    }),

    'GET /api/months': council(async () => {
      const months = await listMonths();
      const titles = await chatTitles(
        months.flatMap((month) => [month.regular.chatId, month.plus.chatId]),
      );
      // Составы каналов месяцев и чаты вне месяцев и коллекций: главный зал и прочие.
      const rosters = await listRosters();
      return {
        body: {
          items: months,
          titles: Object.fromEntries(titles),
          period: thisPeriod(),
          rosters: Object.fromEntries(rosters.map((roster) => [roster.chatId, roster])),
          chats: rosters.filter((roster) => roster.kind === 'main' || roster.kind === 'other'),
        },
      };
    }),

    'GET /api/releases': archive(async () => {
      const [items, rechecks] = await Promise.all([listReleases(), latestRechecks('releases')]);
      return { body: { items, rechecks } };
    }),

    'GET /api/queue': archive(async () => {
      const [queue, rechecks, control] = await Promise.all([
        readAgentQueue(),
        recentRechecks(),
        readControl(),
      ]);
      return { body: { ...queue, rechecks, control } };
    }),

    'GET /api/queue/item': archive(async (ctx) => {
      const input = parse(
        z.object({ period: PERIOD, studio: z.string().min(1).max(200) }),
        Object.fromEntries(ctx.url.searchParams),
      );
      return { body: await readHistory(input) };
    }),

    'GET /api/queue/feed': archive(async (ctx) => {
      const input = parse(
        z.object({
          filter: z.enum(FEED_FILTERS).default('main'),
          before: z.string().datetime().optional(),
        }),
        Object.fromEntries(ctx.url.searchParams),
      );
      return { body: await readFeed(input) };
    }),

    'POST /api/queue/control': council(async (ctx, viewer) => {
      const change = parse(
        z
          .object({
            paused: z.boolean().optional(),
            lanes: z
              .array(z.object({ key: z.enum(LANES), on: z.boolean() }))
              .length(LANES.length)
              .optional(),
            runNow: z.enum(LANES).nullish(),
          })
          .strict(),
        ctx.body,
      );
      return { body: await changeControl({ actorId: viewer.userId, ...change }) };
    }),

    'POST /api/queue/rule': council(async (ctx, viewer) => {
      const change = parse(
        z.object({
          period: PERIOD,
          studio: z.string().min(1).max(200),
          rule: z.enum(RULES).nullable(),
          retry: z.boolean().optional(),
        }),
        ctx.body,
      );
      return { body: await setRule({ actorId: viewer.userId, ...change }) };
    }),

    'POST /api/recheck': archive(async (ctx, viewer) => {
      const body = parse(
        z.discriminatedUnion('kind', [
          z.object({ kind: z.literal('releases'), period: PERIOD }),
          z.object({ kind: z.literal('collection'), id: z.number().int().positive() }),
        ]),
        ctx.body,
      );
      if (body.kind === 'releases') {
        return {
          body: await requestRecheck({
            actorId: viewer.userId,
            kind: 'releases',
            subject: body.period,
            label: body.period,
          }),
        };
      }
      const collection = await readCollection(body.id);
      if (!collection) throw new HttpError(404, 'not_found', 'Коллекция не найдена');
      if (!collection.hasChannel)
        throw new HttpError(409, 'no_channel', 'У коллекции ещё нет канала: перепроверять нечего');
      return {
        body: await requestRecheck({
          actorId: viewer.userId,
          kind: 'collection',
          subject: String(collection.id),
          label: collection.studio,
        }),
      };
    }),

    'GET /api/release': archive(async (ctx) => {
      const release = await readRelease(idParam(ctx.url));
      if (!release) throw new HttpError(404, 'not_found', 'Релиз не найден');
      return { body: release };
    }),

    'GET /api/release/media': archive(async (ctx) => {
      const media = await readReleaseMedia(ctx.url.searchParams.get('name') ?? '');
      if (!media) throw new HttpError(404, 'not_found');
      return { binary: media.body, contentType: media.contentType };
    }),

    [COVER_UPLOAD_ROUTE]: archive(async (ctx, viewer) => {
      if (!Buffer.isBuffer(ctx.body) || ctx.body.length === 0) {
        throw new HttpError(400, 'bad_request', 'Картинка не пришла');
      }
      return {
        body: await replaceCoverWithUpload({
          actorId: viewer.userId,
          releaseId: idParam(ctx.url),
          image: ctx.body,
          source: parse(
            z.enum(['upload', 'collage', 'frame']).default('upload'),
            ctx.url.searchParams.get('source') ?? undefined,
          ),
        }),
      };
    }),

    'POST /api/release/rename': archive(async (ctx, viewer) => {
      const body = parse(
        z.object({
          id: z.number().int().positive(),
          studio: z.string().trim().min(1).max(120),
          pack: z.string().trim().max(200).nullable(),
        }),
        ctx.body,
      );
      return {
        body: await renameRelease({
          actorId: viewer.userId,
          releaseId: body.id,
          studio: body.studio,
          pack: body.pack,
        }),
      };
    }),

    'POST /api/release/cover/post': archive(async (ctx, viewer) => {
      const body = parse(z.object({ id: z.number().int().positive() }), ctx.body);
      return { body: await retryPostCover({ actorId: viewer.userId, releaseId: body.id }) };
    }),

    'GET /api/sharing': archive(async () => {
      const snapshot = await readSharingSnapshot();
      if (!snapshot) throw new HttpError(404, 'no_snapshot', 'Снимка шеринга ещё нет');
      return {
        binary: snapshot,
        contentType: 'application/json; charset=utf-8',
        encoding: 'gzip' as const,
      };
    }),

    'GET /api/sharing/marks': archive(async () => ({ body: { items: await listSharingMarks() } })),

    'POST /api/sharing/mark': archive(async (ctx, viewer) => {
      const body = parse(
        z.object({
          studio: z.string().trim().min(1).max(200),
          period: z.string().regex(/^\d{4}_(0[1-9]|1[0-2])$/),
          tier: z.enum(MARK_TIERS),
          on: z.boolean(),
          source: z.enum(MARK_SOURCES).nullable().optional(),
        }),
        ctx.body,
      );
      return { body: { items: await setSharingMark({ actorId: viewer.userId, ...body }) } };
    }),

    'POST /api/sharing/mark/source': archive(async (ctx, viewer) => {
      const body = parse(
        z.object({
          studio: z.string().trim().min(1).max(200),
          period: PERIOD,
          source: z.enum(MARK_SOURCES).nullable(),
        }),
        ctx.body,
      );
      return { body: { items: await setMarkSource({ actorId: viewer.userId, ...body }) } };
    }),

    'GET /api/collections': archive(async (_ctx, viewer) => {
      const items = await listCollections();
      return { body: { items: viewer.access === 'council' ? items : items.map(withoutPeople) } };
    }),

    'GET /api/collection': archive(async (ctx, viewer) => {
      const collection = await readCollection(idParam(ctx.url));
      if (!collection) throw new HttpError(404, 'not_found', 'Коллекция не найдена');
      const [recheck] = await latestRechecks('collection', String(collection.id));
      const card = viewer.access === 'council' ? collection : withoutPeople(collection);
      return { body: { ...card, recheck: recheck ?? null } };
    }),

    'POST /api/collection/create': archive(async (ctx, viewer) => {
      const body = parse(z.object({ studio: z.string().trim().min(2).max(200) }), ctx.body);
      return { body: await createCollection({ actorId: viewer.userId, ...body }) };
    }),

    'POST /api/collection/save': archive(async (ctx, viewer) => {
      // Продажу (каталог, цены, потолок мест) правит только совет: архивариусу такой запрос не разобрать.
      const schema =
        viewer.access === 'council'
          ? z.object({ ...COLLECTION_UPKEEP, ...COLLECTION_SALE })
          : z.object(COLLECTION_UPKEEP).strict();
      const saved = await saveCollection({ actorId: viewer.userId, ...parse(schema, ctx.body) });
      return { body: viewer.access === 'council' ? saved : withoutPeople(saved) };
    }),

    'GET /api/roster': council(async (ctx) => {
      const roster = await readRoster(ctx.url.searchParams.get('id') ?? '');
      if (!roster) throw new HttpError(404, 'not_found', 'Чат не найден');
      return { body: roster };
    }),

    'POST /api/collection/guest': council(async (ctx, viewer) => {
      const body = parse(
        z.object({
          id: z.number().int().positive(),
          userId: z.number().int().positive(),
          on: z.boolean(),
        }),
        ctx.body,
      );
      return { body: await setGuest({ actorId: viewer.userId, ...body }) };
    }),

    'POST /api/collection/build': archive(async (ctx, viewer) => {
      const body = parse(z.object({ id: z.number().int().positive(), on: z.boolean() }), ctx.body);
      return { body: await requestBuild({ actorId: viewer.userId, ...body }) };
    }),

    'POST /api/collection/fill': archive(async (ctx, viewer) => {
      const body = parse(
        z.object({
          id: z.number().int().positive(),
          periods: z.array(PERIOD).min(1).max(200),
          on: z.boolean(),
        }),
        ctx.body,
      );
      return { body: await setFills({ actorId: viewer.userId, ...body }) };
    }),

    'POST /api/collection/skip': archive(async (ctx, viewer) => {
      const body = parse(
        z.object({ id: z.number().int().positive(), period: PERIOD, on: z.boolean() }),
        ctx.body,
      );
      return { body: await setSkip({ actorId: viewer.userId, ...body }) };
    }),

    'POST /api/collection/closure': archive(async (ctx, viewer) => {
      const body = parse(
        z.union([
          z.object({ id: z.number().int().positive(), from: PERIOD, to: PERIOD.nullable() }),
          z.object({ id: z.number().int().positive(), remove: z.number().int().positive() }),
        ]),
        ctx.body,
      );
      if ('remove' in body) {
        return {
          body: await removeClosure({
            actorId: viewer.userId,
            id: body.id,
            closureId: body.remove,
          }),
        };
      }
      return { body: await addClosure({ actorId: viewer.userId, ...body }) };
    }),

    'GET /api/journal': archive(async (ctx, viewer) => {
      const params = ctx.url.searchParams;
      const kind = params.get('kind');
      const member = params.get('member');
      const before = params.get('before');
      const beforeId = before && /^\d+$/.test(before) ? Number(before) : undefined;
      if (viewer.access !== 'council') {
        const open = ARCHIVE_AUDIT_KINDS as readonly string[];
        // Чужой раздел и журнал по человеку для архивариуса пусты, а не «запрещены».
        if (member || (kind && !open.includes(kind))) return { body: { items: [] } };
        const entries = await listAudit({
          kind: kind ? (kind as AuditKind) : undefined,
          kinds: ARCHIVE_AUDIT_KINDS,
          exceptActions: ARCHIVE_HIDDEN_ACTIONS,
          beforeId,
          limit: 100,
        });
        const hidden = ARCHIVE_HIDDEN_DETAIL as readonly string[];
        const items = entries.map((entry) => ({
          ...entry,
          detail: Object.fromEntries(
            Object.entries(entry.detail).filter(([key]) => !hidden.includes(key)),
          ),
        }));
        return { body: { items } };
      }
      const items = await listAudit({
        kind:
          kind && (AUDIT_KINDS as readonly string[]).includes(kind)
            ? (kind as AuditKind)
            : undefined,
        target: member && /^\d+$/.test(member) ? { type: 'member', id: member } : undefined,
        beforeId,
        limit: 100,
      });
      return { body: { items } };
    }),

    'GET /api/voting': voting(async (ctx) => {
      const period = parse(PERIOD, ctx.url.searchParams.get('period') ?? thisPeriod());
      return { body: await readVoting(period) };
    }),

    'POST /api/voting/candidate': voting(async (ctx, viewer) => {
      requirePolls(viewer);
      const body = parse(
        z.object({ period: PERIOD, name: z.string().trim().min(1).max(200), on: z.boolean() }),
        ctx.body,
      );
      const input = { actorId: viewer.userId, name: body.name, period: body.period };
      return { body: body.on ? await addCandidate(input) : await removeCandidate(input) };
    }),

    'POST /api/voting/core': voting(async (ctx, viewer) => {
      requirePolls(viewer);
      const body = parse(
        z.object({ period: PERIOD, name: z.string().trim().min(1).max(200), on: z.boolean() }),
        ctx.body,
      );
      return { body: await setCore({ actorId: viewer.userId, ...body }) };
    }),

    'POST /api/voting/launch': voting(async (ctx, viewer) => {
      requirePolls(viewer);
      const { period } = parse(z.object({ period: PERIOD }), ctx.body);
      return { body: await launchRound({ actorId: viewer.userId, period }) };
    }),

    'POST /api/voting/close': voting(async (ctx, viewer) => {
      requirePolls(viewer);
      const { period } = parse(z.object({ period: PERIOD }), ctx.body);
      return { body: await closeRound({ actorId: viewer.userId, period }) };
    }),

    'POST /api/voting/approve': voting(async (ctx, viewer) => {
      requirePolls(viewer);
      const body = parse(
        z.object({
          period: PERIOD,
          winners: z
            .array(
              z.object({
                studio: z.string().min(1).max(200),
                as: z.string().trim().max(200),
              }),
            )
            .max(500),
        }),
        ctx.body,
      );
      return { body: await approveRound({ actorId: viewer.userId, ...body }) };
    }),

    'GET /api/plan': voting(async (ctx) => {
      const period = parse(PERIOD, ctx.url.searchParams.get('period') ?? thisPeriod());
      return { body: await readPlan(period) };
    }),

    'POST /api/plan/add': voting(async (ctx, viewer) => {
      const body = parse(
        z.object({ period: PERIOD, studio: z.string().trim().min(1).max(200) }),
        ctx.body,
      );
      return { body: await addPlanRow({ actorId: viewer.userId, ...body }) };
    }),

    'POST /api/plan/remove': voting(async (ctx, viewer) => {
      const { id } = parse(z.object({ id: z.number().int().positive() }), ctx.body);
      return { body: await removePlanRow({ actorId: viewer.userId, id }) };
    }),

    'POST /api/plan/update': voting(async (ctx, viewer) => {
      const body = parse(
        z.object({
          id: z.number().int().positive(),
          responsible: z.string().max(100).optional(),
          status: z.enum(PLAN_STATUSES).optional(),
          note: z.string().max(500).nullable().optional(),
        }),
        ctx.body,
      );
      return { body: await updatePlanRow({ actorId: viewer.userId, ...body }) };
    }),
  };
}
