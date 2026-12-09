import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join } from 'node:path';

import { describe, expect, it } from 'vitest';

/**
 * Границы ответственности — не соглашение, а проверяемое свойство.
 *
 * Вся архитектура держится на одном разделении: userbot-аккаунты только
 * разговаривают и читают, а всё, на чём стоят деньги и доступы, идёт через
 * Bot API. Если это разделение когда-нибудь размоют правкой, потеря аккаунта
 * начнёт ломать бизнес. Поэтому оно закреплено тестом, который читает
 * исходники, а не документацией, которую никто не перечитывает.
 */

const SRC = join(__dirname, '..', '..', 'src');

function readAll(dir: string): { file: string; code: string }[] {
  const out: { file: string; code: string }[] = [];
  for (const entry of readdirSync(dir)) {
    const full = join(dir, entry);
    if (statSync(full).isDirectory()) out.push(...readAll(full));
    else if (entry.endsWith('.ts')) out.push({ file: full, code: readFileSync(full, 'utf8') });
  }
  return out;
}

/** Комментарии выкидываем: запреты часто упоминаются именно в них. */
function stripComments(code: string): string {
  return code.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^[ \t]*\/\/.*$/gm, '');
}

describe('scout остаётся read-only', () => {
  const files = readAll(join(SRC, 'scout'));

  it('в исходниках разведки нет ни одной отправки', () => {
    const forbidden = [
      'sendMessage',
      'sendFile',
      'sendMedia',
      'SendMessage',
      'editMessage',
      'deleteMessages',
      'SendReaction',
      'JoinChannel',
    ];
    for (const { file, code } of files) {
      const clean = stripComments(code);
      for (const needle of forbidden) {
        expect(
          clean.includes(needle),
          `${file} содержит запрещённый для разведки вызов ${needle}`,
        ).toBe(false);
      }
    }
  });

  it('разведка вообще существует и что-то читает', () => {
    expect(files.length).toBeGreaterThan(0);
    expect(files.some(({ code }) => code.includes('getMessages'))).toBe(true);
  });
});

describe('персона не трогает деньги и доступы', () => {
  const files = readAll(join(SRC, 'persona'));

  it('в исходниках персоны нет платежей, инвайтов и банов', () => {
    const forbidden = [
      'payment',
      'Payment',
      'invoice',
      'Invoice',
      'createChatInviteLink',
      'banChatMember',
      'unbanChatMember',
      'promoteChatMember',
      'subscription',
      'Subscription',
      'grantXp',
    ];
    for (const { file, code } of files) {
      const clean = stripComments(code);
      for (const needle of forbidden) {
        expect(
          clean.includes(needle),
          `${file} содержит запрещённое для персоны обращение ${needle}`,
        ).toBe(false);
      }
    }
  });

  it('персона пишет только в группу, не в личку', () => {
    const clean = files.map(({ code }) => stripComments(code)).join('\n');
    // Ключевая защита: обработчик обязан отсеивать всё, кроме главной группы.
    expect(clean).toContain('mainGroupId');
    expect(clean).toMatch(/bare\(chatId\) !== bare\(groupId\)/);
  });
});
