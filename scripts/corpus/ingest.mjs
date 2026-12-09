#!/usr/bin/env node
/**
 * Нормализация HTML-выгрузки Telegram Desktop в JSONL.
 *
 * Вход  — папка ChatExport с messages.html, messages2.html, ...
 * Выход — <out>/messages.jsonl (по сообщению на строку) + <out>/meta.json
 *
 *   node scripts/corpus/ingest.mjs --in "<export dir>" --out "<corpus dir>"
 *
 * Что важно знать про этот формат:
 *
 *  - В HTML нет user id, только отображаемые имена, и Telegram рендерит
 *    ТЕКУЩЕЕ имя автора во всех его сообщениях за всю историю. Поэтому старые
 *    имена хозяина («Velipedastal Zamovsky», «Vsevolod Epinetov») в поле
 *    отправителя не встречаются вовсе — все его сообщения подписаны последним
 *    именем. Старое имя выживает только в блоке пересылки: там оно снимок на
 *    момент форварда.
 *  - Реакции в HTML-выгрузке ЕСТЬ (эмодзи + поимённый список отреагировавших).
 *    В JSON-выгрузке их нет — здесь HTML богаче.
 *  - Класс `joined` = продолжение предыдущего автора, блок from_name отсутствует;
 *    автора надо тащить с прошлого сообщения.
 *  - У пересланного сообщения два блока from_name: внешний (кто переслал) и
 *    внутренний, внутри `forwarded body` (исходный автор). Различаем по позиции.
 *  - Дата лежит в атрибуте title с собственным UTC-офсетом, который за годы менялся.
 *  - Топики форумной группы выгрузка сплющивает: принадлежность сообщения топику
 *    не сохраняется, остаются только служебные записи о создании топиков.
 *    Тредовая структура восстановима только по reply.
 */

import { createWriteStream } from 'node:fs';
import { readdir, readFile, writeFile, mkdir } from 'node:fs/promises';
import { join } from 'node:path';

const HOST_NAMES = ['Vsevolod Epinetov', 'Velipedastal Zamovsky', 'Гоблин Шеф'];

function parseArgs() {
  const args = process.argv.slice(2);
  const get = (flag) => {
    const i = args.indexOf(flag);
    return i === -1 ? null : args[i + 1];
  };
  const inDir = get('--in');
  const outDir = get('--out');
  if (!inDir || !outDir) {
    console.error('usage: ingest.mjs --in <export dir> --out <corpus dir>');
    process.exit(1);
  }
  return { inDir, outDir };
}

const ENTITIES = {
  '&lt;': '<',
  '&gt;': '>',
  '&amp;': '&',
  '&quot;': '"',
  '&apos;': "'",
  '&nbsp;': ' ',
  '&laquo;': '«',
  '&raquo;': '»',
  '&hellip;': '…',
  '&mdash;': '—',
  '&ndash;': '–',
  '&bull;': '•',
  '&deg;': '°',
  '&copy;': '©',
  '&reg;': '®',
  '&trade;': '™',
};

function decodeEntities(s) {
  return s
    .replace(/&#(\d+);/g, (_, code) => String.fromCodePoint(Number(code)))
    .replace(/&#[xX]([0-9a-fA-F]+);/g, (_, hex) => String.fromCodePoint(parseInt(hex, 16)))
    .replace(/&[a-zA-Z]+;/g, (ent) => ENTITIES[ent] ?? ent);
}

function stripTags(s) {
  return decodeEntities(s.replace(/<[^>]+>/g, '')).trim();
}

/** Достаёт плоский текст из блока `<div class="text">`, попутно собирая ссылки. */
function extractText(html, links) {
  let s = html;
  s = s.replace(/<br\s*\/?>/gi, '\n');
  s = s.replace(/<a\s+[^>]*href="([^"]*)"[^>]*>([\s\S]*?)<\/a>/gi, (_, href, inner) => {
    if (/^https?:\/\//i.test(href)) links.push(href);
    return inner;
  });
  s = s.replace(/<[^>]+>/g, '');
  s = decodeEntities(s);
  return s.replace(/[ \t]+\n/g, '\n').trim();
}

/** "01.06.2023 16:12:03 UTC+02:00" -> ISO + локальные час и дата. */
function parseDate(title) {
  const m = title.match(
    /^(\d{2})\.(\d{2})\.(\d{4}) (\d{2}):(\d{2}):(\d{2}) UTC([+-]\d{2}):(\d{2})$/,
  );
  if (!m) return null;
  const [, dd, mm, yyyy, hh, mi, ss, offH, offM] = m;
  const date = new Date(`${yyyy}-${mm}-${dd}T${hh}:${mi}:${ss}${offH}:${offM}`);
  if (Number.isNaN(date.getTime())) return null;
  // Активность по часам считается по стенным часам чата, а не по UTC.
  return { iso: date.toISOString(), localHour: Number(hh), localDate: `${yyyy}-${mm}-${dd}` };
}

