import { generateKeyPairSync, sign } from 'node:crypto';

import { describe, expect, it, vi } from 'vitest';

import { createAccessVerifier, readAccessDoor } from './access-door';

const config = { host: 'door.example', team: 'lair.cloudflareaccess.com', audience: 'aud-1' };
const pair = generateKeyPairSync('rsa', { modulusLength: 2048 });
const stranger = generateKeyPairSync('rsa', { modulusLength: 2048 });
const jwk = { ...pair.publicKey.export({ format: 'jwk' }), kid: 'key-1' };
const NOW = 1_800_000_000_000;

const encode = (value: unknown): string => Buffer.from(JSON.stringify(value)).toString('base64url');

function token(input: {
  claims?: Record<string, unknown>;
  header?: Record<string, unknown>;
  key?: typeof pair.privateKey;
}): string {
  const head = encode({ alg: 'RS256', kid: 'key-1', ...input.header });
  const payload = encode({
    iss: `https://${config.team}`,
    aud: [config.audience],
    exp: NOW / 1000 + 600,
    ...input.claims,
  });
  const signature = sign(
    'RSA-SHA256',
    Buffer.from(`${head}.${payload}`),
    input.key ?? pair.privateKey,
  ).toString('base64url');
  return `${head}.${payload}.${signature}`;
}

const verifier = () => createAccessVerifier({ config, keys: async () => [jwk], now: () => NOW });

describe('дверь Cloudflare Access', () => {
  it('пускает токен, подписанный ключом команды для этого приложения', async () => {
    expect(await verifier()(token({}))).toBe(true);
  });

  it('не пускает без токена и с мусором', async () => {
    expect(await verifier()(undefined)).toBe(false);
    expect(await verifier()('a.b.c')).toBe(false);
    expect(await verifier()('nonsense')).toBe(false);
  });

  it('не пускает токен с чужой подписью', async () => {
    expect(await verifier()(token({ key: stranger.privateKey }))).toBe(false);
  });

  it('не пускает токен другого приложения, чужой команды и просроченный', async () => {
    expect(await verifier()(token({ claims: { aud: ['other'] } }))).toBe(false);
    expect(await verifier()(token({ claims: { iss: 'https://evil.cloudflareaccess.com' } }))).toBe(
      false,
    );
    expect(await verifier()(token({ claims: { exp: NOW / 1000 - 1 } }))).toBe(false);
  });

  it('не принимает токен без подписи и с другим алгоритмом', async () => {
    const [head, payload] = token({ header: { alg: 'none' } }).split('.');
    expect(await verifier()(`${head}.${payload}.`)).toBe(false);
    expect(await verifier()(token({ header: { alg: 'HS256' } }))).toBe(false);
  });

  it('ключи читает один раз, а не на каждый запрос', async () => {
    const keys = vi.fn(async () => [jwk]);
    const check = createAccessVerifier({ config, keys, now: () => NOW });
    await check(token({}));
    await check(token({}));
    await check(token({ header: { kid: 'unknown' } }));
    expect(keys).toHaveBeenCalledTimes(1);
  });

  it('ключи недоступны — дверь закрыта, а не открыта', async () => {
    const check = createAccessVerifier({
      config,
      keys: async () => {
        throw new Error('down');
      },
      now: () => NOW,
    });
    expect(await check(token({}))).toBe(false);
  });

  it('дверь включается только с полным набором настроек', () => {
    expect(readAccessDoor({ ADMIN_PUBLIC_HOST: 'a', CF_ACCESS_TEAM: 'b' })).toBeNull();
    expect(
      readAccessDoor({ ADMIN_PUBLIC_HOST: 'a', CF_ACCESS_TEAM: 'b', CF_ACCESS_AUD: 'c' }),
    ).toEqual({ host: 'a', team: 'b', audience: 'c' });
  });
});
