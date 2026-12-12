import { readFile, stat } from 'node:fs/promises';
import { join } from 'node:path';

/**
 * Снимок шеринга: что есть в источниках по студиям и месяцам и что из этого уже в логове.
 *
 * Считает его пайплайн на своей машине (каталог источников живёт там) и кладёт сюда одним
 * сжатым файлом. Админка его не разбирает, а отдаёт браузеру как есть: памяти у процесса
 * мало, а разжатый снимок — несколько мегабайт.
 */

const SNAPSHOT_FILE = 'sharing.json.gz';

let dataDir = '/app/data';
let cached: { modifiedMs: number; body: Buffer } | null = null;

export function configureSharing(dir: string): void {
  dataDir = dir;
  cached = null;
}

/** Сжатый снимок или null, если пайплайн его ещё не клал. */
export async function readSharingSnapshot(): Promise<Buffer | null> {
  const file = join(dataDir, SNAPSHOT_FILE);
  const info = await stat(file).catch(() => null);
  if (!info?.isFile()) return null;
  if (cached?.modifiedMs !== info.mtimeMs) {
    cached = { modifiedMs: info.mtimeMs, body: await readFile(file) };
  }
  return cached.body;
}
