#!/usr/bin/env node
/**
 * Собирает few-shot примеры из корпуса в TS-модуль, который компилируется
 * вместе с остальным кодом.
 *
 *   node scripts/corpus/build-fewshot.mjs --corpus "<corpus dir>"
 *
 * Два набора с разным назначением:
 *  - серии реплик хозяина (для draft-post и draft-reply) — показывают, что он
 *    пишет очередью огрызков, а не абзацем;
 *  - живые треды с реакциями (для draft-reply) — показывают, как идёт разговор.
 *
 * Примеры отбираются стратифицированно по месяцам: иначе выборка окажется
 * слепком одной недели и голос уедет в её случайные особенности.
 */

import { createReadStream } from 'node:fs';
import { writeFile } from 'node:fs/promises';
import { createInterface } from 'node:readline';
import { join } from 'node:path';

const HOST = 'Гоблин Шеф';
const BURST_GAP_MS = 5 * 60 * 1000;

function parseArgs() {
  const args = process.argv.slice(2);
  const i = args.indexOf('--corpus');
  if (i === -1) {
    console.error('usage: build-fewshot.mjs --corpus <corpus dir>');
    process.exit(1);
  }
  return { corpusDir: args[i + 1] };
}

const clean = (s) => s.replace(/\s+/g, ' ').trim();

function pickSpread(items, limit) {
  // Раскладываем по месяцам и берём по кругу, пока не наберём лимит.
  const byMonth = new Map();
  for (const it of items) {
    const k = it.month;
    if (!byMonth.has(k)) byMonth.set(k, []);
    byMonth.get(k).push(it);
  }
  const buckets = [...byMonth.values()];
  const out = [];
  let idx = 0;
  while (out.length < limit && buckets.some((b) => b.length)) {
    const b = buckets[idx % buckets.length];
    if (b.length) out.push(b.shift());
    idx += 1;
  }
  return out;
}

async function main() {
  const { corpusDir } = parseArgs();

  const byId = new Map();
  const messages = [];
  const rl = createInterface({
    input: createReadStream(join(corpusDir, 'messages.jsonl'), { encoding: 'utf8' }),
    crlfDelay: Infinity,
  });
  for await (const line of rl) {
    if (!line.trim()) continue;
    const m = JSON.parse(line);
    messages.push(m);
    byId.set(m.id, m);
  }

  // ---- серии хозяина ----
  const bursts = [];
  let current = null;
  for (const m of messages) {
    if (m.author !== HOST || !m.text) {
      current = null;
      continue;
    }
    const ts = new Date(m.ts).getTime();
    if (current && ts - current.lastTs <= BURST_GAP_MS) {
      current.lines.push(clean(m.text));
      current.lastTs = ts;
      current.reactions += m.reactionCount;
    } else {
      const parent = m.replyTo ? byId.get(m.replyTo) : null;
      current = {
        month: m.date.slice(0, 7),
        prompt:
          parent && parent.text ? `${parent.author}: ${clean(parent.text).slice(0, 200)}` : null,
        lines: [clean(m.text)],
        lastTs: ts,
        reactions: m.reactionCount,
      };
      bursts.push(current);
    }
  }

  // Объявления (очень длинные) в few-shot для болтовни только мешают: они
  // тянут модель в парадный регистр. Держим их отдельным, коротким набором.
  const chatBursts = bursts.filter(
    (b) => b.lines.join(' ').length < 400 && b.lines.every((l) => l.length < 200),
  );
  const announcements = bursts.filter((b) => b.lines.join(' ').length >= 400);

  const chosenChat = pickSpread(
    chatBursts.filter((b) => b.lines.length >= 2 || b.prompt),
    60,
  );

  // ---- треды ----
  const children = new Map();
  for (const m of messages) {
    if (!m.replyTo) continue;
    if (!children.has(m.replyTo)) children.set(m.replyTo, []);
    children.get(m.replyTo).push(m);
  }
  const threads = [];
  for (const m of messages) {
    const kids = children.get(m.id);
    if (!kids || kids.length < 2 || !m.text) continue;
    const participants = new Set([m.author, ...kids.map((k) => k.author)]);
    if (participants.size < 2) continue;
    const reactions = kids.reduce((s, k) => s + k.reactionCount, m.reactionCount);
    if (reactions < 2) continue;
    threads.push({
      month: m.date.slice(0, 7),
      reactions,
      lines: [
        `${m.author}: ${clean(m.text).slice(0, 220)}`,
        ...kids
          .filter((k) => k.text)
          .slice(0, 5)
          .map((k) => `${k.author}: ${clean(k.text).slice(0, 220)}`),
      ],
    });
  }
  threads.sort((a, b) => b.reactions - a.reactions);
  const chosenThreads = pickSpread(threads.slice(0, 600), 40);

  // ---- рендер ----
  const renderBurst = (b) =>
    (b.prompt ? `← ${b.prompt}\n` : '') + b.lines.map((l) => `Шеф: ${l}`).join('\n');

  const hostText = chosenChat.map(renderBurst).join('\n\n');
  const announceText = announcements
    .slice(0, 2)
    .map((b) => b.lines.join('\n').slice(0, 2500))
    .join('\n\n---\n\n');
  const threadText = chosenThreads.map((t) => t.lines.join('\n')).join('\n\n');

  const esc = (s) => s.replace(/\\/g, '\\\\').replace(/`/g, '\\`').replace(/\$\{/g, '\\${');

  const out = `/* eslint-disable */
// СГЕНЕРИРОВАНО scripts/corpus/build-fewshot.mjs — не править руками.
// Источник: выгрузка группы «Бережливый гоблин», ${messages.length} сообщений.
// Пересобрать после обновления выгрузки:
//   node scripts/corpus/build-fewshot.mjs --corpus <corpus dir>

/** Серии реплик хозяина: показывают очередь огрызков вместо абзаца. */
const HOST_BURSTS = \`${esc(hostText)}\`;

/** Регистр объявления — длинный парадный формат. Отдельно, чтобы не «заражал» болтовню. */
const HOST_ANNOUNCEMENTS = \`${esc(announceText)}\`;

/** Живые треды: как идёт разговор в группе. */
const THREADS = \`${esc(threadText)}\`;

export function hostExamples(): string {
  return HOST_BURSTS;
}

export function announcementExamples(): string {
  return HOST_ANNOUNCEMENTS;
}

export function threadExamples(): string {
  return THREADS;
}
`;

  const target = join(process.cwd(), 'src', 'features', 'autopilot', 'brain', 'examples.ts');
  await writeFile(target, out, 'utf8');
  console.log(
    `examples.ts: ${chosenChat.length} серий хозяина, ${announcements.length ? 2 : 0} объявлений, ${chosenThreads.length} тредов, ${out.length} байт`,
  );
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
