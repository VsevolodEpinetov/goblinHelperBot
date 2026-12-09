import { randomUUID } from 'node:crypto';
import { request } from 'node:https';
import { hostname } from 'node:os';

import { getConfig } from './config';

/**
 * Error reporting to GlitchTip (Sentry-compatible), spoken straight to the
 * `/api/<project>/store/` endpoint over `node:https`.
 *
 * No SDK: `@sentry/node` v8+ drags in the whole OpenTelemetry stack and
 * monkey-patches `require`, which is a lot of machinery for a bot that already
 * funnels every failure through one pino logger. The wire format below is the
 * documented Sentry event payload — what the SDK would have sent anyway.
 *
 * Wired in `observability.ts`: every `logger.error` / `logger.fatal` is
 * forwarded here, so call sites need no changes. Reporting is fire-and-forget
 * and never throws — a broken error tracker must not break the bot.
 *
 * Off by default: without `SENTRY_DSN` in the environment this module is inert.
 */

interface Dsn {
  host: string;
  projectId: string;
  publicKey: string;
}

export function parseDsn(dsn: string): Dsn | null {
  try {
    const url = new URL(dsn);
    const projectId = url.pathname.replace(/^\/+/, '');
    if (!url.username || !projectId) return null;
    return { host: url.host, projectId, publicKey: url.username };
  } catch {
    return null;
  }
}

export interface StackFrame {
  filename: string;
  function: string;
  lineno?: number;
  colno?: number;
  in_app: boolean;
}

/**
 * V8 stack text → Sentry frames. Sentry renders frames oldest-first with the
 * throwing frame LAST, which is the reverse of how V8 prints them.
 */
export function parseStack(stack: string): StackFrame[] {
  const frames: StackFrame[] = [];
  for (const line of stack.split('\n')) {
    const m =
      /^\s*at (?:(.+?) \()?(.+?):(\d+):(\d+)\)?$/.exec(line) ??
      /^\s*at (?:(.+?) \()?(.+?)\)?$/.exec(line);
    if (!m) continue;
    const filename = m[2] ?? '<unknown>';
    frames.push({
      filename,
      function: m[1] ?? '<anonymous>',
      lineno: m[3] ? Number(m[3]) : undefined,
      colno: m[4] ? Number(m[4]) : undefined,
      // Our own code, as opposed to node internals and dependencies — this is
      // what GlitchTip highlights and groups on.
      in_app: !filename.includes('node_modules') && !filename.startsWith('node:'),
    });
  }
  return frames.reverse();
}

/**
 * The frame GlitchTip should name in the issue list — the deepest frame that is
 * still our code. Without it the list shows a title and nothing about where it
 * happened.
 */
function culpritOf(frames: StackFrame[]): string | undefined {
  const own = [...frames].reverse().find((f) => f.in_app);
  if (!own) return undefined;
  const file = own.filename.split(/[\\/]/).slice(-2).join('/');
  return own.function === '<anonymous>' ? file : `${own.function} (${file})`;
}

/** Anything with a message and (usually) a stack — `Error`, or a pg/telegraf error object. */
interface ErrorLike {
  name?: string;
  message?: string;
  stack?: string;
}

function isErrorLike(value: unknown): value is ErrorLike {
  if (value instanceof Error) return true;
  if (typeof value !== 'object' || value === null) return false;
  const v = value as ErrorLike;
  return typeof v.message === 'string' || typeof v.stack === 'string';
}

export interface CaptureInput {
  err?: unknown;
  /** The pino log message, used as the event title when there is no error. */
  message?: string;
  /** Everything else that was logged alongside — ids, payloads, charge ids. */
  extra?: Record<string, unknown>;
  level?: 'error' | 'fatal' | 'warning';
}

