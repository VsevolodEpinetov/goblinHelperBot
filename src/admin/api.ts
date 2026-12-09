import { z } from 'zod';

import { bot } from '../core/bot';
import { logger } from '../core/observability';
import { db } from '../db/client';
import { getRolesForUser } from '../db/repos/user-roles';
import { listAudit, recordAudit, type AuditKind } from '../features/audit';

import {
  MANUAL_TROPHIES,
  decideApplication,
  decideSbp,
  grantScroll,
  grantTrophy,
  setMonth,
  setRole,
} from './actions';
import {
  accessFor,
  consumeLoginToken,
  createLoginToken,
  createSession,
  dropSession,
  findCouncilMember,
  readSession,
  withinLimit,
  type Access,
} from './auth';
import {
  countApplications,
  countSbp,
  listApplications,
  listMembers,
  listMonths,
  listSbp,
  ownedTiers,
  readApplication,
  readDesk,
  readMember,
  readSbpProof,
  thisPeriod,
  periodShift,
} from './data';
import {
  HttpError,
  type BinaryReply,
  type Handler,
  type JsonReply,
  type RequestContext,
} from './http';
import { chatTitles } from './titles';

interface Viewer {
  userId: number;
  access: Access;
}

/** Роль читается из базы на каждом запросе: снятый с совета выходит сразу, а не через 12 часов. */
async function viewerOf(ctx: RequestContext): Promise<Viewer> {
  const userId = await readSession(ctx.sessionToken);
  if (!userId) throw new HttpError(401, 'no_session');
  const access = accessFor(await getRolesForUser(db, userId));
  if (!access) {
    await dropSession(ctx.sessionToken);
    throw new HttpError(401, 'no_session');
  }
  return { userId, access };
}

const guarded =
  (run: (ctx: RequestContext, viewer: Viewer) => Promise<JsonReply | BinaryReply>): Handler =>
  async (ctx) =>
    run(ctx, await viewerOf(ctx));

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
  'access',
] as const;

const LOGIN_LIMIT = { perPerson: 3, perAddress: 20, windowSeconds: 10 * 60 };

