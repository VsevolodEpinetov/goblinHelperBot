import pinoLib, { type Logger } from 'pino';

import { getConfig } from './config';
import { capture } from './error-reporting';

const cfg = getConfig();

/** pino levels: 50 is `error`, 60 is `fatal`. Both go to the error tracker. */
const ERROR_LEVEL = 50;
const FATAL_LEVEL = 60;

/**
 * Mirror one error-level log into GlitchTip. Pino hands the hook its raw
 * arguments, so the shapes are `(mergeObject, message)` or `(message)` — and
 * `err` is still a live Error here, not yet serialised.
 */
function forwardToTracker(args: unknown[], level: number): void {
  const severity = level >= FATAL_LEVEL ? 'fatal' : 'error';
  const [first, second] = args;
  if (typeof first === 'object' && first !== null) {
    const { err, ...extra } = first as Record<string, unknown>;
    capture({
      err,
      message: typeof second === 'string' ? second : undefined,
      extra,
      level: severity,
    });
    return;
  }
  capture({ message: typeof first === 'string' ? first : undefined, level: severity });
}

export const logger: Logger = pinoLib({
  level: cfg.logLevel,
  hooks: {
    logMethod(args, method, level) {
      if (level >= ERROR_LEVEL) {
        try {
          forwardToTracker(args as unknown[], level);
        } catch {
          // A broken tracker must never take logging down with it.
        }
      }
      return method.apply(this, args);
    },
  },
  transport:
    cfg.nodeEnv === 'development'
      ? { target: 'pino-pretty', options: { colorize: true, translateTime: 'SYS:standard' } }
      : undefined,
});

interface MetricsRegistry {
  counters: Map<string, number>;
  samples: Map<string, number[]>;
}

const registry: MetricsRegistry = {
  counters: new Map(),
  samples: new Map(),
};

const MAX_SAMPLES = 1_000;

export const metrics = {
  incr(name: string, by = 1): void {
    registry.counters.set(name, (registry.counters.get(name) ?? 0) + by);
  },
  get(name: string): number {
    return registry.counters.get(name) ?? 0;
  },
  recordMs(name: string, ms: number): void {
    const arr = registry.samples.get(name) ?? [];
    arr.push(ms);
    if (arr.length > MAX_SAMPLES) arr.splice(0, arr.length - MAX_SAMPLES);
    registry.samples.set(name, arr);
  },
  getSamples(name: string): number[] {
    return [...(registry.samples.get(name) ?? [])];
  },
  snapshot(): { counters: Record<string, number>; samples: Record<string, number[]> } {
    return {
      counters: Object.fromEntries(registry.counters),
      samples: Object.fromEntries(registry.samples),
    };
  },
};

export function resetMetrics(): void {
  registry.counters.clear();
  registry.samples.clear();
}
