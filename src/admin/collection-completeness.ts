/**
 * Полнота коллекции: лежит ли в канале всё, что студия выпустила.
 *
 * Что студия выпустила, видно по источникам и по логову. Месяц, которого нет ни там, ни там,
 * не считается пропуском: студия могла ничего не выпустить, а мы этого не знаем. Пометка
 * «релиза не было» снимает месяц из ожидаемых. Неполный месяц (лежит Fantasy, нет Sci-Fi)
 * отсюда не видно: считаем по месяцам, а не по наборам.
 */

export type CompletenessState = 'full' | 'behind' | 'gaps' | 'unknown' | 'none';

export interface Completeness {
  state: CompletenessState;
  /** Последний месяц, который лежит в коллекции. */
  lastHeld: string | null;
  /** Месяцы после последнего лежащего, которые студия выпустила. */
  behind: string[];
  /** Пропуски раньше последнего лежащего месяца. */
  holes: string[];
}

export function completenessOf(input: {
  hasChannel: boolean;
  held: ReadonlySet<string>;
  skipped: ReadonlySet<string>;
  sources: readonly string[];
  lair: readonly string[];
}): Completeness {
  const lastHeld = [...input.held].sort().at(-1) ?? null;
  if (!input.hasChannel) return { state: 'none', lastHeld, behind: [], holes: [] };
  const released = [...new Set([...input.sources, ...input.lair])]
    .filter((period) => !input.skipped.has(period))
    .sort();
  if (released.length === 0) return { state: 'unknown', lastHeld, behind: [], holes: [] };
  const missing = released.filter((period) => !input.held.has(period));
  const behind = missing.filter((period) => lastHeld === null || period > lastHeld);
  const holes = missing.filter((period) => lastHeld !== null && period < lastHeld);
  const state = behind.length ? 'behind' : holes.length ? 'gaps' : 'full';
  return { state, lastHeld, behind, holes };
}
