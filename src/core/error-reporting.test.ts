import { describe, expect, it } from 'vitest';

import { buildEvent, parseDsn, parseStack } from './error-reporting';

describe('parseDsn', () => {
  it('splits a GlitchTip DSN into host, project and key', () => {
    const dsn = parseDsn('https://abc123@glitchtip.epinetov.com/1');
    expect(dsn).toEqual({
      host: 'glitchtip.epinetov.com',
      projectId: '1',
      publicKey: 'abc123',
    });
  });

  it('rejects a DSN without a key or a project', () => {
    expect(parseDsn('https://glitchtip.epinetov.com/1')).toBeNull();
    expect(parseDsn('https://abc123@glitchtip.epinetov.com/')).toBeNull();
    expect(parseDsn('not a url')).toBeNull();
  });
});

describe('parseStack', () => {
  const stack = [
    'Error: null value in column "period"',
    '    at Parser.parseErrorMessage (/opt/app/node_modules/pg-protocol/dist/parser.js:283:98)',
    '    at processKickstarterPayment (/opt/app/dist/features/payments/service.js:310:5)',
    '    at /opt/app/dist/index.js:12:3',
    '    at TCP.onStreamRead (node:internal/stream_base_commons:190:23)',
  ].join('\n');

  it('reverses V8 order so the throwing frame comes last', () => {
    const frames = parseStack(stack);
    expect(frames).toHaveLength(4);
    expect(frames.at(-1)!.function).toBe('Parser.parseErrorMessage');
    expect(frames.at(-1)!.lineno).toBe(283);
    expect(frames.at(-1)!.colno).toBe(98);
  });

  it('marks our own code in_app and dependencies/internals not', () => {
    const byFile = Object.fromEntries(parseStack(stack).map((f) => [f.filename, f.in_app]));
    expect(byFile['/opt/app/dist/features/payments/service.js']).toBe(true);
    expect(byFile['/opt/app/node_modules/pg-protocol/dist/parser.js']).toBe(false);
    expect(byFile['node:internal/stream_base_commons']).toBe(false);
  });

  it('handles an anonymous frame', () => {
    const anon = parseStack(stack).find((f) => f.filename === '/opt/app/dist/index.js');
    expect(anon?.function).toBe('<anonymous>');
  });
});

describe('buildEvent', () => {
  it('carries the error as an exception and the log message as the title', () => {
    const err = new TypeError('boom');
    const event = buildEvent({ err, message: 'payment FAILED', extra: { chargeId: 'stx1' } });
    const values = (event.exception as { values: Array<Record<string, unknown>> }).values;
    expect(values[0]!.type).toBe('TypeError');
    expect(values[0]!.value).toBe('boom');
    expect(event.message).toBe('payment FAILED');
    expect(event.extra).toEqual({ chargeId: 'stx1' });
    expect(event.level).toBe('error');
  });

  it('accepts an error-like object that is not an Error (pg, telegraf)', () => {
    const event = buildEvent({ err: { name: 'DatabaseError', message: 'not-null violation' } });
    const values = (event.exception as { values: Array<Record<string, unknown>> }).values;
    expect(values[0]!.type).toBe('DatabaseError');
    expect(values[0]!.value).toBe('not-null violation');
  });

  it('builds a message-only event when there is no error', () => {
    const event = buildEvent({ message: 'something odd', level: 'fatal' });
    expect(event.exception).toBeUndefined();
    expect(event.message).toBe('something odd');
    expect(event.level).toBe('fatal');
    expect(event.event_id).toMatch(/^[0-9a-f]{32}$/);
  });

  it('names the deepest frame of our own code as the culprit', () => {
    const err = new Error('boom');
    err.stack = [
      'Error: boom',
      '    at Parser.parseErrorMessage (/opt/app/node_modules/pg-protocol/dist/parser.js:283:98)',
      '    at processKickstarterPayment (/opt/app/dist/features/payments/service.js:310:5)',
    ].join('\n');
    const event = buildEvent({ err });
    expect(event.culprit).toBe('processKickstarterPayment (payments/service.js)');
    expect(event.transaction).toBe(event.culprit);
  });

  it('falls back to the log message when the stack is all dependency frames', () => {
    const err = {
      name: 'DatabaseError',
      message: 'not-null violation',
      stack: [
        'error: not-null violation',
        '    at Parser.parseErrorMessage (/opt/app/node_modules/pg-protocol/dist/parser.js:283:98)',
      ].join('\n'),
    };
    const event = buildEvent({ err, message: 'successful_payment processing FAILED' });
    expect(event.culprit).toBe('successful_payment processing FAILED');
  });
});
