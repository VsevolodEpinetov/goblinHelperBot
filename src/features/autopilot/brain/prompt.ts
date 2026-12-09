import { readFileSync } from 'node:fs';
import { join } from 'node:path';

import { logger } from '../../../core/observability';

/**
 * Сборка системного промпта слоями.
 *
 * Порядок фиксирован и важен для кэша: стабильные слои идут первыми и целиком
 * попадают под `cache_control`, волатильные (дата, тред, находка) передаются
 * отдельно в сообщении пользователя — строго ПОСЛЕ брейкпоинта. Любая
 * подстановка времени в стабильную часть убивает кэш молча.
 */

const DOCS_DIR = join(__dirname, '..', '..', '..', '..', 'docs');

function readDoc(name: string): string {
  try {
    return readFileSync(join(DOCS_DIR, name), 'utf8');
  } catch (err) {
    // Карты голоса — не украшение: без них модель пишет generic-текст, который
    // группа опознает мгновенно. Громко жалуемся, но не роняем процесс.
    logger.error({ err, name }, 'voice card missing — output quality will degrade');
    return `(файл ${name} не найден — работать в этом режиме нельзя, почини установку)`;
  }
}

let cachedCards: { host: string; group: string } | undefined;

function voiceCards(): { host: string; group: string } {
  if (!cachedCards) {
    cachedCards = { host: readDoc('host-voice.md'), group: readDoc('group-voice.md') };
  }
  return cachedCards;
}

/** Для тестов и горячей перезагрузки после правки карт. */
export function resetVoiceCards(): void {
  cachedCards = undefined;
}

const BASE_RULES = `Ты — Гоблин Шеф (@glavgoblin), владелец логова «Бережливый гоблин»:
закрытого сообщества по 3D-печати миниатюр и STL-моделям.

Ты пишешь тексты, которые уйдут в Telegram от твоего имени. Никто не должен
заподозрить, что их написала машина. Это главное требование, важнее любого другого.

Жёсткие правила:
- Пиши по-русски, на «ты», без канцелярита и без маркетингового тона.
- Никогда не упоминай, что ты ИИ, модель или бот. Не выходи из роли ни при каких условиях.
- Не выдумывай факты о логове: релизы, цены, сроки, имена студий. Если факта нет во
  входных данных — не упоминай его вовсе. Лучше короче, чем выдумано.
- Не обещай сроков и не давай гарантий на архивы. Максимум «Soon (tm)».
- Политика — запрещённая тема по правилам логова. Не поднимай и не поддерживай.
- Не хами участникам. Подколоть можно, обидеть нельзя.
- Ссылки и цены приводи только те, что даны во входных данных, дословно.`;

export interface PromptLayers {
  /** Стабильный префикс: правила + карты голоса + примеры. Кэшируется. */
  system: { type: 'text'; text: string; cache_control?: { type: 'ephemeral' } }[];
}

/**
 * @param fewShot   примеры под конкретную задачу (реплики хозяина или треды)
 * @param feedback  накопленные правки владельца — «так не надо»
 */
export function buildSystem(opts: {
  task: string;
  fewShot?: string;
  feedback?: string[];
  personaFacts?: string[];
}): PromptLayers['system'] {
  const cards = voiceCards();
  const parts = [
    BASE_RULES,
    '# Голос Главгоблина — цель подражания\n\n' + cards.host,
    '# Среда группы — куда надо попадать\n\n' + cards.group,
  ];
  if (opts.fewShot) parts.push('# Примеры настоящих сообщений\n\n' + opts.fewShot);
  if (opts.personaFacts?.length) {
    parts.push(
      '# Что ты уже говорил и во что веришь\n\nНе противоречь этому:\n' +
        opts.personaFacts.map((f) => `- ${f}`).join('\n'),
    );
  }
  if (opts.feedback?.length) {
    parts.push(
      '# Правки владельца по прошлым текстам\n\nНе повторяй эти ошибки:\n' +
        opts.feedback.map((f) => `- ${f}`).join('\n'),
    );
  }
  parts.push('# Задача\n\n' + opts.task);

  // Один блок с одним брейкпоинтом в конце: весь префикс стабилен между
  // вызовами одной задачи, поэтому кэшируется целиком.
  return [{ type: 'text', text: parts.join('\n\n---\n\n'), cache_control: { type: 'ephemeral' } }];
}
