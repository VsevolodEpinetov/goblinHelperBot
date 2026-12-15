import { mkdtempSync, writeFileSync } from 'node:fs';
import { request } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { gzipSync } from 'node:zlib';

import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { HttpError, startAdminServer } from './http';

const dir = mkdtempSync(join(tmpdir(), 'admin-'));
writeFileSync(join(dir, 'index.html'), '<html></html>');

// Сервер сверяет Host с адресом из настроек, поэтому порт задан заранее, а не нулём.
const port = 46_000 + Math.floor(Math.random() * 1000);
const base = `http://127.0.0.1:${port}`;
const server = startAdminServer({
  routes: {
    'POST /api/thing': async (ctx) => ({
      body: { got: ctx.body, session: ctx.sessionToken ?? null },
    }),
    'POST /api/enter': async () => ({
      body: { ok: true },
      setSession: { token: 'abc', maxAgeSeconds: 60 },
    }),
    'POST /api/upload': async (ctx) => ({
      body: { bytes: Buffer.isBuffer(ctx.body) ? ctx.body.length : null },
    }),
    'GET /api/packed': async () => ({
      binary: gzipSync(JSON.stringify({ months: ['2026_11'] })),
      contentType: 'application/json; charset=utf-8',
      encoding: 'gzip',
    }),
    'GET /api/denied': async () => {
      throw new HttpError(409, 'taken', 'Уже решено');
    },
  },
  uploadRoutes: new Set(['POST /api/upload']),
  publicDir: dir,
  host: '127.0.0.1',
  aliases: [`localhost:${port}`],
  port,
  cookieName: 'lair_admin_test',
  onError: () => undefined,
});

beforeAll(async () => {
  await new Promise<void>((resolve) =>
    server.listening ? resolve() : server.once('listening', () => resolve()),
  );
});
// Второй сервер — как за nginx с сертификатом: кука только по https.
const securePort = port + 1;
const secureServer = startAdminServer({
  routes: {
    'POST /api/enter': async () => ({
      body: { ok: true },
      setSession: { token: 'abc', maxAgeSeconds: 60 },
    }),
  },
  publicDir: dir,
  host: '127.0.0.1',
  port: securePort,
  cookieName: 'lair_admin_test',
  secureCookie: true,
  onError: () => undefined,
});

// Третий сервер — с дверью за Cloudflare Access: пускает запрос с верным токеном.
const doorPort = port + 2;
const doorServer = startAdminServer({
  routes: { 'GET /api/door': async (ctx) => ({ body: { door: ctx.door } }) },
  publicDir: dir,
  host: '127.0.0.1',
  port: doorPort,
  cookieName: 'lair_admin_test',
  publicDoor: {
    host: 'door.example',
    admit: async (req) => req.headers['cf-access-jwt-assertion'] === 'good',
  },
  onError: () => undefined,
});

const throughDoor = (input: { path: string; host: string; token?: string }) =>
  new Promise<{ status: number | undefined; body: string }>((resolve, reject) => {
    request(
      {
        host: '127.0.0.1',
        port: doorPort,
        path: input.path,
        headers: {
          host: input.host,
          ...(input.token ? { 'cf-access-jwt-assertion': input.token } : {}),
        },
      },
      (response) => {
        let body = '';
        response.on('data', (chunk) => (body += chunk));
        response.on('end', () => resolve({ status: response.statusCode, body }));
      },
    )
      .on('error', reject)
      .end();
  });

describe('дверь за Cloudflare Access', () => {
  it('без токена отвечает одинаково на страницу, на API и на несуществующий адрес', async () => {
    const replies = await Promise.all(
      ['/', '/api/door', '/api/nothing'].map((path) => throughDoor({ path, host: 'door.example' })),
    );
    expect(replies.map((reply) => reply.status)).toEqual([404, 404, 404]);
    expect(new Set(replies.map((reply) => reply.body)).size).toBe(1);
  });

  it('с чужим токеном тоже закрыта', async () => {
    expect((await throughDoor({ path: '/', host: 'door.example', token: 'bad' })).status).toBe(404);
  });

  it('с верным токеном пускает и помечает запрос как пришедший через неё', async () => {
    const reply = await throughDoor({ path: '/api/door', host: 'door.example', token: 'good' });
    expect(reply.status).toBe(200);
    expect(JSON.parse(reply.body)).toEqual({ door: 'public' });
  });

  it('запрос по адресу за VPN остаётся частным', async () => {
    const reply = await throughDoor({ path: '/api/door', host: `127.0.0.1:${doorPort}` });
    expect(JSON.parse(reply.body)).toEqual({ door: 'private' });
  });
});

