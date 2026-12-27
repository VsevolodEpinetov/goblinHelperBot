import { createHash, randomBytes } from 'node:crypto';

import { redis } from '../core/redis';

/**
 * Вход в админку — одноразовой ссылкой от бота, паролей нет.
 *
 * Человек пишет боту /login в личку — Telegram уже подтвердил, кто он. Совету бот
 * отвечает ссылкой с одноразовым токеном, ссылка меняется на сессию. Остальным
 * бот молчит, будто команды нет: по ответу не узнать, кто в совете.
 *
 * Стенд и прод делят один Redis, поэтому ключи разведены по id бота: сессия
 * стенда на проде не откроется.
 */

const LOGIN_TTL_SECONDS = 10 * 60;
const SESSION_TTL_SECONDS = 12 * 60 * 60;

export type Access = 'council' | 'archive' | 'polls';

let namespace = 'admin:unset';

export function configureAuthNamespace(botId: number): void {
  namespace = `admin:${botId}`;
}

const fingerprint = (token: string): string => createHash('sha256').update(token).digest('hex');
const loginKey = (token: string) => `${namespace}:login:${fingerprint(token)}`;
const sessionKey = (token: string) => `${namespace}:session:${fingerprint(token)}`;
const userSessionsKey = (userId: number) => `${namespace}:sessions:${userId}`;

/**
 * Кто и куда пускается. Совет — роль super, ему открыто всё. Архивариус (archivist)
 * ведёт релизы, шеринг и коллекции и не видит людей, заявок и оплат: какие маршруты
 * ему открыты, решает api.ts. Ведущему опросов (adminPolls) без других ролей открыта только
 * вкладка «Голосования».
 */
export function accessFor(roles: readonly string[]): Access | null {
  if (roles.includes('super')) return 'council';
  if (roles.includes('archivist')) return 'archive';
  return roles.includes('adminPolls') ? 'polls' : null;
}

/** Запускать, закрывать и утверждать голосование может совет и ведущий опросов. */
export const runsPolls = (roles: readonly string[]): boolean =>
  roles.includes('super') || roles.includes('adminPolls');

export async function createLoginToken(userId: number): Promise<string> {
  const token = randomBytes(32).toString('base64url');
  await redis.set(loginKey(token), String(userId), { EX: LOGIN_TTL_SECONDS });
  return token;
}

/** Токен гаснет при первом же обмене: второй раз ссылкой не войти. */
export async function consumeLoginToken(token: string): Promise<number | null> {
  if (!/^[\w-]{20,100}$/.test(token)) return null;
  // GETDEL появился в Redis 6.2, на сервере 6.0 — те же чтение и удаление одной транзакцией.
  const [value] = await redis.multi().get(loginKey(token)).del(loginKey(token)).exec();
  return typeof value === 'string' ? Number(value) : null;
}

export async function createSession(
  userId: number,
): Promise<{ token: string; maxAgeSeconds: number }> {
  const token = randomBytes(32).toString('base64url');
  await redis.set(
    sessionKey(token),
    JSON.stringify({ userId, createdAt: new Date().toISOString() }),
    {
      EX: SESSION_TTL_SECONDS,
    },
  );
  await redis.sAdd(userSessionsKey(userId), fingerprint(token));
  await redis.expire(userSessionsKey(userId), SESSION_TTL_SECONDS);
  return { token, maxAgeSeconds: SESSION_TTL_SECONDS };
}

export async function readSession(token: string | undefined): Promise<number | null> {
  if (!token) return null;
  const raw = await redis.get(sessionKey(token));
  if (!raw) return null;
  await redis.expire(sessionKey(token), SESSION_TTL_SECONDS);
  try {
    return Number((JSON.parse(raw) as { userId: number }).userId);
  } catch {
    return null;
  }
}

export async function dropSession(token: string | undefined): Promise<void> {
  if (token) await redis.del(sessionKey(token));
}

export async function dropAllSessions(userId: number): Promise<void> {
  const prints = await redis.sMembers(userSessionsKey(userId));
  await Promise.all(prints.map((print) => redis.del(`${namespace}:session:${print}`)));
  await redis.del(userSessionsKey(userId));
}

export function loginLinkText(adminUrl: string, token: string): string {
  return `🔐 Вход в админку логова:
${adminUrl}/#enter=${token}

Ссылка одноразовая и живёт 10 минут.`;
}
