import { readFile } from 'node:fs/promises';
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import { join } from 'node:path';

import { buildAssets } from './assets';
import { acceptsGzip, compressAsset, compressReply, GZIP_HEADERS } from './compression';
import { CROSS_ORIGIN_READ, PROBE_BODY, withDirectOrigin } from './direct';

/**
 * Минимальный HTTP-слой: встроенный node:http без фреймворка.
 *
 * Фреймворк здесь не нужен — маршрутов единицы, зато на сервере осталось около
 * трёхсот мегабайт памяти, и каждая лишняя зависимость это и память, и ещё одна
 * вещь, которую придётся обновлять.
 *
 * Кук нет вовсе: мини-апка носит сессию в заголовке Authorization. Нет кук —
 * нет и подделки запроса между сайтами, то есть целый класс дыр просто
 * отсутствует. Куки понадобятся админке, но она живёт на другом домене.
 */

export interface RequestContext {
  req: IncomingMessage;
  url: URL;
  /** Значение Authorization: Bearer <...>, если прислали. */
  bearer?: string;
  body: unknown;
}

export type Handler = (ctx: RequestContext) => Promise<JsonReply> | JsonReply;

export interface JsonReply {
  status?: number;
  body: unknown;
}

const MIME: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.webp': 'image/webp',
  '.ico': 'image/x-icon',
};

const MAX_BODY_BYTES = 64 * 1024;

async function readBody(req: IncomingMessage): Promise<unknown> {
  if (req.method !== 'POST' && req.method !== 'PATCH') return undefined;
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of req) {
    const buffer = chunk as Buffer;
    size += buffer.length;
    if (size > MAX_BODY_BYTES) throw new Error('body too large');
    chunks.push(buffer);
  }
  if (chunks.length === 0) return undefined;
  try {
    return JSON.parse(Buffer.concat(chunks).toString('utf8'));
  } catch {
    throw new Error('body is not json');
  }
}

export interface ServerOptions {
  routes: Record<string, Handler>;
  /** Каталог статики; отдаётся всё, что не начинается с /api/. */
  publicDir: string;
  /** Каталог картинок релизов: имена — хеш содержимого, поэтому кэш вечный. */
  mediaDir: string;
  port: number;
  /** Домен в обход прокси, см. direct.ts; null — страница ходит только своим. */
  directOrigin: string | null;
  onError: (err: unknown, path: string) => void;
}

export function startServer(options: ServerOptions): ReturnType<typeof createServer> {
  const assets = buildAssets(options.publicDir);
  const { directOrigin } = options;
  const page = directOrigin ? withDirectOrigin(assets.page, directOrigin) : assets.page;
  const compressed = new Map(
    [...assets.hashed].map(([name, file]) => [name, compressAsset(file)] as const),
  );
  const crossOrigin = directOrigin ? CROSS_ORIGIN_READ : {};
  const directSource = directOrigin ? ` ${directOrigin}` : '';

  const server = createServer((req: IncomingMessage, res: ServerResponse) => {
    void handle(req, res).catch((err: unknown) => {
      options.onError(err, req.url ?? '');
      if (!res.headersSent) {
        res.writeHead(500, { 'content-type': 'application/json; charset=utf-8' });
      }
      res.end(JSON.stringify({ error: 'internal' }));
    });
  });

  async function handle(req: IncomingMessage, res: ServerResponse): Promise<void> {
    const url = new URL(req.url ?? '/', 'http://localhost');

    // Страница живёт внутри телеграма и больше нигде: запрещаем встраивание
    // куда-либо ещё и запрещаем подключать чужие скрипты.
    const baseHeaders: Record<string, string> = {
      'x-content-type-options': 'nosniff',
      'referrer-policy': 'no-referrer',
      'content-security-policy':
        "default-src 'self'; script-src 'self' https://telegram.org; " +
        `style-src 'self' 'unsafe-inline'; img-src 'self' data:${directSource}; connect-src 'self'${directSource}; ` +
        'frame-ancestors https://web.telegram.org https://telegram.org',
    };

    if (directOrigin && url.pathname === '/route-probe') {
      res.writeHead(200, {
        ...baseHeaders,
        ...crossOrigin,
        'content-type': 'text/plain; charset=utf-8',
        'cache-control': 'no-store',
      });
      res.end(PROBE_BODY);
      return;
    }

    if (url.pathname.startsWith('/api/')) {
      if (directOrigin && req.method === 'OPTIONS') {
        res.writeHead(204, { ...baseHeaders, ...crossOrigin });
        res.end();
        return;
      }
      const key = `${req.method ?? 'GET'} ${url.pathname}`;
      const handler = options.routes[key];
      if (!handler) {
        res.writeHead(404, {
          ...baseHeaders,
          ...crossOrigin,
          'content-type': 'application/json; charset=utf-8',
        });
        res.end(JSON.stringify({ error: 'not_found' }));
        return;
      }

      const auth = req.headers.authorization;
      const bearer = auth?.startsWith('Bearer ') ? auth.slice(7) : undefined;
      const body = await readBody(req);
      const reply = await handler({ req, url, bearer, body });

      const json = Buffer.from(JSON.stringify(reply.body), 'utf8');
      const packed = acceptsGzip(req) ? await compressReply(json) : null;
      res.writeHead(reply.status ?? 200, {
        ...baseHeaders,
        ...crossOrigin,
        ...(packed ? GZIP_HEADERS : {}),
        'content-type': 'application/json; charset=utf-8',
        'cache-control': 'no-store',
      });
      res.end(packed ?? json);
      return;
    }

    // --- картинки релизов ----------------------------------------------
    const media = /^\/media\/([0-9a-f]{16}\.(webp|jpg))$/.exec(url.pathname);
    if (media?.[1]) {
      try {
        const body = await readFile(join(options.mediaDir, media[1]));
        res.writeHead(200, {
          ...baseHeaders,
          'content-type': media[2] === 'jpg' ? 'image/jpeg' : 'image/webp',
          'cache-control': 'public, max-age=31536000, immutable',
        });
        res.end(body);
      } catch {
        res.writeHead(404, { ...baseHeaders, 'content-type': 'text/plain; charset=utf-8' });
        res.end('нет такой картинки');
      }
      return;
    }

    // --- статика ---------------------------------------------------------
    const name = url.pathname.replace(/^\/+/, '');
    if (name === '' || name === 'index.html') {
      res.writeHead(200, {
        ...baseHeaders,
        'content-type': MIME['.html'],
        'cache-control': 'no-store',
      });
      res.end(page);
      return;
    }
    const asset = assets.hashed.get(name);
    if (!asset) {
      res.writeHead(404, { ...baseHeaders, 'content-type': 'text/plain; charset=utf-8' });
      res.end('нет такой страницы');
      return;
    }
    const packed = acceptsGzip(req) ? compressed.get(name) : null;
    res.writeHead(200, {
      ...baseHeaders,
      ...(packed ? GZIP_HEADERS : {}),
      'content-type': MIME[asset.ext] ?? 'application/octet-stream',
      'cache-control': 'public, max-age=31536000, immutable',
    });
    res.end(packed ?? asset.body);
  }

  server.listen(options.port, '127.0.0.1');
  return server;
}
