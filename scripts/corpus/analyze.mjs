#!/usr/bin/env node
/**
 * Аналитика нормализованного корпуса: ритм, авторы, темы, стиль, что заходит.
 *
 *   node scripts/corpus/analyze.mjs --corpus "<corpus dir>"
 *
 * Пишет <corpus>/report.md — сводку, по которой собираются карты голоса.
 * Всё считается потоково по messages.jsonl, файл целиком в память не берётся.
 */

import { createReadStream } from 'node:fs';
import { writeFile } from 'node:fs/promises';
import { createInterface } from 'node:readline';
import { join } from 'node:path';

function parseArgs() {
  const args = process.argv.slice(2);
  const i = args.indexOf('--corpus');
  if (i === -1) {
    console.error('usage: analyze.mjs --corpus <corpus dir>');
    process.exit(1);
  }
  return { corpusDir: args[i + 1] };
}

const STOPWORDS = new Set(
  `и в во не что он на я с со как а то все она так его но да ты к у же вы за бы по только ее мне
   было вот от меня еще нет о из ему теперь когда даже ну вдруг ли если уже или ни быть был него до
   вас нибудь опять уж вам ведь там потом себя ничего ей может они тут где есть надо ней для мы тебя
   их чем была сам чтоб без будто чего раз тоже себе под будет ж тогда кто этот того потому этого
   какой совсем ним здесь этом один почти мой тем чтобы нее сейчас были куда зачем всех никогда
   можно при наконец два об другой хоть после над больше тот через эти нас про всего них какая много
   разве три эту моя впрочем хорошо свою этой перед иногда лучше чуть том нельзя такой им более
   всегда конечно всю между это как-то весь оно эта эти этих такие также ещё её нам вообще просто
   очень если бы то есть да нет ок хз бля мб те кое так-то ага угу вроде типа чет чё че ну-ну`
    .split(/\s+/)
    .filter(Boolean),
);

const PROFANITY_ROOTS = [
  ['хуй', /\bх[уy]+[йиеёя]|нахуй|похуй|хуёв|хуев|охуе|хуя\b/i],
  ['пизд', /пизд|пздц/i],
  ['бляд', /\bбля\b|блядь|бляд/i],
  ['ебат', /\bеб[аоуёея]|ёб|заеб|въеб|наеб|отъеб|проеб|уеб|подъеб/i],
  ['сука', /\bсук[аиуой]\b/i],
  ['говн', /говн|гавн/i],
  ['мудак', /мудак|мудил/i],
  ['срать', /\bсрать|насрать|сран/i],
  ['жоп', /\bжоп[аыуе]/i],
  ['дроч', /дроч/i],
];

const TOPIC_TERMS = {
  'принтеры и железо':
    /принтер|фдм|fdm|смол[аыуе]|resin|сатурн|saturn|mars|марс|elegoo|anycubic|photon|creality|бамбу|bambu|сопло|экструдер|матрица|экран|lcd|засветк/i,
  'печать и настройки':
    /поддержк|支撑|слайс|chitu|lychee|экспозиц|слой|адгези|отлип|прилипа|калибров|усадк|деформац|разрешение|антиалиас/i,
  'постобработка и покрас':
    /покрас|краск|грунт|праймер|аэрограф|кисть|вош|смывк|шейд|драйбраш|лак|матов|подставк|база|основани|мойк|изопропил|ipa|ультразвук/i,
  'модели и студии':
    /студи|релиз|kickstarter|кикстартер|патреон|patreon|myminifactory|cults|stl|скульпт|модел|минька|миник|фигурк|бюст/i,
  'варгейм и системы':
    /warhammer|вархаммер|40k|aos|сигмар|некрон|космодесант|тау|орк|эльдар|инфинити|infinity|bolt action|болтакшн|днд|d&d|подземель|настолк/i,
  'выкуп и деньги':
    /выкуп|скинул|скидк|оплат|подписк|рубл|доллар|цена|стоит|дорого|дешев|прайс|казна|звёзд|звезд/i,
  'организация логова': /группа|чат|логово|правил|админ|бан|топик|канал|бот|заявк|доступ|архив/i,
};

const push = (map, key, n = 1) => map.set(key, (map.get(key) ?? 0) + n);

function topN(map, n) {
  return [...map.entries()].sort((a, b) => b[1] - a[1]).slice(0, n);
}

