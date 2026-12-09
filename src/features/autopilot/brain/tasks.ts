import { z } from 'zod/v4';

import { db } from '../../../db/client';
import type { Surface } from '../config';
import { personaFacts, recentOutcomes, recentOwnerFeedback } from '../repo';

import { askStructured, type StructuredResult } from './client';
import { hostExamples, threadExamples } from './examples';
import { buildSystem } from './prompt';

// ---------------- схемы ----------------

const DraftPostSchema = z.object({
  body: z.string().describe('Готовый текст поста. Без markdown-заголовков, как пишут в Telegram.'),
  kind: z.enum(['catch', 'guide', 'lore', 'poll', 'digest', 'announcement', 'question']),
  rationale: z.string().describe('Одна фраза: почему этот пост сейчас уместен.'),
  imageIdea: z
    .string()
    .nullable()
    .describe('Что показать картинкой, или null если картинка не нужна.'),
});

const JudgeFindSchema = z.object({
  relevant: z.boolean(),
  score: z.number().min(0).max(100),
  angle: z.string().nullable().describe('Под каким углом подать это логову, или null.'),
});

const RecheckSchema = z.object({
  verdict: z.enum(['publish', 'rewrite', 'postpone', 'drop']),
  reason: z.string().describe('Одна фраза для владельца: почему такой вердикт.'),
  body: z.string().nullable().describe('Новый текст, если verdict = rewrite. Иначе null.'),
});

const ReplySchema = z.object({
  shouldReply: z.boolean().describe('Молчание — нормальный и частый ответ.'),
  lines: z
    .array(z.string())
    .describe('Очередь коротких реплик, 1-6 штук. НЕ один абзац. Пусто, если shouldReply=false.'),
  why: z.string().describe('Коротко: почему отвечаешь или почему молчишь.'),
});

const BusinessSchema = z.object({
  situation: z.string().describe('Где логово сейчас, по цифрам.'),
  blockers: z.array(z.string()).describe('Что мешает, по убыванию важности.'),
  actions: z.array(
    z.object({
      title: z.string(),
      why: z.string(),
      owner: z.enum(['system', 'human']).describe('Кто исполняет: автопилот или владелец.'),
      metric: z.string().describe('Проверяемый критерий: как поймём, что сработало.'),
    }),
  ),
  planMarkdown: z.string().describe('Готовый текст docs/business-plan.md целиком.'),
});

export type DraftedPost = z.infer<typeof DraftPostSchema>;
export type FindVerdict = z.infer<typeof JudgeFindSchema>;
export type RecheckResult = z.infer<typeof RecheckSchema>;
export type ReplyResult = z.infer<typeof ReplySchema>;
export type BusinessReview = z.infer<typeof BusinessSchema>;

// ---------------- общий контекст ----------------

async function commonContext(): Promise<{ feedback: string[]; facts: string[] }> {
  const [feedback, facts] = await Promise.all([recentOwnerFeedback(db), personaFacts(db)]);
  return { feedback, facts };
}

/** Что зашло за последнее время — сигнал модели, а не украшение. */
async function outcomeHints(): Promise<string> {
  const rows = await recentOutcomes(db, 8);
  if (!rows.length) return '';
  return rows
    .map(
      (r) => `- [${r.kind}] реакций ${r.reactions}, ответов ${r.replies}: ${r.body.slice(0, 160)}`,
    )
    .join('\n');
}

// ---------------- задачи ----------------

export async function draftPost(input: {
  surface: Surface;
  slot: string;
  brief: string;
  now: Date;
}): Promise<StructuredResult<DraftedPost>> {
  const { feedback, facts } = await commonContext();
  const hints = await outcomeHints();
  const surfaceRule =
    input.surface === 'channel'
      ? `Это пост в ПУБЛИЧНЫЙ КАНАЛ. Читают посторонние, многие не в логове.
Задача канала — приводить людей: пост должен быть полезен или пересылаем сам по себе.
Здесь уместен более собранный текст, чем в чате, но по-прежнему живой, без рекламного тона.`
      : `Это сообщение в ЗАКРЫТУЮ ГРУППУ логова. Читают свои, они платят и знают тебя.
Задача группы — дать повод для разговора. Пост, на который нечего ответить, бесполезен.
Пиши коротко и заканчивай так, чтобы хотелось ответить: вопрос, спорное мнение, просьба показать.`;

  const system = buildSystem({
    task: `Напиши один пост.

${surfaceRule}

Формат ответа — JSON по схеме. В поле body — готовый текст, который уйдёт как есть.
Не используй markdown-заголовки (#) — Telegram их не рендерит.

Помни главное из карты голоса: в чате Шеф пишет коротко и без финальных точек.
Длинный структурированный текст с эмодзи-заголовками уместен ТОЛЬКО для регистра
объявления — правила, цены, запуск механик. Для всего остального это провал.`,
    fewShot: hostExamples(),
    feedback,
    personaFacts: facts,
  });

  const user = `Сейчас: ${input.now.toISOString()}
Поверхность: ${input.surface}
Слот: ${input.slot}

Повод:
${input.brief}
${hints ? `\nЧто заходило в последнее время:\n${hints}` : ''}`;

  return askStructured({ system, user, schema: DraftPostSchema, effort: 'high' });
}