const MEDIA_MARKERS = [
  [/media_photo/, 'photo'],
  [/media_video/, 'video'],
  [/media_voice_message/, 'voice'],
  [/media_audio_file/, 'audio'],
  [/media_poll/, 'poll'],
  [/media_location/, 'location'],
  [/media_contact/, 'contact'],
  [/sticker/, 'sticker'],
  [/animated/, 'animation'],
  [/media_file/, 'file'],
];

function detectMedia(chunk) {
  if (!/<div class="media_wrap/.test(chunk)) return null;
  for (const [re, kind] of MEDIA_MARKERS) if (re.test(chunk)) return kind;
  return 'other';
}

/**
 * Реакции: эмодзи + поимённый список тех, кто её поставил.
 *
 * Блок реакций нельзя ограничить ближайшим `</div>`: внутри userpics сидят
 * вложенные div'ы, и non-greedy обрывается на первом же из них. Блок всегда
 * последний в сообщении, поэтому берём его до конца чанка (чанк уже обрезан
 * по началу следующего сообщения) и режем по началам отдельных реакций.
 */
function extractReactions(chunk) {
  const start = chunk.indexOf('<span class="reactions">');
  if (start === -1) return [];
  const block = chunk.slice(start);

  const starts = [];
  const re = /<span class="reaction(?: active)?">/g;
  let m;
  while ((m = re.exec(block)) !== null) starts.push(m.index);

  const out = [];
  for (let i = 0; i < starts.length; i += 1) {
    const seg = block.slice(starts[i], i + 1 < starts.length ? starts[i + 1] : block.length);
    const emojiMatch = seg.match(/<span class="emoji">([\s\S]*?)<\/span>/);
    if (!emojiMatch) continue;
    const users = [];
    const userRe = /<div class="initials"[^>]*title="([^"]*)"/g;
    let u;
    while ((u = userRe.exec(seg)) !== null) users.push(decodeEntities(u[1]));
    out.push({ emoji: stripTags(emojiMatch[1]), count: users.length, users });
  }
  return out;
}

function fileIndex(name) {
  const m = name.match(/^messages(\d*)\.html$/);
  if (!m) return null;
  return m[1] === '' ? 1 : Number(m[1]);
}