function pct(part, whole) {
  return whole === 0 ? '0.0%' : `${((part / whole) * 100).toFixed(1)}%`;
}

function bar(value, max, width = 28) {
  const filled = max === 0 ? 0 : Math.round((value / max) * width);
  return '█'.repeat(filled) + '·'.repeat(width - filled);
}

const EMOJI_RE =
  /[\u{1F300}-\u{1FAFF}\u{2600}-\u{27BF}\u{1F1E6}-\u{1F1FF}\u{2B00}-\u{2BFF}\u{FE0F}\u{2190}-\u{21FF}]/gu;

function tokenize(text) {
  return text
    .toLowerCase()
    .replace(/https?:\/\/\S+/g, ' ')
    .replace(/[^a-zа-яё0-9-]+/gi, ' ')
    .split(/\s+/)
    .filter((w) => w.length > 2 && !STOPWORDS.has(w) && !/^\d+$/.test(w));
}

async function main() {
  const { corpusDir } = parseArgs();

  const stats = {
    total: 0,
    byMonth: new Map(),
    byHour: new Array(24).fill(0),
    byWeekday: new Array(7).fill(0),
    byAuthor: new Map(),
    authorChars: new Map(),
    authorReactions: new Map(),
    authorFirstSeen: new Map(),
    authorLastSeen: new Map(),
    lenBuckets: new Map(),
    mediaKinds: new Map(),
    textMessages: 0,
    emptyText: 0,
    replies: 0,
    questions: 0,
    forwarded: 0,
    reactionEmoji: new Map(),
    reactionGiver: new Map(),
    withReactions: 0,
    reactionsTotal: 0,
    domains: new Map(),
    topics: new Map(),
    style: {
      lowerStart: 0,
      noFinalPunct: 0,
      parenLaugh: 0,
      hasYo: 0,
      ellipsis: 0,
      multiExclaim: 0,
      allCapsWord: 0,
      emojiInText: 0,
      profanity: 0,
      latinMixed: 0,
      stretched: 0,
    },
    profanityByRoot: new Map(),
    words: new Map(),
    bigrams: new Map(),
    hostWords: new Map(),
    hostLen: [],
    charTotal: 0,
    byRole: new Map(),
    topReacted: [],
    byYearAuthors: new Map(),
  };

  const rl = createInterface({
    input: createReadStream(join(corpusDir, 'messages.jsonl'), { encoding: 'utf8' }),
    crlfDelay: Infinity,
  });

  // Сообщения самого бота — структурные карточки рейдов и голосований одинаковой
  // формы. Они резко искажают лексику, длину и биграммы, поэтому из статистики
  // исключаются: нас интересует, как пишут люди.
  const BOT_AUTHORS = new Set(['Гоблин Помощник']);

  for await (const line of rl) {
    if (!line.trim()) continue;
    const m = JSON.parse(line);
    if (BOT_AUTHORS.has(m.author)) continue;
    stats.total += 1;

    const month = m.date.slice(0, 7);
    const year = m.date.slice(0, 4);
    push(stats.byMonth, month);
    stats.byHour[m.hour] += 1;
    stats.byWeekday[new Date(m.ts).getUTCDay()] += 1;
    push(stats.byAuthor, m.author);
    push(stats.authorChars, m.author, m.chars);
    push(stats.byRole, m.role);
    stats.charTotal += m.chars;

    if (!stats.authorFirstSeen.has(m.author)) stats.authorFirstSeen.set(m.author, m.date);
    stats.authorLastSeen.set(m.author, m.date);

    if (!stats.byYearAuthors.has(year)) stats.byYearAuthors.set(year, new Map());
    push(stats.byYearAuthors.get(year), m.author);

    if (m.media) push(stats.mediaKinds, m.media);
    if (m.replyTo) stats.replies += 1;
    if (m.forwarded) stats.forwarded += 1;

    if (m.reactionCount > 0) {
      stats.withReactions += 1;
      stats.reactionsTotal += m.reactionCount;
      push(stats.authorReactions, m.author, m.reactionCount);
      for (const r of m.reactions) {
        push(stats.reactionEmoji, r.emoji, r.count);
        for (const u of r.users) push(stats.reactionGiver, u);
      }
      if (m.text && m.text.length > 15) {
        stats.topReacted.push({
          n: m.reactionCount,
          author: m.author,
          role: m.role,
          date: m.date,
          text: m.text.slice(0, 400),
          emoji: m.reactions.map((r) => `${r.emoji}${r.count}`).join(' '),
        });
        if (stats.topReacted.length > 4000) {
          stats.topReacted.sort((a, b) => b.n - a.n);
          stats.topReacted.length = 1500;
        }
      }
    }

    for (const link of m.links) {
      try {
        push(stats.domains, new URL(link).hostname.replace(/^www\./, ''));
      } catch {
        /* мусорная ссылка — пропускаем */
      }
    }

    const text = m.text;
    if (!text) {
      stats.emptyText += 1;
      continue;
    }
    stats.textMessages += 1;

    const len = text.length;
    const bucket =
      len <= 10
        ? '1–10'
        : len <= 30
          ? '11–30'
          : len <= 80
            ? '31–80'
            : len <= 200
              ? '81–200'
              : len <= 500
                ? '201–500'
                : '500+';
    push(stats.lenBuckets, bucket);

    if (text.includes('?')) stats.questions += 1;
    if (/^[а-яёa-z]/.test(text)) stats.style.lowerStart += 1;
    if (!/[.!?)…]$/.test(text.trim())) stats.style.noFinalPunct += 1;
    if (/\)\)/.test(text)) stats.style.parenLaugh += 1;
    if (/ё/i.test(text)) stats.style.hasYo += 1;
    if (/\.\.\.|…/.test(text)) stats.style.ellipsis += 1;
    if (/!{2,}/.test(text)) stats.style.multiExclaim += 1;
    if (/\b[А-ЯЁ]{3,}\b/.test(text)) stats.style.allCapsWord += 1;
    if (EMOJI_RE.test(text)) stats.style.emojiInText += 1;
    if (/[а-яё]/i.test(text) && /[a-z]{3,}/i.test(text)) stats.style.latinMixed += 1;
    if (/([а-яё])\1{2,}/i.test(text)) stats.style.stretched += 1;

    let profane = false;
    for (const [root, re] of PROFANITY_ROOTS) {
      if (re.test(text)) {
        push(stats.profanityByRoot, root);
        profane = true;
      }
    }
    if (profane) stats.style.profanity += 1;

    for (const [topic, re] of Object.entries(TOPIC_TERMS)) {
      if (re.test(text)) push(stats.topics, topic);
    }

    const tokens = tokenize(text);
    for (const w of tokens) push(stats.words, w);
    for (let i = 0; i + 1 < tokens.length; i += 1)
      push(stats.bigrams, `${tokens[i]} ${tokens[i + 1]}`);
    if (m.role === 'host') {
      for (const w of tokens) push(stats.hostWords, w);
      stats.hostLen.push(len);
    }
  }

  stats.topReacted.sort((a, b) => b.n - a.n);

  // ---------- отчёт ----------
  const L = [];
  const months = [...stats.byMonth.entries()].sort();
  const maxMonth = Math.max(...stats.byMonth.values());
  const totalText = stats.textMessages;

  L.push('# Корпус группы «Бережливый гоблин» — аналитическая сводка');
  L.push('');
  L.push(
    `Собрано ${stats.total.toLocaleString('ru')} сообщений, ${months[0][0]} — ${months.at(-1)[0]}.`,
  );
  L.push(
    `Символов всего: ${stats.charTotal.toLocaleString('ru')}. Средняя длина: ${(stats.charTotal / stats.total).toFixed(1)}.`,
  );
  L.push('');
  L.push('| Роль | Сообщений | Доля |');
  L.push('|---|---:|---:|');
  for (const [role, n] of topN(stats.byRole, 5))
    L.push(`| ${role} | ${n} | ${pct(n, stats.total)} |`);
  L.push('');

  L.push('## 1. Ритм: помесячно');
  L.push('');
  L.push('```');
  for (const [mon, n] of months) L.push(`${mon}  ${String(n).padStart(6)}  ${bar(n, maxMonth)}`);
  L.push('```');
  L.push('');

  L.push('## 2. Ритм: часы суток (локальное время чата)');
  L.push('');
  const maxHour = Math.max(...stats.byHour);
  L.push('```');
  stats.byHour.forEach((n, h) =>
    L.push(`${String(h).padStart(2, '0')}:00  ${String(n).padStart(6)}  ${bar(n, maxHour)}`),
  );
  L.push('```');
  L.push('');

  L.push('## 3. Ритм: дни недели');
  L.push('');
  const wd = ['вс', 'пн', 'вт', 'ср', 'чт', 'пт', 'сб'];
  const maxWd = Math.max(...stats.byWeekday);
  L.push('```');
  stats.byWeekday.forEach((n, d) => L.push(`${wd[d]}  ${String(n).padStart(6)}  ${bar(n, maxWd)}`));
  L.push('```');
  L.push('');

  L.push('## 4. Авторы');
  L.push('');
  L.push(
    '| # | Автор | Сообщений | Доля | Ср. длина | Реакций собрал | Реакций на сообщение | Первое | Последнее |',
  );
  L.push('|---:|---|---:|---:|---:|---:|---:|---|---|');
  topN(stats.byAuthor, 40).forEach(([a, n], i) => {
    const chars = stats.authorChars.get(a) ?? 0;
    const rx = stats.authorReactions.get(a) ?? 0;
    L.push(
      `| ${i + 1} | ${a} | ${n} | ${pct(n, stats.total)} | ${(chars / n).toFixed(0)} | ${rx} | ${(rx / n).toFixed(3)} | ${stats.authorFirstSeen.get(a)} | ${stats.authorLastSeen.get(a)} |`,
    );
  });
  L.push('');
  const top10 = topN(stats.byAuthor, 10).reduce((s, [, n]) => s + n, 0);
  L.push(
    `Топ-10 авторов дают ${pct(top10, stats.total)} всех сообщений. Всего уникальных авторов: ${stats.byAuthor.size}.`,
  );
  L.push('');

  L.push('### Состав ядра по годам (топ-10 каждого года)');
  L.push('');
  for (const [year, map] of [...stats.byYearAuthors.entries()].sort()) {
    L.push(
      `- **${year}**: ${topN(map, 10)
        .map(([a, n]) => `${a} (${n})`)
        .join(', ')}`,
    );
  }
  L.push('');

  L.push('## 5. Форма сообщения');
  L.push('');
  L.push('| Длина, символов | Сообщений | Доля от текстовых |');
  L.push('|---|---:|---:|');
  for (const b of ['1–10', '11–30', '31–80', '81–200', '201–500', '500+']) {
    L.push(
      `| ${b} | ${stats.lenBuckets.get(b) ?? 0} | ${pct(stats.lenBuckets.get(b) ?? 0, totalText)} |`,
    );
  }
  L.push('');
  L.push(
    `- Без текста (только медиа/стикер): ${stats.emptyText} (${pct(stats.emptyText, stats.total)})`,
  );
  L.push(`- Ответы на конкретное сообщение: ${stats.replies} (${pct(stats.replies, stats.total)})`);
  L.push(`- Содержат вопрос: ${stats.questions} (${pct(stats.questions, totalText)} текстовых)`);
  L.push(`- Пересланные: ${stats.forwarded} (${pct(stats.forwarded, stats.total)})`);
  L.push('');
  L.push('| Медиа | Сообщений |');
  L.push('|---|---:|');
  for (const [k, n] of topN(stats.mediaKinds, 12)) L.push(`| ${k} | ${n} |`);
  L.push('');

  L.push('## 6. Орфография, пунктуация, регистр');
  L.push('');
  L.push(
    'Доли считаются от текстовых сообщений — это профиль письма, который бот обязан воспроизводить.',
  );
  L.push('');
  L.push('| Признак | Сообщений | Доля |');
  L.push('|---|---:|---:|');
  const styleLabels = {
    lowerStart: 'начинается со строчной буквы',
    noFinalPunct: 'без финального знака препинания',
    parenLaugh: 'скобочный смех «))»',
    hasYo: 'содержит букву «ё»',
    ellipsis: 'многоточие',
    multiExclaim: 'несколько «!» подряд',
    allCapsWord: 'слово КАПСОМ',
    emojiInText: 'эмодзи в тексте',
    profanity: 'мат',
    latinMixed: 'латиница вперемешку с кириллицей',
    stretched: 'растянутые буквы (нуууу)',
  };
  for (const [k, label] of Object.entries(styleLabels)) {
    L.push(`| ${label} | ${stats.style[k]} | ${pct(stats.style[k], totalText)} |`);
  }
  L.push('');
  L.push('Мат по корням:');
  L.push('');
  L.push('| Корень | Сообщений |');
  L.push('|---|---:|');
  for (const [r, n] of topN(stats.profanityByRoot, 10)) L.push(`| ${r} | ${n} |`);
  L.push('');

  L.push('## 7. Темы');
  L.push('');
  L.push('Доля текстовых сообщений, задевающих тему (темы пересекаются).');
  L.push('');
  L.push('| Тема | Сообщений | Доля |');
  L.push('|---|---:|---:|');
  for (const [t, n] of topN(stats.topics, 20)) L.push(`| ${t} | ${n} | ${pct(n, totalText)} |`);
  L.push('');

  L.push('## 8. Лексика');
  L.push('');
  L.push('### Топ-120 слов (без стоп-слов)');
  L.push('');
  L.push('```');
  const words = topN(stats.words, 120);
  for (let i = 0; i < words.length; i += 4) {
    L.push(
      words
        .slice(i, i + 4)
        .map(([w, n]) => `${w} ${n}`.padEnd(26))
        .join(''),
    );
  }
  L.push('```');
  L.push('');
  L.push('### Топ-60 биграмм');
  L.push('');
  L.push('```');
  const bigrams = topN(stats.bigrams, 60);
  for (let i = 0; i < bigrams.length; i += 2) {
    L.push(
      bigrams
        .slice(i, i + 2)
        .map(([w, n]) => `${w} — ${n}`.padEnd(44))
        .join(''),
    );
  }
  L.push('```');
  L.push('');

  L.push('## 9. Реакции — что заходит');
  L.push('');
  L.push(
    `Сообщений с реакциями: ${stats.withReactions} (${pct(stats.withReactions, stats.total)}). Реакций всего: ${stats.reactionsTotal}.`,
  );
  L.push('');
  L.push('| Эмодзи | Раз поставлено |');
  L.push('|---|---:|');
  for (const [e, n] of topN(stats.reactionEmoji, 25)) L.push(`| ${e} | ${n} |`);
  L.push('');
  L.push('Кто чаще всех ставит реакции:');
  L.push('');
  L.push('| Участник | Реакций поставил |');
  L.push('|---|---:|');
  for (const [u, n] of topN(stats.reactionGiver, 20)) L.push(`| ${u} | ${n} |`);
  L.push('');

  L.push('### Топ-40 сообщений по числу реакций');
  L.push('');
  for (const t of stats.topReacted.slice(0, 40)) {
    L.push(
      `**${t.n}** ${t.emoji} · ${t.author}${t.role === 'host' ? ' (хозяин)' : ''} · ${t.date}`,
    );
    L.push('');
    L.push(
      t.text
        .split('\n')
        .map((x) => `> ${x}`)
        .join('\n'),
    );
    L.push('');
  }

  L.push('## 10. Ссылки');
  L.push('');
  L.push('| Домен | Раз |');
  L.push('|---|---:|');
  for (const [d, n] of topN(stats.domains, 30)) L.push(`| ${d} | ${n} |`);
  L.push('');

  L.push('## 11. Хозяин отдельно');
  L.push('');
  const hostN = stats.byRole.get('host') ?? 0;
  const hostRx = [...stats.authorReactions.entries()]
    .filter(([a]) => (stats.byAuthor.get(a) ?? 0) && a)
    .reduce((s, [a, n]) => s + (stats.byAuthor.has(a) ? 0 : 0) + 0, 0);
  void hostRx;
  L.push(`Сообщений хозяина: ${hostN} (${pct(hostN, stats.total)} всего корпуса).`);
  if (stats.hostLen.length) {
    const sorted = [...stats.hostLen].sort((a, b) => a - b);
    const avg = sorted.reduce((s, x) => s + x, 0) / sorted.length;
    L.push(
      `Средняя длина сообщения хозяина: ${avg.toFixed(0)} символов, медиана: ${sorted[Math.floor(sorted.length / 2)]}.`,
    );
  }
  L.push('');
  L.push('Топ-60 слов хозяина:');
  L.push('');
  L.push('```');
  const hw = topN(stats.hostWords, 60);
  for (let i = 0; i < hw.length; i += 4) {
    L.push(
      hw
        .slice(i, i + 4)
        .map(([w, n]) => `${w} ${n}`.padEnd(26))
        .join(''),
    );
  }
  L.push('```');
  L.push('');

  await writeFile(join(corpusDir, 'report.md'), L.join('\n'), 'utf8');
  console.log(`report.md written: ${L.length} lines, ${stats.total} messages analysed`);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
