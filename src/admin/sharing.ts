import { readFile, stat } from 'node:fs/promises';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { gunzip } from 'node:zlib';

import { studioKey } from '../shared/studio-key';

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

export type SharingMatch =
  | { state: 'found'; name: string }
  | { state: 'ambiguous' }
  | { state: 'missing' };

interface SnapshotStudio {
  name: string;
  variants?: string[];
}

/**
 * Студии шеринга для имён из голосования. Написание из вариантов засчитываем, только если
 * оно ведёт к одной студии. null — снимка нет, судить не по чему. Снимок разжимается
 * здесь раз в месяц, при автоматическом утверждении, и в памяти не остаётся.
 */
export async function matchSharing(
  names: readonly string[],
): Promise<Map<string, SharingMatch> | null> {
  const packed = await readSharingSnapshot();
  if (!packed) return null;
  const snapshot = JSON.parse(String(await promisify(gunzip)(packed))) as {
    studios: SnapshotStudio[];
  };
  const wanted = new Map(names.map((name) => [studioKey(name), name]));
  const byName = new Map<string, string>();
  const byVariant = new Map<string, Set<string>>();
  for (const studio of snapshot.studios) {
    const key = studioKey(studio.name);
    if (wanted.has(key) && !byName.has(key)) byName.set(key, studio.name);
    for (const variant of studio.variants ?? []) {
      const variantKey = studioKey(variant);
      if (!wanted.has(variantKey)) continue;
      byVariant.set(variantKey, (byVariant.get(variantKey) ?? new Set()).add(studio.name));
    }
  }
  return new Map(
    names.map((name): [string, SharingMatch] => {
      const key = studioKey(name);
      const exact = byName.get(key);
      if (exact) return [name, { state: 'found', name: exact }];
      const variants = [...(byVariant.get(key) ?? [])];
      if (variants.length === 0) return [name, { state: 'missing' }];
      return [
        name,
        variants.length === 1 ? { state: 'found', name: variants[0]! } : { state: 'ambiguous' },
      ];
    }),
  );
}
