import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';

import { buildAssets } from '../web/assets';

/**
 * HTTP-слой админки: тот же встроенный node:http, что у мини-апки, но со своими
 * правилами, потому что админка живёт в обычном браузере, а не в телеграме.
 *
 *  — Сессия в куке HttpOnly + SameSite=Strict: из скрипта её не достать, на
 *    чужой странице браузер её не пришлёт.
 *  — Любой POST обязан нести заголовок ADMIN_HEADER. Чужая страница может
 *    отправить форму, но не может добавить свой заголовок без разрешения CORS,
 *    которого мы не даём, — подделка запроса не проходит даже без SameSite.
 *  — Host обязан совпадать с адресом админки: иначе чужой домен, перенаправленный
 *    на 10.66.0.1, читал бы ответы из браузера того, кто сидит в VPN.
 */

export const ADMIN_HEADER = 'x-lair-admin';

export interface RequestContext {
  req: IncomingMessage;
  url: URL;
  body: unknown;
  /** Значение куки сессии, если пришла. */
  sessionToken?: string;
  remoteAddress: string;
  /** Через какую дверь пришёл запрос: по VPN или через имя за Cloudflare Access. */
  door: 'private' | 'public';
}

export interface JsonReply {
  status?: number;
  body: unknown;
  /** Выставить или стереть куку сессии. */
  setSession?: { token: string; maxAgeSeconds: number } | 'clear';
}

export interface BinaryReply {
  status?: number;
  binary: Buffer;
  contentType: string;
  /** Тело уже сжато: браузер разожмёт сам. */
  encoding?: 'gzip';
}

export type Handler = (ctx: RequestContext) => Promise<JsonReply | BinaryReply>;

const MIME: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.ico': 'image/x-icon',
};

const MAX_BODY_BYTES = 32 * 1024;
const MAX_UPLOAD_BYTES = 12 * 1024 * 1024;
const UPLOAD_TYPES: ReadonlySet<string> = new Set(['image/jpeg', 'image/png']);

const BASE_HEADERS: Readonly<Record<string, string>> = {
  'x-content-type-options': 'nosniff',
  'referrer-policy': 'no-referrer',
  'x-frame-options': 'DENY',
  'content-security-policy':
    // Шрифты IBM Plex дизайн-система тянет из Google Fonts — только стили и файлы шрифтов.
    "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline' https://fonts.googleapis.com; " +
    'font-src https://fonts.gstatic.com; ' +
    "img-src 'self' data: blob:; connect-src 'self'; frame-ancestors 'none'; " +
    "base-uri 'none'; form-action 'none'",
};

/** Обычное тело — JSON до 32 КБ. Маршрут из uploadRoutes получает картинку как есть, Buffer-ом. */
async function readBody(input: { req: IncomingMessage; upload: boolean }): Promise<unknown> {
  const { req, upload } = input;
  if (req.method !== 'POST') return undefined;
  if (upload && !UPLOAD_TYPES.has(req.headers['content-type'] ?? '')) {
    throw new HttpError(415, 'not_image', 'Нужна картинка JPEG или PNG');
  }
  const limit = upload ? MAX_UPLOAD_BYTES : MAX_BODY_BYTES;
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of req) {
    const buffer = chunk as Buffer;
    size += buffer.length;
    if (size > limit) throw new HttpError(413, 'too_large', 'Файл слишком большой');
    chunks.push(buffer);
  }
  if (upload) return Buffer.concat(chunks);
  if (chunks.length === 0) return undefined;
  try {
    return JSON.parse(Buffer.concat(chunks).toString('utf8'));
  } catch {
    throw new HttpError(400, 'bad_json');
  }
}

export class HttpError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    readonly userMessage?: string,
  ) {
    super(code);
  }
}

function readCookie(header: string | undefined, name: string): string | undefined {
  if (!header) return undefined;
  for (const part of header.split(';')) {
    const [key, ...rest] = part.trim().split('=');
    if (key === name) return decodeURIComponent(rest.join('='));
  }
  return undefined;
}

export interface AdminServerOptions {
  routes: Record<string, Handler>;
  /** Ключи маршрутов (`POST /api/…`), которым тело приходит картинкой, а не JSON. */
  uploadRoutes?: ReadonlySet<string>;
  publicDir: string;
  host: string;
  /** Другие допустимые заголовки Host, целиком: имя за nginx (`lair-admin.deadnode.dev`) или имя с портом. */
  aliases?: readonly string[];
  port: number;
  cookieName: string;
  /** Кука только по https: включать, когда вход идёт через имя за nginx с сертификатом. */
  secureCookie?: boolean;
  /** Имя за Cloudflare Access: `admit` проверяет подписанный токен запроса. */
  publicDoor?: { host: string; admit: (req: IncomingMessage) => Promise<boolean> };
  onError: (err: unknown, path: string) => void;
}