export function buildRoutes(input: { adminUrl: string }): Record<string, Handler> {
  return {
    /**
     * Просьба о ссылке входа. Ответ всегда одинаковый — есть такой человек в совете
     * или нет: иначе форма входа стала бы справочником по составу совета.
     */
    'POST /api/login': async (ctx) => {
      const { who } = parse(z.object({ who: z.string().min(1).max(64) }), ctx.body);
      if (
        !(await withinLimit({
          key: `addr:${ctx.remoteAddress}`,
          max: LOGIN_LIMIT.perAddress,
          windowSeconds: LOGIN_LIMIT.windowSeconds,
        }))
      ) {
        throw new HttpError(429, 'too_many', 'Слишком много попыток, подожди десять минут');
      }
      const userId = await findCouncilMember(who);
      if (
        userId &&
        (await withinLimit({
          key: `user:${userId}`,
          max: LOGIN_LIMIT.perPerson,
          windowSeconds: LOGIN_LIMIT.windowSeconds,
        }))
      ) {
        const token = await createLoginToken(userId);
        try {
          await bot.telegram.sendMessage(
            userId,
            `🔐 Вход в совет логова:\n${input.adminUrl}/#enter=${token}\n\nСсылка одноразовая и живёт 10 минут. Не просил — просто не открывай.`,
            { link_preview_options: { is_disabled: true } },
          );
        } catch (err) {
          logger.warn({ err, userId }, 'admin: ссылка входа не доставлена');
        }
      }
      return { body: { sent: true } };
    },

    /** Ссылка из лички меняется на сессию. Токен приходит в теле, а не в адресе: в логи он не попадёт. */
    'POST /api/session': async (ctx) => {
      const { token } = parse(z.object({ token: z.string().min(20).max(100) }), ctx.body);
      const userId = await consumeLoginToken(token);
      if (!userId || !accessFor(await getRolesForUser(db, userId))) {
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

    'GET /api/me': guarded(async (_ctx, viewer) => {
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
          period: thisPeriod(),
        },
      };
    }),

    'GET /api/counts': guarded(async () => {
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

    'GET /api/desk': guarded(async () => {
      const [summary, applications, sbp, journal] = await Promise.all([
        readDesk(),
        listApplications('pending'),
        listSbp({ status: 'pending' }),
        listAudit({ limit: 5 }),
      ]);
      return { body: { summary, applications, sbp, journal } };
    }),

    'GET /api/applications': guarded(async (ctx) => {
      const status = parse(
        z.enum(['pending', 'approved', 'rejected']).default('pending'),
        ctx.url.searchParams.get('status') ?? undefined,
      );
      const [counts, items] = await Promise.all([countApplications(), listApplications(status)]);
      return { body: { counts, items } };
    }),

    'GET /api/application': guarded(async (ctx) => {
      const item = await readApplication(idParam(ctx.url));
      if (!item) throw new HttpError(404, 'not_found', 'Заявка не найдена');
      return { body: item };
    }),

    'POST /api/application/decide': guarded(async (ctx, viewer) => {
      const body = parse(
        z.object({ id: z.number().int().positive(), verdict: z.enum(['approve', 'reject']) }),
        ctx.body,
      );
      await decideApplication({ actorId: viewer.userId, ...body });
      return { body: { ok: true } };
    }),

    'GET /api/sbp': guarded(async (ctx) => {
      const status = parse(
        z.enum(['pending', 'completed', 'failed']).default('pending'),
        ctx.url.searchParams.get('status') ?? undefined,
      );
      const [counts, items] = await Promise.all([countSbp(), listSbp({ status })]);
      return { body: { counts, items } };
    }),

    'GET /api/sbp/item': guarded(async (ctx) => {
      const [item] = await listSbp({ id: idParam(ctx.url) });
      if (!item) throw new HttpError(404, 'not_found', 'Перевод не найден');
      return {
        body: { ...item, owned: await ownedTiers({ userId: item.person.id, period: item.period }) },
      };
    }),

    /** Скриншот перевода: бот берёт файл у телеграма по file_id и отдаёт как есть. */
    'GET /api/sbp/proof': guarded(async (ctx) => {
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

    'POST /api/sbp/decide': guarded(async (ctx, viewer) => {
      const body = parse(
        z.object({ id: z.number().int().positive(), verdict: z.enum(['confirm', 'reject']) }),
        ctx.body,
      );
      return { body: await decideSbp({ actorId: viewer.userId, ...body }) };
    }),

    'GET /api/members': guarded(async () => ({
      body: { items: await listMembers(), period: thisPeriod() },
    })),

    'GET /api/member': guarded(async (ctx) => {
      const member = await readMember(idParam(ctx.url));
      if (!member) throw new HttpError(404, 'not_found', 'Человек не найден');
      return { body: member };
    }),

    'POST /api/member/role': guarded(async (ctx, viewer) => {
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

    'POST /api/member/month': guarded(async (ctx, viewer) => {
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

    'POST /api/member/scroll': guarded(async (ctx, viewer) => {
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

    'POST /api/member/trophy': guarded(async (ctx, viewer) => {
      const body = parse(
        z.object({ id: z.number().int().positive(), key: z.enum(MANUAL_TROPHIES) }),
        ctx.body,
      );
      await grantTrophy({ actorId: viewer.userId, userId: body.id, key: body.key });
      return { body: { ok: true } };
    }),

    'GET /api/months': guarded(async () => {
      const months = await listMonths();
      const titles = await chatTitles(
        months.flatMap((month) => [month.regular.chatId, month.plus.chatId]),
      );
      return { body: { items: months, titles: Object.fromEntries(titles), period: thisPeriod() } };
    }),

    'GET /api/journal': guarded(async (ctx) => {
      const params = ctx.url.searchParams;
      const kind = params.get('kind');
      const member = params.get('member');
      const before = params.get('before');
      const items = await listAudit({
        kind:
          kind && (AUDIT_KINDS as readonly string[]).includes(kind)
            ? (kind as AuditKind)
            : undefined,
        target: member && /^\d+$/.test(member) ? { type: 'member', id: member } : undefined,
        beforeId: before && /^\d+$/.test(before) ? Number(before) : undefined,
        limit: 100,
      });
      return { body: { items } };
    }),
  };
}
