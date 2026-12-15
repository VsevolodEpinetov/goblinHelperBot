/**
 * Порядок месяцев в коллекции. Канал коллекции только дописывается, поэтому месяц можно
 * доложить, лишь когда все месяцы между последним лежащим и ним закрыты: либо уже лежат,
 * либо помечены «релиза не было». Те же правила держит агент в collections-fill.mjs.
 */

const nextPeriod = (period: string): string => {
  const year = Number(period.slice(0, 4));
  const month = Number(period.slice(5, 7));
  return month === 12 ? `${year + 1}_01` : `${year}_${String(month + 1).padStart(2, '0')}`;
};

/** Все календарные месяцы от `from` до `to` включительно. */
export function periodRange(input: { from: string; to: string }): string[] {
  const range: string[] = [];
  for (let period = input.from; period <= input.to; period = nextPeriod(period)) {
    range.push(period);
  }
  return range;
}

export interface OrderInput {
  /** Месяцы, которые уже лежат в коллекции. */
  held: ReadonlySet<string>;
  /** Месяцы с пометкой «релиза не было». */
  skipped: ReadonlySet<string>;
  /** Самый ранний месяц студии в логове: с него начинается пустая коллекция. */
  firstLair: string | null;
}

export interface OrderVerdict {
  /** Раньше последнего лежащего месяца: в конец канала его уже не поставить по порядку. */
  late: boolean;
  /** Месяцы, которые надо закрыть раньше этого. */
  waitsFor: string[];
}

export function orderOf(input: OrderInput & { period: string }): OrderVerdict {
  const tail = [...input.held].sort().at(-1) ?? null;
  if (tail !== null && input.period < tail) return { late: true, waitsFor: [] };
  const from = tail !== null ? nextPeriod(tail) : (input.firstLair ?? input.period);
  const waitsFor = periodRange({ from, to: input.period }).filter(
    (period) => period !== input.period && !input.held.has(period) && !input.skipped.has(period),
  );
  return { late: false, waitsFor };
}
