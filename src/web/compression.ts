import type { IncomingMessage } from 'node:http';
import { promisify } from 'node:util';
import { gzip, gzipSync } from 'node:zlib';

const gzipAsync = promisify(gzip);

/** Мельче этого сжатие не окупается: ответ и так влезает в один пакет. */
const MIN_BYTES = 1024;
const COMPRESSIBLE = new Set(['.html', '.css', '.js', '.svg']);

export const GZIP_HEADERS: Readonly<Record<string, string>> = {
  'content-encoding': 'gzip',
  vary: 'accept-encoding',
};

export function acceptsGzip(req: IncomingMessage): boolean {
  return /\bgzip\b(?!\s*;\s*q=0(?:\.0*)?\s*(?:,|$))/i.test(
    String(req.headers['accept-encoding'] ?? ''),
  );
}

/** Статика сжимается один раз при старте. */
export function compressAsset(file: { body: Buffer; ext: string }): Buffer | null {
  return COMPRESSIBLE.has(file.ext) && file.body.length >= MIN_BYTES
    ? gzipSync(file.body, { level: 9 })
    : null;
}

export async function compressReply(body: Buffer): Promise<Buffer | null> {
  return body.length >= MIN_BYTES ? gzipAsync(body) : null;
}
