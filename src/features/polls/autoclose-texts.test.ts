import { describe, expect, it, vi } from 'vitest';

vi.mock('../../core/bot', () => ({ bot: { telegram: {} } }));
vi.mock('../../db/client', () => ({ db: {} }));

import { closedNoticeText, openNoticeText, resultsText } from './autoclose-texts';

it('объявление в закрытой теме переходит через год', () => {
  expect(closedNoticeText('2026_12')).toBe(
    '🌑 Голосование за декабрь закрыто. Тема откроется 1 января, тогда можно будет предлагать студии на январь.',
  );
  expect(openNoticeText('2026_12')).toContain('студии на январь');
});

describe('пост с итогами голосования', () => {
  it('итоги: прошедшие со звездой, остальные отдельно, имена экранированы', () => {
    const text = resultsText({
      period: '2026_12',
      voters: 13,
      members: 79,
      tally: [
        { studio: 'A & B', votes: 7 },
        { studio: 'C', votes: 5 },
      ],
      passed: new Set(['A & B']),
    });
    expect(text).toBe(
      '|— Результаты декабря 2026 —|\n\n<i>Проголосовали: 13 из 79</i>\n\n🌟A &amp; B - 9%\n\nОстальные студии:\nC - 7%',
    );
  });
});