export async function judgeFind(input: {
  sourceTitle: string;
  text: string;
}): Promise<StructuredResult<FindVerdict>> {
  const system = buildSystem({
    task: `Оцени, стоит ли эта находка из внешнего источника того, чтобы рассказать о ней логову.

Логово — про 3D-печать миниатюр, STL, студии, кикстартеры, принтеры, покрас.
Релевантно: новые релизы студий, интересные кикстартеры, анонсы принтеров и смол,
полезные приёмы печати и покраса.
Нерелевантно: реклама, инфоповоды не по теме, повторы того, что уже все видели,
новости общего 3D-принтинга без связи с миниатюрами.

score — 0..100. Ниже 60 ставь relevant=false: лучше промолчать, чем притащить проходняк.`,
  });
  const user = `Источник: ${input.sourceTitle}\n\nТекст:\n${input.text.slice(0, 4000)}`;
  return askStructured({ system, user, schema: JudgeFindSchema, effort: 'low', maxTokens: 2000 });
}

export async function recheckPost(input: {
  body: string;
  surface: Surface;
  scheduledFor: Date;
  recentChat: string;
  now: Date;
}): Promise<StructuredResult<RecheckResult>> {
  const system = buildSystem({
    task: `Пост вот-вот выйдет. Посмотри на него свежим глазом с учётом того, что
происходило в чате за последние часы, и реши, публиковать ли.

Вердикты:
- publish   — всё в порядке, выпускаем как есть. Это ответ по умолчанию.
- rewrite   — текст в целом уместен, но его надо поправить под свежий контекст. Верни новый body.
- postpone  — момент неудачный (в чате конфликт, плохая новость, идёт активное обсуждение
              другого). Сдвинем.
- drop      — повод протух: об этом уже написали, новость устарела, событие отменилось.

Не придирайся. Менять вердикт с publish стоит только при реальной причине.`,
    fewShot: hostExamples(),
  });
  const user = `Сейчас: ${input.now.toISOString()}
Слот: ${input.scheduledFor.toISOString()}
Поверхность: ${input.surface}

Текст поста:
${input.body}

Что было в чате за последние часы:
${input.recentChat || '(тихо, новых сообщений нет)'}`;
  return askStructured({ system, user, schema: RecheckSchema, effort: 'medium', maxTokens: 4000 });
}

export async function draftReply(input: {
  thread: string;
  trigger: 'mention' | 'unanswered' | 'revive';
  now: Date;
}): Promise<StructuredResult<ReplyResult>> {
  const { feedback, facts } = await commonContext();
  const system = buildSystem({
    task: `Ты в чате логова. Реши, отвечать ли, и если да — что написать.

МОЛЧАНИЕ — НОРМАЛЬНЫЙ И ЧАСТЫЙ ОТВЕТ. В правилах логова прямо написано:
«99%, что тебе ответят другие гоблины». Шеф — занятой человек, он не отвечает на всё.
Ставь shouldReply=false, если: на вопрос уже ответили, двое разговаривают между собой,
тебе нечего добавить по существу, или тема не твоя.

Если отвечаешь — верни ОЧЕРЕДЬ КОРОТКИХ РЕПЛИК, а не абзац. Так пишет Шеф:
["так", "полбеды", "попробуй оплатить что ли", "и я пойду спать"]
Одна реплика — тоже нормально. Больше шести — почти никогда.

Каждая реплика: 15-60 символов обычно, со строчной буквы часто, без финальной точки,
с фирменной одиночной «)» там, где смягчаешь. Эмодзи почти не используй.

Деньги, доступы, баны, обещания сроков — НЕ твоя тема в чате. На такое отвечай
коротко в духе «Записал, запомнил» или «Soon (tm)», не выдумывая деталей.

Триггер «${input.trigger}»: mention — к тебе обратились напрямую, отвечать почти всегда;
unanswered — вопрос повис, можно помочь; revive — в топике тихо, можно оживить.`,
    fewShot: threadExamples(),
    feedback,
    personaFacts: facts,
  });
  const user = `Сейчас: ${input.now.toISOString()}\n\nПоследние сообщения треда:\n${input.thread}`;
  return askStructured({ system, user, schema: ReplySchema, effort: 'medium', maxTokens: 4000 });
}

export async function businessReview(input: {
  metrics: string;
  previousPlan: string | null;
  now: Date;
}): Promise<StructuredResult<BusinessReview>> {
  const system = buildSystem({
    task: `Ты разбираешь бизнес логова как владелец, а не как консультант.

Логово — платное закрытое сообщество по STL для миниатюр. Оплата только двумя
способами, других нет и не будет: Telegram Stars и перевод по СБП для тех, у кого
есть российские карты. Не предлагай Boosty, Patreon, криптовалюту, карты других
стран — владелец это уже отверг: через них его легко обмануть чарджбеком.

Опирайся ТОЛЬКО на цифры из входных данных. Ни одной оценки на глаз.
Если данных для вывода не хватает — так и напиши, вместо того чтобы выдумывать.

Действий давай три-четыре, не больше. Каждое — с проверяемым критерием.
Честно помечай, что может сделать система сама (owner=system), а что требует
владельца (owner=human): у него мало времени, и список ручных дел должен быть коротким.

В planMarkdown верни целиком готовый файл docs/business-plan.md.`,
  });
  const user = `Сейчас: ${input.now.toISOString()}

Метрики логова:
${input.metrics}

${input.previousPlan ? `Прошлый план (сверь, что из него сделано):\n${input.previousPlan}` : 'Прошлого плана нет — это первый разбор.'}`;
  return askStructured({
    system,
    user,
    schema: BusinessSchema,
    effort: 'max',
    maxTokens: 16000,
  });
}