async function main() {
  const { inDir, outDir } = parseArgs();
  await mkdir(outDir, { recursive: true });

  const files = (await readdir(inDir))
    .map((name) => ({ name, idx: fileIndex(name) }))
    .filter((f) => f.idx !== null)
    .sort((a, b) => a.idx - b.idx);

  if (files.length === 0) {
    console.error(`no messages*.html found in ${inDir}`);
    process.exit(1);
  }

  const out = createWriteStream(join(outDir, 'messages.jsonl'), { encoding: 'utf8' });
  const hostSet = new Set(HOST_NAMES.map((n) => n.toLowerCase()));

  const meta = {
    exportDir: inDir,
    files: files.length,
    hostNames: HOST_NAMES,
    parsedAt: new Date().toISOString(),
    counts: {
      total: 0,
      service: 0,
      message: 0,
      skippedNoDate: 0,
      media: 0,
      forwarded: 0,
      withReactions: 0,
      reactionsTotal: 0,
      carriedAuthor: 0,
      unknownAuthor: 0,
    },
    service: {},
    authors: {},
    forwardSources: {},
    firstTs: null,
    lastTs: null,
    unparsedDates: [],
  };

  let lastAuthor = null;

  for (const { name } of files) {
    const html = await readFile(join(inDir, name), 'utf8');

    // Структура ровная, DOM-парсер на 180 МБ только замедлил бы: режем по
    // началу блоков сообщений и разбираем каждый кусок регулярками.
    const starts = [];
    const startRe = /<div class="message /g;
    let m;
    while ((m = startRe.exec(html)) !== null) starts.push(m.index);

    for (let i = 0; i < starts.length; i += 1) {
      const chunk = html.slice(starts[i], i + 1 < starts.length ? starts[i + 1] : html.length);
      meta.counts.total += 1;

      const idMatch = chunk.match(/id="message(-?\d+)"/);
      const classMatch = chunk.match(/^<div class="message ([^"]*)"/);
      const cls = classMatch ? classMatch[1] : '';
      const id = idMatch ? Number(idMatch[1]) : null;

      if (cls.startsWith('service')) {
        meta.counts.service += 1;
        const body = chunk.match(/<div class="body details">([\s\S]*?)<\/div>/);
        if (body) {
          const text = stripTags(body[1]);
          const kind = /^\d{1,2} [A-Z][a-z]+ \d{4}$/.test(text)
            ? 'date_divider'
            : text
                .replace(/«[^»]*»/g, '…')
                .replace(/\s+/g, ' ')
                .slice(0, 60);
          meta.service[kind] = (meta.service[kind] ?? 0) + 1;
        }
        continue;
      }

      const dateMatch = chunk.match(/<div class="pull_right date details" title="([^"]+)"/);
      if (!dateMatch) {
        meta.counts.skippedNoDate += 1;
        continue;
      }
      const ts = parseDate(dateMatch[1]);
      if (!ts) {
        meta.counts.skippedNoDate += 1;
        if (meta.unparsedDates.length < 5) meta.unparsedDates.push(dateMatch[1]);
        continue;
      }

      // Внешний from_name — отправитель, внутренний (после начала forwarded body) —
      // исходный автор пересланного. Различаем строго по позиции в чанке.
      const fwdIdx = chunk.indexOf('<div class="forwarded body">');
      const forwarded = fwdIdx !== -1;
      const nameRe = /<div class="from_name">([\s\S]*?)<\/div>/g;
      let senderRaw = null;
      let forwardedFromRaw = null;
      let nm;
      while ((nm = nameRe.exec(chunk)) !== null) {
        // Внутри from_name может сидеть <span class="date details"> — срезаем.
        const value = stripTags(nm[1].replace(/<span[\s\S]*$/, ''));
        if (!value) continue;
        if (forwarded && nm.index > fwdIdx) {
          if (forwardedFromRaw === null) forwardedFromRaw = value;
        } else if (senderRaw === null) {
          senderRaw = value;
        }
      }

      let author = senderRaw;
      if (!author) {
        author = lastAuthor;
        if (author) meta.counts.carriedAuthor += 1;
      }
      if (author) lastAuthor = author;
      else meta.counts.unknownAuthor += 1;

      if (forwarded) {
        meta.counts.forwarded += 1;
        if (forwardedFromRaw) {
          meta.forwardSources[forwardedFromRaw] = (meta.forwardSources[forwardedFromRaw] ?? 0) + 1;
        }
      }

      const replyMatch = chunk.match(/#go_to_message(\d+)/);
      const media = detectMedia(chunk);
      if (media) meta.counts.media += 1;

      const reactions = extractReactions(chunk);
      if (reactions.length) {
        meta.counts.withReactions += 1;
        meta.counts.reactionsTotal += reactions.reduce((s, x) => s + x.count, 0);
      }

      const links = [];
      const texts = [];
      const textRe = /<div class="text">([\s\S]*?)<\/div>/g;
      let t;
      while ((t = textRe.exec(chunk)) !== null) {
        const piece = extractText(t[1], links);
        if (piece) texts.push(piece);
      }
      const text = texts.join('\n');

      const authorKey = author ?? '(unknown)';
      const role = hostSet.has(authorKey.toLowerCase()) ? 'host' : 'member';
      meta.authors[authorKey] = (meta.authors[authorKey] ?? 0) + 1;
      meta.counts.message += 1;
      if (!meta.firstTs || ts.iso < meta.firstTs) meta.firstTs = ts.iso;
      if (!meta.lastTs || ts.iso > meta.lastTs) meta.lastTs = ts.iso;

      out.write(
        `${JSON.stringify({
          id,
          ts: ts.iso,
          date: ts.localDate,
          hour: ts.localHour,
          author: authorKey,
          role,
          text,
          chars: text.length,
          replyTo: replyMatch ? Number(replyMatch[1]) : null,
          media,
          forwarded,
          forwardedFrom: forwardedFromRaw,
          reactions,
          reactionCount: reactions.reduce((s, x) => s + x.count, 0),
          links,
        })}\n`,
      );
    }
  }

  await new Promise((resolve) => out.end(resolve));

  meta.authorsTop = Object.entries(meta.authors)
    .sort((a, b) => b[1] - a[1])
    .slice(0, 60);
  meta.hostMessages = HOST_NAMES.reduce((sum, n) => sum + (meta.authors[n] ?? 0), 0);
  delete meta.authors;
  meta.forwardSourcesTop = Object.entries(meta.forwardSources)
    .sort((a, b) => b[1] - a[1])
    .slice(0, 30);
  delete meta.forwardSources;

  await writeFile(join(outDir, 'meta.json'), JSON.stringify(meta, null, 2), 'utf8');

  const c = meta.counts;
  console.log(`files:           ${meta.files}`);
  console.log(`messages:        ${c.message}  (service ${c.service}, no date ${c.skippedNoDate})`);
  console.log(`host messages:   ${meta.hostMessages}`);
  console.log(`media:           ${c.media}`);
  console.log(`forwarded:       ${c.forwarded}`);
  console.log(`with reactions:  ${c.withReactions}  (${c.reactionsTotal} reactions total)`);
  console.log(`author carried:  ${c.carriedAuthor}  unknown: ${c.unknownAuthor}`);
  console.log(`range:           ${meta.firstTs} .. ${meta.lastTs}`);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
