import { percentOf, type Tally } from '../../admin/voting';
import { escapeHtml } from '../../shared/format';

export interface Turnout {
  voters: number;
  members: number;
}

const MONTHS_GENITIVE = [
  'января',
  'февраля',
  'марта',
  'апреля',
  'мая',
  'июня',
  'июля',
  'августа',
  'сентября',
  'октября',
  'ноября',
  'декабря',
];

const MONTHS = [
  'январь',
  'февраль',
  'март',
  'апрель',
  'май',
  'июнь',
  'июль',
  'август',
  'сентябрь',
  'октябрь',
  'ноябрь',
  'декабрь',
];

/** Объявление в закрытой теме голосований. */
export function closedNoticeText(period: string): string {
  const month = Number(period.split('_')[1]);
  const next = month % 12;
  return `🌑 Голосование за ${MONTHS[month - 1]} закрыто. Тема откроется 1 ${MONTHS_GENITIVE[next]}, тогда можно будет предлагать студии на ${MONTHS[next]}.`;
}

/** То же объявление, когда тему открыли. */
export function openNoticeText(period: string): string {
  const next = Number(period.split('_')[1]) % 12;
  return `🕯 Тема открыта: можно предлагать студии на ${MONTHS[next]}. Шаблон в закрепе.`;
}

/** Итоги в том виде, в каком их с 2024 года выкладывали руками; процент стоит сразу в строке. */
export function resultsText(
  input: Turnout & { period: string; tally: readonly Tally[]; passed: ReadonlySet<string> },
): string {
  const [year, month] = input.period.split('_').map(Number) as [number, number];
  const line = (row: Tally): string =>
    `${escapeHtml(row.studio)} - ${percentOf(row.votes, input.members)}%`;
  const winners = input.tally.filter((row) => input.passed.has(row.studio));
  const others = input.tally.filter((row) => !input.passed.has(row.studio));
  const blocks = [
    `|— Результаты ${MONTHS_GENITIVE[month - 1]} ${year} —|`,
    `<i>Проголосовали: ${input.voters} из ${input.members}</i>`,
  ];
  if (winners.length) blocks.push(winners.map((row) => `🌟${line(row)}`).join('\n'));
  if (others.length) blocks.push(`Остальные студии:\n${others.map(line).join('\n')}`);
  return blocks.join('\n\n');
}
