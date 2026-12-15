import { describe, expect, it } from 'vitest';

import { completenessOf } from './collection-completeness';

const base = {
  hasChannel: true,
  held: new Set(['2026_07', '2026_08', '2026_09']),
  skipped: new Set<string>(),
  sources: ['2026_07', '2026_08', '2026_09'],
  lair: [] as string[],
};

describe('полнота коллекции', () => {
  it('всё выпущенное лежит — полная', () => {
    expect(completenessOf(base).state).toBe('full');
  });

  it('студия выпустила месяцы после последнего лежащего — отстаёт', () => {
    const result = completenessOf({ ...base, sources: [...base.sources, '2026_10', '2026_11'] });
    expect(result).toMatchObject({
      state: 'behind',
      lastHeld: '2026_09',
      behind: ['2026_10', '2026_11'],
    });
  });

  it('релиз есть в логове, хотя в источниках его не нашли, — тоже ожидается', () => {
    expect(completenessOf({ ...base, lair: ['2026_10'] }).behind).toEqual(['2026_10']);
  });

  it('пропуск в середине — пробелы', () => {
    const result = completenessOf({ ...base, held: new Set(['2026_07', '2026_09']) });
    expect(result).toMatchObject({ state: 'gaps', holes: ['2026_08'] });
  });

  it('месяц, которого нет ни в источниках, ни в логове, пропуском не считается', () => {
    expect(
      completenessOf({
        ...base,
        held: new Set(['2026_06', '2026_09']),
        sources: ['2026_06', '2026_09'],
      }).state,
    ).toBe('full');
  });

  it('пометка «релиза не было» снимает месяц из ожидаемых', () => {
    const result = completenessOf({
      ...base,
      sources: [...base.sources, '2026_10'],
      skipped: new Set(['2026_10']),
    });
    expect(result.state).toBe('full');
  });

  it('о студии ничего не известно — не знаем, а не «полная»', () => {
    expect(completenessOf({ ...base, sources: [] }).state).toBe('unknown');
  });

  it('без канала полноты нет', () => {
    expect(completenessOf({ ...base, hasChannel: false }).state).toBe('none');
  });
});
