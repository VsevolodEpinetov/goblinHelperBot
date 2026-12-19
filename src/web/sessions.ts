import { randomBytes, createHash } from 'node:crypto';

import { redis } from '../core/redis';

import type { TelegramUser } from './init-data';

/**
 * Сессии мини-апки живут в Redis, который и так поднят ради сессий бота.
 *
 * Два правила отсюда не убирать:
 *  — в токене нет ничего, кроме случайности: роли и статус читаются из базы
 *    на каждом запросе, иначе забаненный работает до перезагрузки страницы;
 *  — hash из initData гасится, пока подпись считается свежей, поэтому одну и
 *    ту же подпись нельзя обменять на вторую сессию.
 */

const SESSION_TTL_SECONDS = 15 * 60;
const USED_INITDATA_TTL_SECONDS = 11 * 60; // чуть дольше окна свежести подписи

const sessionKey = (token: string) => `webapp:session:${token}`;
const userSessionsKey = (userId: number) => `webapp:sessions:${userId}`;
const usedInitDataKey = (hash: string) => `webapp:initdata:${hash}`;

export interface Session {
  userId: number;
  username?: string;
  firstName?: string;
  languageCode?: string;
  createdAt: string;
  /** Чьими глазами владелец смотрит логово; сам вошедший остаётся в userId. */
  viewAs?: number;
}

/** Токен не хранится целиком: в Redis лежит его отпечаток. */
function fingerprint(token: string): string {
  return createHash('sha256').update(token).digest('hex');
}

/**
 * Пытается занять подпись. Возвращает false, если её уже обменивали —
 * значит это повтор, и вторую сессию по ней выдавать нельзя.
 */
export async function claimInitData(hash: string): Promise<boolean> {
  const result = await redis.set(usedInitDataKey(hash), '1', {
    NX: true,
    EX: USED_INITDATA_TTL_SECONDS,
  });
  return result === 'OK';
}

export async function createSession(user: TelegramUser): Promise<{ token: string; ttl: number }> {
  const token = randomBytes(32).toString('base64url');
  const session: Session = {
    userId: user.id,
    username: user.username,
    firstName: user.firstName,
    languageCode: user.languageCode,
    createdAt: new Date().toISOString(),
  };

  const key = sessionKey(fingerprint(token));
  await redis.set(key, JSON.stringify(session), { EX: SESSION_TTL_SECONDS });
  // Список сессий гоблина — чтобы однажды можно было «выйти везде».
  await redis.sAdd(userSessionsKey(user.id), fingerprint(token));
  await redis.expire(userSessionsKey(user.id), SESSION_TTL_SECONDS * 4);

  return { token, ttl: SESSION_TTL_SECONDS };
}

export async function readSession(token: string | undefined): Promise<Session | null> {
  if (!token) return null;
  const raw = await redis.get(sessionKey(fingerprint(token)));
  if (!raw) return null;
  try {
    return JSON.parse(raw) as Session;
  } catch {
    return null;
  }
}

/** Меняет, чьими глазами смотрит сессия; null — снова своими. */
export async function setSessionView(input: {
  token: string;
  viewAs: number | null;
}): Promise<boolean> {
  const session = await readSession(input.token);
  if (!session) return false;
  const next: Session = { ...session, viewAs: input.viewAs ?? undefined };
  await redis.set(sessionKey(fingerprint(input.token)), JSON.stringify(next), {
    EX: SESSION_TTL_SECONDS,
  });
  return true;
}

/** Продлевает живую сессию, не выдавая новый токен. */
export async function touchSession(token: string): Promise<void> {
  await redis.expire(sessionKey(fingerprint(token)), SESSION_TTL_SECONDS);
}

export async function dropAllSessions(userId: number): Promise<number> {
  const members = await redis.sMembers(userSessionsKey(userId));
  if (members.length === 0) return 0;
  await Promise.all(members.map((print) => redis.del(`webapp:session:${print}`)));
  await redis.del(userSessionsKey(userId));
  return members.length;
}
