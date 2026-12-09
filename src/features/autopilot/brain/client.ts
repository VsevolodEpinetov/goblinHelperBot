import Anthropic from '@anthropic-ai/sdk';
import { zodOutputFormat } from '@anthropic-ai/sdk/helpers/zod';
import type { z } from 'zod/v4';

import { logger } from '../../../core/observability';
import { autopilotConfig } from '../config';

let client: Anthropic | undefined;

export function anthropic(): Anthropic {
  if (!client) {
    const cfg = autopilotConfig();
    if (!cfg.anthropicApiKey) {
      throw new Error('ANTHROPIC_API_KEY is not set — autopilot brain cannot run');
    }
    client = new Anthropic({ apiKey: cfg.anthropicApiKey });
  }
  return client;
}

/** Для тестов. */
export function setAnthropicClient(c: Anthropic | undefined): void {
  client = c;
}

export type Effort = 'low' | 'medium' | 'high' | 'xhigh' | 'max';

/**
 * Прайс claude-opus-5, $ за миллион токенов. Кэш-чтение и кэш-запись —
 * стандартные множители 0.1× и 1.25× к входу. Нужен только для учёта расхода
 * в `autopilot_events`, не для биллинга, поэтому округления допустимы.
 */
const PRICE = { input: 5, output: 25, cacheRead: 0.5, cacheWrite: 6.25 } as const;

export interface Usage {
  inputTokens: number;
  outputTokens: number;
  cacheReadTokens: number;
  cacheWriteTokens: number;
  costUsd: number;
}

function accountUsage(usage: Anthropic.Usage | undefined): Usage {
  const input = usage?.input_tokens ?? 0;
  const output = usage?.output_tokens ?? 0;
  const cacheRead = usage?.cache_read_input_tokens ?? 0;
  const cacheWrite = usage?.cache_creation_input_tokens ?? 0;
  const costUsd =
    (input * PRICE.input +
      output * PRICE.output +
      cacheRead * PRICE.cacheRead +
      cacheWrite * PRICE.cacheWrite) /
    1_000_000;
  return {
    inputTokens: input,
    outputTokens: output,
    cacheReadTokens: cacheRead,
    cacheWriteTokens: cacheWrite,
    costUsd,
  };
}

export interface StructuredResult<T> {
  value: T;
  usage: Usage;
}

/**
 * Один структурированный вызов: системный префикс кэшируется, ответ
 * валидируется схемой. Возвращает и значение, и расход — учёт расхода не
 * опция, а условие того, что автопилот не съест бюджет молча.
 */
export async function askStructured<S extends z.ZodType>(opts: {
  system: { type: 'text'; text: string; cache_control?: { type: 'ephemeral' } }[];
  user: string;
  schema: S;
  effort?: Effort;
  maxTokens?: number;
}): Promise<StructuredResult<z.infer<S>>> {
  const cfg = autopilotConfig();
  const response = await anthropic().messages.parse({
    model: cfg.model,
    max_tokens: opts.maxTokens ?? 8000,
    thinking: { type: 'adaptive' },
    system: opts.system,
    messages: [{ role: 'user', content: opts.user }],
    output_config: {
      format: zodOutputFormat(opts.schema),
      effort: opts.effort ?? 'high',
    },
  });

  const usage = accountUsage(response.usage);
  if (usage.cacheReadTokens === 0 && usage.cacheWriteTokens === 0) {
    // Ни чтения, ни записи кэша — значит префикс не дотянул до минимума либо
    // в него протекло что-то волатильное. Это прямой перерасход.
    logger.warn({ usage }, 'autopilot: prompt cache did not engage');
  }

  const parsed = response.parsed_output;
  if (parsed == null) {
    throw new Error(`structured output did not parse (stop_reason=${response.stop_reason})`);
  }
  return { value: parsed as z.infer<S>, usage };
}
