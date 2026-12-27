import { randomBytes } from 'node:crypto';

/**
 * Прямой домен мини-апки, мимо прокси в Москве. Кто им пользуется, решает страница:
 * web-public/route.js.
 */

/**
 * Проба заметно больше 16–20 КБ: в РФ соединение с сервером открывается, а данные
 * замирают примерно на этом объёме. Случайная, чтобы её никто не сжал по дороге.
 */
export const PROBE_BODY = randomBytes(24 * 1024).toString('hex');

/**
 * Звёздочка безопасна: кук нет, сессия едет в Authorization, и чужой странице взять её негде.
 * Методов, кроме чтения, нет намеренно: действия ходят только через основной домен.
 */
export const CROSS_ORIGIN_READ: Readonly<Record<string, string>> = {
  'access-control-allow-origin': '*',
  'access-control-allow-methods': 'GET',
  'access-control-allow-headers': 'authorization',
  'access-control-max-age': '86400',
};

/** Пустая настройка — прямого пути нет. Кривая — не стартуем: она попадает в CSP и в страницу. */
export function parseDirectOrigin(value: string | undefined): string | null {
  if (!value) return null;
  const { origin, protocol, hostname } = new URL(value);
  const isLocal = protocol === 'http:' && hostname === '127.0.0.1';
  if (protocol !== 'https:' && !isLocal) throw new Error('WEB_DIRECT_ORIGIN: нужен https');
  return origin;
}

export function withDirectOrigin(page: Buffer, origin: string): Buffer {
  const meta = `<meta name="lair-direct" content="${origin}" data-probe-size="${PROBE_BODY.length}" />`;
  return Buffer.from(
    page.toString('utf8').replace('</head>', () => `  ${meta}\n</head>`),
    'utf8',
  );
}
