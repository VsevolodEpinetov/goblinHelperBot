import { describe, expect, it, vi } from 'vitest';

vi.mock('../core/bot', () => ({ bot: { telegram: {} } }));
vi.mock('../db/client', () => ({ db: {} }));
vi.mock('../features/audit', () => ({ recordAudit: vi.fn() }));

import { proposeWinners, tallyPolls, winnersFor } from './voting';

describe('число победителей', () => {
  it('половина участников, но не меньше пятидесяти', () => {
    expect(winnersFor(60)).toBe(50);
    expect(winnersFor(100)).toBe(50);
    expect(winnersFor(131)).toBe(65);
  });
});

describe('предложенные победители', () => {
  const tally = [
    { studio: 'A', votes: 9 },
    { studio: 'B', votes: 7 },
    { studio: 'C', votes: 7 },
    { studio: 'D', votes: 3 },
    { studio: 'E', votes: 0 },
  ];

  it('первые N по голосам', () => {
    expect([...proposeWinners({ tally, count: 1 })]).toEqual(['A']);
  });

  it('ничья на границе пропускает всех равных', () => {
    expect([...proposeWinners({ tally, count: 2 })].sort()).toEqual(['A', 'B', 'C']);
  });

  it('студия без голосов не проходит, даже если мест хватает', () => {
    expect([...proposeWinners({ tally, count: 50 })].sort()).toEqual(['A', 'B', 'C', 'D']);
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
