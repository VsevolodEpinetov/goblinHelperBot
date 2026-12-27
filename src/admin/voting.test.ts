import { describe, expect, it, vi } from 'vitest';

vi.mock('../core/bot', () => ({ bot: { telegram: {} } }));
vi.mock('../db/client', () => ({ db: {} }));
vi.mock('../features/audit', () => ({ recordAudit: vi.fn() }));

import { proposeWinners, summarizeHistory, tallyPolls } from './voting';

describe('кто проходит', () => {
  const tally = [
    { studio: 'A', votes: 7 },
    { studio: 'B', votes: 6 },
    { studio: 'C', votes: 5 },
    { studio: 'D', votes: 0 },
  ];

  it('порог 8% от участников чата, процент округляется вверх, как в итогах', () => {
    // 6 из 79 — 7,6%, в итогах это 8%; 5 из 79 — 7%.
    expect([...proposeWinners({ tally, members: 79 })]).toEqual(['A', 'B']);
  });

  it('студия без голосов не проходит ни при каком числе участников', () => {
    expect([...proposeWinners({ tally, members: 1 })]).toEqual(['A', 'B', 'C']);
  });
});

describe('подсчёт', () => {
  const poll = (
    pollId: string,
    texts: string[],
    votes: (number | null)[] = texts.map(() => null),
  ) => ({
    id: 1,
    round_id: 1,
    part: 1,
    chat_id: '-100',
    message_id: 1,
    poll_id: pollId,
    options: texts.map((text, index) => ({ text, votes: votes[index] ?? null })),
  });

  it('до закрытия считает по голосам, пустой вариант не считает, отозванный голос — не голос', () => {
    const result = tallyPolls({
      polls: [poll('p1', ['A', 'B', 'Пустой вариант']), poll('p2', ['C', 'Пустой вариант'])],
      answers: [
        { poll_id: 'p1', user_id: '1', option_ids: [0, 1] },
        { poll_id: 'p1', user_id: '2', option_ids: [0, 2] },
        { poll_id: 'p2', user_id: '1', option_ids: [0] },
        { poll_id: 'p2', user_id: '3', option_ids: [] },
      ],
    });
    expect(result.tally).toEqual([
      { studio: 'A', votes: 2 },
      { studio: 'B', votes: 1 },
      { studio: 'C', votes: 1 },
    ]);
    expect(result.voters).toBe(2);
  });

  it('после закрытия берёт итог остановленного опроса', () => {
    const result = tallyPolls({
      polls: [poll('p1', ['A', 'Пустой вариант'], [12, 3])],
      answers: [{ poll_id: 'p1', user_id: '1', option_ids: [0] }],
    });
    expect(result.tally).toEqual([{ studio: 'A', votes: 12 }]);
  });
});

describe('история голосований', () => {
  const rows = [
    { period: '2026_11', studio: 'RN Estudio Tribes', won: true, percent: 9 },
    { period: '2026_10', studio: 'RNEStudio Tribes', won: true, percent: 13 },
    { period: '2026_09', studio: 'RNEStudio Tribes', won: false, percent: null },
    { period: '2026_11', studio: 'Comet Lord', won: false, percent: 5 },
  ];

  it('сводит написания одной студии и считает проходы', () => {
    const summary = summarizeHistory(rows);
    const tribes = summary.get('rnestudiotribes');
    expect(tribes).toMatchObject({ name: 'RN Estudio Tribes', ran: 3, won: 2, percent: 11 });
  });

  it('последний результат — самый свежий месяц', () => {
    const tribes = summarizeHistory(rows).get('rnestudiotribes');
    expect(tribes?.last).toEqual({ period: '2026_11', won: true, percent: 9 });
  });

  it('без процентов средний — null', () => {
    const summary = summarizeHistory([
      { period: '2026_01', studio: 'X', won: true, percent: null },
    ]);
    expect(summary.get('x')?.percent).toBeNull();
  });
});
