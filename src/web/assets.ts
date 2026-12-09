import { createHash } from 'node:crypto';
import { readdirSync, readFileSync } from 'node:fs';
import { extname, join, relative, sep } from 'node:path';

/**
 * Статика с хешем содержимого в имени: app.js отдаётся как app.3f9c1a2b7e.js.
 *
 * Без хеша телеграм держит старый скрипт в своём кэше и не видит выкат —
 * страница грузит новую разметку, а код остаётся прошлый. С хешем каждый выкат
 * меняет имя файла, поэтому файл можно кэшировать навсегда, а страницу — никогда.
 *
 * Сперва картинки, потом текстовые файлы, и среди текстовых — сначала те, на
 * которые ссылаются другие (модуль раньше того, кто его импортирует). Ссылку надо
 * переписать до того, как считать хеш файла, где она стоит, — иначе новая
 * картинка или новый модуль не поменяют имя файла, который на них ссылается.
 * Ссылка переписывается, только если записана строкой в кавычках целиком:
 * "app.js", "./app.js" или "/app.js".
 * Считается один раз при старте: выкат всё равно перезапускает процесс.
 */

export interface AssetFile {
  body: Buffer;
  ext: string;
}

export interface AssetTable {
  page: Buffer;
  /** Имя с хешем → содержимое. Только эти имена кэшируются надолго. */
  hashed: Map<string, AssetFile>;
}

const PAGE = 'index.html';
const TEXT = new Set(['.js', '.css']);

export function buildAssets(publicRoot: string): AssetTable {
  const hashed = new Map<string, AssetFile>();
  const renames = new Map<string, string>();
  const files = listFiles(publicRoot).filter((name) => name !== PAGE);

  const add = (name: string, body: Buffer): void => {
    const ext = extname(name);
    const digest = createHash('sha256').update(body).digest('hex').slice(0, 10);
    const hashedName = `${name.slice(0, -ext.length)}.${digest}${ext}`;
    hashed.set(hashedName, { body, ext });
    renames.set(name, hashedName);
  };

  for (const name of files.filter((file) => !TEXT.has(extname(file)))) {
    add(name, readFileSync(join(publicRoot, name)));
  }
  const texts = new Map(
    files
      .filter((file) => TEXT.has(extname(file)))
      .map((file) => [file, readFileSync(join(publicRoot, file), 'utf8')] as const),
  );
  while (texts.size > 0) {
    const pending = [...texts.keys()];
    const ready = pending.filter((name) =>
      pending.every((other) => other === name || !references(texts.get(name)!, other)),
    );
    // Циклические импорты хешем не развязать: такие берём как есть, по очереди.
    for (const name of ready.length > 0 ? ready : pending.slice(0, 1)) {
      add(name, Buffer.from(rewrite(texts.get(name)!, renames), 'utf8'));
      texts.delete(name);
    }
  }

  const page = rewrite(readFileSync(join(publicRoot, PAGE), 'utf8'), renames);
  return { page: Buffer.from(page, 'utf8'), hashed };
}

const PREFIXES = ['', './', '/'];
const QUOTES = ['"', "'"];

function references(text: string, name: string): boolean {
  return PREFIXES.some((prefix) =>
    QUOTES.some((quote) => text.includes(`${quote}${prefix}${name}${quote}`)),
  );
}

function rewrite(text: string, renames: Map<string, string>): string {
  let result = text;
  for (const [name, hashedName] of renames) {
    for (const prefix of PREFIXES) {
      for (const quote of QUOTES) {
        result = result
          .split(`${quote}${prefix}${name}${quote}`)
          .join(`${quote}${prefix}${hashedName}${quote}`);
      }
    }
  }
  return result;
}

/** Пути относительно корня, через «/» — так они записаны в ссылках. */
function listFiles(root: string, dir = root): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const full = join(dir, entry.name);
    if (entry.isDirectory()) return listFiles(root, full);
    return [relative(root, full).split(sep).join('/')];
  });
}
