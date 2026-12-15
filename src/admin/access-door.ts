import { createPublicKey, verify, type JsonWebKey, type KeyObject } from 'node:crypto';

/**
 * Вторая дверь админки: имя за Cloudflare Access для архивариусов, у которых адрес
 * сервера заблокирован провайдером и VPN до него не доходит.
 *
 * Сервер виден из интернета напрямую, поэтому заголовку «я из Cloudflare» верить нельзя:
 * каждый запрос несёт подписанный Cloudflare токен (Cf-Access-Jwt-Assertion), и мы сверяем
 * подпись с ключами команды, издателя, приложение и срок. Без токена дверь отвечает как
 * несуществующий адрес. Через неё пускают только архивариусов: совет ходит по VPN.
 */

export interface AccessDoorConfig {
  /** Заголовок Host этой двери, целиком: `lair-archive.deadnode.dev`. */
  host: string;
  /** Домен команды Zero Trust: `имя.cloudflareaccess.com`. */
  team: string;
  /** Метка приложения Access (Application Audience, AUD). */
  audience: string;
}

export const ACCESS_HEADER = 'cf-access-jwt-assertion';

const KEYS_TTL_MS = 60 * 60 * 1000;
/** Незнакомый ключ — повод перечитать набор, но не на каждый запрос с мусором. */
const KEYS_RETRY_MS = 60 * 1000;
const CLOCK_SKEW_SECONDS = 60;

export function readAccessDoor(env: NodeJS.ProcessEnv): AccessDoorConfig | null {
  const host = env.ADMIN_PUBLIC_HOST?.trim();
  const team = env.CF_ACCESS_TEAM?.trim();
  const audience = env.CF_ACCESS_AUD?.trim();
  return host && team && audience ? { host, team, audience } : null;
}

type AccessJwk = JsonWebKey & { kid?: string };

export type KeysSource = () => Promise<AccessJwk[]>;

const keysOfTeam =
  (team: string): KeysSource =>
  async () => {
    const reply = await fetch(`https://${team}/cdn-cgi/access/certs`, {
      signal: AbortSignal.timeout(5000),
    });
    if (!reply.ok) throw new Error(`access certs: ${reply.status}`);
    const body = (await reply.json()) as { keys?: AccessJwk[] };
    return body.keys ?? [];
  };

const decode = (part: string): unknown => JSON.parse(Buffer.from(part, 'base64url').toString());

interface Claims {
  iss?: unknown;
  aud?: unknown;
  exp?: unknown;
  nbf?: unknown;
}

export function createAccessVerifier(input: {
  config: AccessDoorConfig;
  keys?: KeysSource;
  now?: () => number;
}): (token: string | undefined) => Promise<boolean> {
  const { config } = input;
  const readKeys = input.keys ?? keysOfTeam(config.team);
  const now = input.now ?? Date.now;
  let known = new Map<string, KeyObject>();
  let readAt = 0;

  const keyOf = async (kid: string): Promise<KeyObject | undefined> => {
    const age = now() - readAt;
    if (age > KEYS_TTL_MS || (!known.has(kid) && age > KEYS_RETRY_MS)) {
      const fresh = new Map<string, KeyObject>();
      for (const jwk of await readKeys()) {
        if (jwk.kid) fresh.set(jwk.kid, createPublicKey({ key: jwk, format: 'jwk' }));
      }
      known = fresh;
      readAt = now();
    }
    return known.get(kid);
  };

  return async (token) => {
    if (!token) return false;
    const parts = token.split('.');
    if (parts.length !== 3) return false;
    const [head, payload, signature] = parts as [string, string, string];
    try {
      const header = decode(head) as { alg?: unknown; kid?: unknown };
      if (header.alg !== 'RS256' || typeof header.kid !== 'string') return false;
      const key = await keyOf(header.kid);
      if (!key) return false;
      const signed = Buffer.from(`${head}.${payload}`);
      if (!verify('RSA-SHA256', signed, key, Buffer.from(signature, 'base64url'))) return false;
      const claims = decode(payload) as Claims;
      const seconds = now() / 1000;
      const audiences = Array.isArray(claims.aud) ? claims.aud : [claims.aud];
      return (
        claims.iss === `https://${config.team}` &&
        audiences.includes(config.audience) &&
        typeof claims.exp === 'number' &&
        claims.exp > seconds &&
        (typeof claims.nbf !== 'number' || claims.nbf <= seconds + CLOCK_SKEW_SECONDS)
      );
    } catch {
      return false;
    }
  };
}