afterAll(async () => {
  await new Promise<void>((resolve) => doorServer.close(() => resolve()));
  await new Promise<void>((resolve) => server.close(() => resolve()));
  await new Promise<void>((resolve) => secureServer.close(() => resolve()));
});

const enter = (target: number) =>
  fetch(`http://127.0.0.1:${target}/api/enter`, {
    method: 'POST',
    body: '{}',
    headers: { 'x-lair-admin': '1' },
  });

describe('admin http', () => {
  it('refuses a foreign Host header', async () => {
    // fetch не даёт подменить Host, поэтому здесь голый http.request.
    const status = await new Promise<number | undefined>((resolve, reject) => {
      request(
        { host: '127.0.0.1', port, path: '/', headers: { host: 'evil.example' } },
        (response) => {
          response.resume();
          resolve(response.statusCode);
        },
      )
        .on('error', reject)
        .end();
    });
    expect(status).toBe(421);
  });

  it('accepts an alias on the same port', async () => {
    const response = await fetch(`http://localhost:${port}/`);
    expect(response.status).toBe(200);
  });

  it('refuses POST without the admin header', async () => {
    const response = await fetch(`${base}/api/thing`, {
      method: 'POST',
      body: '{}',
      headers: { 'content-type': 'application/json' },
    });
    expect(response.status).toBe(403);
  });

  it('passes body and session cookie to the handler', async () => {
    const response = await fetch(`${base}/api/thing`, {
      method: 'POST',
      body: JSON.stringify({ id: 1 }),
      headers: {
        'content-type': 'application/json',
        'x-lair-admin': '1',
        cookie: 'other=1; lair_admin_test=abc',
      },
    });
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ got: { id: 1 }, session: 'abc' });
  });

  it('hands an image body to an upload route as a Buffer', async () => {
    const response = await fetch(`${base}/api/upload`, {
      method: 'POST',
      body: new Uint8Array(40_000),
      headers: { 'content-type': 'image/jpeg', 'x-lair-admin': '1' },
    });
    expect(await response.json()).toEqual({ bytes: 40_000 });
  });

  it('marks a pre-compressed reply so the browser unpacks it', async () => {
    const response = await fetch(`${base}/api/packed`);
    expect(response.headers.get('content-encoding')).toBe('gzip');
    expect(await response.json()).toEqual({ months: ['2026_11'] });
  });

  it('refuses a non-image body on an upload route', async () => {
    const response = await fetch(`${base}/api/upload`, {
      method: 'POST',
      body: '{}',
      headers: { 'content-type': 'application/json', 'x-lair-admin': '1' },
    });
    expect(response.status).toBe(415);
  });

  it('keeps the small body limit on ordinary routes', async () => {
    const response = await fetch(`${base}/api/thing`, {
      method: 'POST',
      body: new Uint8Array(40_000),
      headers: { 'content-type': 'image/jpeg', 'x-lair-admin': '1' },
    });
    expect(response.status).toBe(413);
  });

  it('turns HttpError into its status and user message', async () => {
    const response = await fetch(`${base}/api/denied`);
    expect(response.status).toBe(409);
    expect(await response.json()).toEqual({ error: 'taken', message: 'Уже решено' });
  });

  it('marks the session cookie Secure only when asked', async () => {
    const plain = (await enter(port)).headers.get('set-cookie') ?? '';
    const secure = (await enter(securePort)).headers.get('set-cookie') ?? '';
    expect(plain).toContain('HttpOnly');
    expect(plain).not.toContain('Secure');
    expect(secure).toContain('; Secure');
  });

  it('serves the page with a strict CSP and no cache', async () => {
    const response = await fetch(`${base}/`);
    expect(response.status).toBe(200);
    expect(response.headers.get('cache-control')).toContain('no-store');
    expect(response.headers.get('content-security-policy')).toContain("script-src 'self'");
  });
});