export function startAdminServer(options: AdminServerOptions): Server {
  const assets = buildAssets(options.publicDir);
  const expectedHost = `${options.host}:${options.port}`;
  const allowedHosts = new Set([expectedHost, ...(options.aliases ?? [])]);
  // nginx на этом же сервере ходит к админке с её же адреса; настоящий адрес клиента — в X-Real-IP.
  const proxies = new Set([options.host, '127.0.0.1', '::ffff:' + options.host]);
  const clientAddress = (req: IncomingMessage): string => {
    const direct = req.socket.remoteAddress ?? 'unknown';
    const forwarded = req.headers['x-real-ip'];
    return proxies.has(direct) && typeof forwarded === 'string' && forwarded ? forwarded : direct;
  };

  const sendJson = (
    res: ServerResponse,
    status: number,
    body: unknown,
    extra: Record<string, string> = {},
  ) => {
    res.writeHead(status, {
      ...BASE_HEADERS,
      'content-type': MIME['.json']!,
      'cache-control': 'no-store',
      ...extra,
    });
    res.end(JSON.stringify(body));
  };

  const sessionCookie = (reply: JsonReply): Record<string, string> => {
    if (!reply.setSession) return {};
    const flags = `Path=/; HttpOnly; SameSite=Strict${options.secureCookie ? '; Secure' : ''}`;
    const base = `${options.cookieName}=; ${flags}`;
    if (reply.setSession === 'clear') return { 'set-cookie': `${base}; Max-Age=0` };
    return {
      'set-cookie': `${options.cookieName}=${encodeURIComponent(reply.setSession.token)}; ${flags}; Max-Age=${reply.setSession.maxAgeSeconds}`,
    };
  };

  async function handle(req: IncomingMessage, res: ServerResponse): Promise<void> {
    const publicDoor = options.publicDoor;
    const door = publicDoor && req.headers.host === publicDoor.host ? 'public' : 'private';
    if (door === 'public') {
      // Без токена Cloudflare дверь молчит одинаково на любой адрес: что за ней, не узнать.
      if (!(await publicDoor!.admit(req))) {
        res.writeHead(404, { ...BASE_HEADERS, 'content-type': 'text/plain; charset=utf-8' });
        res.end('not found');
        return;
      }
    } else if (!allowedHosts.has(req.headers.host ?? '')) {
      res.writeHead(421, { ...BASE_HEADERS, 'content-type': 'text/plain; charset=utf-8' });
      res.end('wrong host');
      return;
    }
    const url = new URL(req.url ?? '/', `http://${expectedHost}`);

    if (url.pathname.startsWith('/api/')) {
      const routeKey = `${req.method ?? 'GET'} ${url.pathname}`;
      const handler = options.routes[routeKey];
      if (!handler) {
        sendJson(res, 404, { error: 'not_found' });
        return;
      }
      if (req.method === 'POST' && req.headers[ADMIN_HEADER] !== '1') {
        sendJson(res, 403, { error: 'forbidden' });
        return;
      }
      let reply: JsonReply | BinaryReply;
      try {
        reply = await handler({
          req,
          url,
          body: await readBody({ req, upload: options.uploadRoutes?.has(routeKey) ?? false }),
          sessionToken: readCookie(req.headers.cookie, options.cookieName),
          remoteAddress: clientAddress(req),
          door,
        });
      } catch (err) {
        if (err instanceof HttpError) {
          sendJson(res, err.status, { error: err.code, message: err.userMessage });
          return;
        }
        throw err;
      }
      if ('binary' in reply) {
        res.writeHead(reply.status ?? 200, {
          ...BASE_HEADERS,
          'content-type': reply.contentType,
          'cache-control': 'private, max-age=300',
          ...(reply.encoding ? { 'content-encoding': reply.encoding } : {}),
        });
        res.end(reply.binary);
        return;
      }
      sendJson(res, reply.status ?? 200, reply.body, sessionCookie(reply));
      return;
    }

    if (req.method !== 'GET') {
      sendJson(res, 405, { error: 'method' });
      return;
    }

    const name = url.pathname.replace(/^\/+/, '');
    if (name === '' || name === 'index.html') {
      res.writeHead(200, {
        ...BASE_HEADERS,
        'content-type': MIME['.html']!,
        'cache-control': 'no-store',
      });
      res.end(assets.page);
      return;
    }
    const file = assets.hashed.get(name);
    if (!file) {
      res.writeHead(404, { ...BASE_HEADERS, 'content-type': 'text/plain; charset=utf-8' });
      res.end('нет такого файла');
      return;
    }
    res.writeHead(200, {
      ...BASE_HEADERS,
      'content-type': MIME[file.ext] ?? 'application/octet-stream',
      'cache-control': 'public, max-age=31536000, immutable',
    });
    res.end(file.body);
  }

  const server = createServer((req, res) => {
    void handle(req, res).catch((err: unknown) => {
      options.onError(err, req.url ?? '');
      if (!res.headersSent) sendJson(res, 500, { error: 'internal' });
      else res.end();
    });
  });
  server.listen(options.port, options.host);
  return server;
}