/** Build the Sentry event payload. Exported for tests; `capture` does the sending. */
export function buildEvent(input: CaptureInput): Record<string, unknown> {
  const cfg = getConfig();
  const event: Record<string, unknown> = {
    event_id: randomUUID().replace(/-/g, ''),
    timestamp: new Date().toISOString(),
    platform: 'node',
    level: input.level ?? 'error',
    environment: cfg.nodeEnv,
    server_name: hostname(),
    logger: 'bot',
  };
  if (input.message) event.message = input.message;
  if (input.extra && Object.keys(input.extra).length > 0) event.extra = input.extra;

  if (isErrorLike(input.err)) {
    const err = input.err;
    const frames = err.stack ? parseStack(err.stack) : [];
    event.exception = {
      values: [
        {
          type: err.name ?? 'Error',
          // The pino message gives the event its context ("payment FAILED"),
          // the error message says what actually broke. Both matter, and
          // GlitchTip groups on type + value, so keep the error's own text
          // first and unmodified.
          value: err.message ?? String(input.err),
          stacktrace: frames.length > 0 ? { frames } : undefined,
        },
      ],
    };
    // A driver error (pg, telegraf) carries only dependency frames, so there is
    // no frame of ours to point at — the log message is then the best "where".
    const culprit = culpritOf(frames) ?? input.message;
    if (culprit) {
      event.culprit = culprit;
      event.transaction = culprit;
    }
  }
  return event;
}

// A crash loop must not turn into an outbound flood: cap the events sent per
// window and count what was dropped (the next event carries the tally).
const MAX_EVENTS_PER_WINDOW = 30;
const WINDOW_MS = 60_000;
let windowStart = 0;
let sentInWindow = 0;
let droppedInWindow = 0;
let transportFailures = 0;

function throttled(): boolean {
  const now = Date.now();
  if (now - windowStart > WINDOW_MS) {
    windowStart = now;
    sentInWindow = 0;
    droppedInWindow = 0;
  }
  if (sentInWindow >= MAX_EVENTS_PER_WINDOW) {
    droppedInWindow++;
    return true;
  }
  sentInWindow++;
  return false;
}

/**
 * Send one event. Fire-and-forget: returns immediately, never throws, and
 * stays silent when no DSN is configured.
 */
export function capture(input: CaptureInput): void {
  const dsnRaw = getConfig().sentryDsn;
  if (!dsnRaw) return;
  const dsn = parseDsn(dsnRaw);
  if (!dsn) return;
  if (throttled()) return;

  let body: string;
  try {
    const event = buildEvent(input);
    if (droppedInWindow > 0) {
      event.tags = { dropped_this_minute: String(droppedInWindow) };
    }
    body = JSON.stringify(event);
  } catch {
    // Unserialisable payload (circular `extra`) — nothing worth crashing over.
    return;
  }

  try {
    const req = request(
      {
        method: 'POST',
        host: dsn.host,
        path: `/api/${dsn.projectId}/store/`,
        timeout: 5_000,
        headers: {
          'Content-Type': 'application/json',
          'Content-Length': Buffer.byteLength(body),
          'X-Sentry-Auth': `Sentry sentry_version=7, sentry_key=${dsn.publicKey}, sentry_client=goblin-bot/1.0`,
        },
      },
      (res) => {
        res.resume(); // drain, we don't care about the body
      },
    );
    req.on('error', noteTransportFailure);
    req.on('timeout', () => req.destroy());
    req.end(body);
  } catch (err) {
    noteTransportFailure(err);
  }
}

/**
 * Never route this through the logger — the logger is what calls us, and a
 * failing tracker would loop. First failure goes to stderr, then it stays
 * quiet and just counts.
 */
function noteTransportFailure(err: unknown): void {
  transportFailures++;
  if (transportFailures === 1) {
    process.stderr.write(`error-reporting: delivery to GlitchTip failed (${String(err)})\n`);
  }
}

/** Number of failed deliveries so far. Exposed for the health/metrics surface. */
export function reportingFailures(): number {
  return transportFailures;
}
