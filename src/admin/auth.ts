import { createHash, randomBytes } from 'node:crypto';

import { redis } from '../core/redis';
import { db } from '../db/client';
import { getRolesForUser } from '../db/repos/user-roles';

/**
 * Вход в админку — одноразовой ссылкой от бота, паролей нет.
 *
 * Человек называет себя (@юзернейм или id), бот присылает ему в личку ссылку
 * с одноразовым токеном, ссылка меняется на сессию. Ответ на просьбу о ссылке
 * всегда один и тот же: по нему не узнать, кто в совете, а кто нет.
 *
 * Стенд и прод делят один Redis, поэтому ключи разведены по id бота: сессия
 * стенда на проде не откроется.
 */

const LOGIN_TTL_SECONDS = 10 * 60;
const SESSION_TTL_SECONDS = 12 * 60 * 60;

export type Access = 'council';

let namespace = 'admin:unset';

export function configureAuthNamespace(botId: number): void {
  namespace = `admin:${botId}`;
}

const fingerprint = (token: string): string => createHash('sha256').update(token).digest('hex');
const loginKey = (token: string) => `${namespace}:login:${fingerprint(token)}`;
const sessionKey = (token: string) => `${namespace}:session:${fingerprint(token)}`;
const userSessionsKey = (userId: number) => `${namespace}:sessions:${userId}`;

/**
 * Кто и куда пускается. Совет пока — только роль super. Ведущий опросов
 * (adminPolls) получит доступ вместе с разделом «Опросы».
 */
export function accessFor(roles: readonly string[]): Access | null {
  return roles.includes('super') ? 'council' : null;
}

export async function findCouncilMember(who: string): Promise<number | null> {
  const query = who.trim().replace(/^@/, '');
  if (!query) return null;
  const asId = /^\d{3,20}$/.test(query) ? Number(query) : null;
  const user = asId
    ? await db('users').where('id', asId).first('id')
    : await db('users').whereRaw('lower(username) = lower(?)', [query]).first('id');
  if (!user) return null;
  const userId = Number(user.id);
  return accessFor(await getRolesForUser(db, userId)) ? userId : null;
}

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

/** Не больше `max` попыток за окно; true — можно. */
export async function withinLimit(input: {
  key: string;
  max: number;
  windowSeconds: number;
}): Promise<boolean> {
  const key = `${namespace}:limit:${input.key}`;
  const count = await redis.incr(key);
  if (count === 1) await redis.expire(key, input.windowSeconds);
  return count <= input.max;
}
