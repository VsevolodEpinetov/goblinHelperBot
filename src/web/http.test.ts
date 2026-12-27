import { mkdtempSync, writeFileSync } from 'node:fs';
import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterEach, describe, expect, it } from 'vitest';

import { parseDirectOrigin } from './direct';
import { startServer } from './http';

const DIRECT = 'https://direct.example';
const SCRIPT = `/* ${'лор '.repeat(2000)} */`;
let server: Server | undefined;

afterEach(() => {
  server?.close();
});

async function start(directOrigin: string | null): Promise<string> {
  const publicDir = mkdtempSync(join(tmpdir(), 'lair-http-'));
  writeFileSync(join(publicDir, 'index.html'), '<head></head><script src="app.js"></script>');
  writeFileSync(join(publicDir, 'app.js'), SCRIPT);
  server = startServer({
    routes: {
      'GET /api/big': () => ({ body: { text: 'я'.repeat(5000) } }),
      'GET /api/small': () => ({ status: 401, body: { error: 'no_session' } }),
    },
    publicDir,
    mediaDir: publicDir,
    port: 0,
    directOrigin,
    onError: (err) => {
      throw err;
    },
  });
  if (!server.listening) await new Promise((resolve) => server?.once('listening', resolve));
  return `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
}

const plain = { headers: { 'accept-encoding': 'identity' } };

describe('compression', () => {
  it('packs scripts and large replies, and the content survives', async () => {
    const base = await start(null);
    const script = /src="([^"]+)"/.exec(await (await fetch(base)).text())?.[1];
    const packed = await fetch(`${base}/${script}`);
    expect(packed.headers.get('content-encoding')).toBe('gzip');
    expect(await packed.text()).toBe(SCRIPT);
    const reply = await fetch(`${base}/api/big`);
    expect(reply.headers.get('content-encoding')).toBe('gzip');
    expect(((await reply.json()) as { text: string }).text).toHaveLength(5000);
  });

  it('leaves small replies and clients without gzip alone', async () => {
    const base = await start(null);
    expect((await fetch(`${base}/api/small`)).headers.get('content-encoding')).toBeNull();
    expect((await fetch(`${base}/api/big`, plain)).headers.get('content-encoding')).toBeNull();
    const refused = await fetch(`${base}/api/big`, { headers: { 'accept-encoding': 'gzip;q=0' } });
    expect(refused.headers.get('content-encoding')).toBeNull();
  });
});

describe('direct origin', () => {
  it('is invisible until configured', async () => {
    const base = await start(null);
    const page = await fetch(base);
    expect(await page.text()).not.toContain('lair-direct');
    expect((await fetch(`${base}/route-probe`)).status).toBe(404);
    const reply = await fetch(`${base}/api/small`);
    expect(reply.headers.get('access-control-allow-origin')).toBeNull();
  });

  it('names the origin and a probe above the 20 KB cut-off', async () => {
    const base = await start(DIRECT);
    const page = await fetch(base);
    const html = await page.text();
    expect(html).toContain(`content="${DIRECT}"`);
    expect(page.headers.get('content-security-policy')).toContain(`connect-src 'self' ${DIRECT};`);
    const probe = await (await fetch(`${base}/route-probe`)).text();
    expect(probe.length).toBeGreaterThan(40_000);
    expect(html).toContain(`data-probe-size="${probe.length}"`);
  });

  it('allows reading but not acting from another origin', async () => {
    const base = await start(DIRECT);
    const preflight = await fetch(`${base}/api/big`, { method: 'OPTIONS' });
    expect(preflight.status).toBe(204);
    expect(preflight.headers.get('access-control-allow-methods')).toBe('GET');
    expect(preflight.headers.get('access-control-allow-headers')).toBe('authorization');
    const denied = await fetch(`${base}/api/small`);
    expect(denied.headers.get('access-control-allow-origin')).toBe('*');
  });

  it('rejects anything but https', () => {
    expect(parseDirectOrigin(undefined)).toBeNull();
    expect(parseDirectOrigin('https://direct.example/path')).toBe(DIRECT);
    expect(() => parseDirectOrigin('http://direct.example')).toThrow();
  });
});
