import { z } from 'zod';

import { db } from '../db/client';

import { expulsionQueue, QueueReport, recordQueueReport } from './expulsions';

/**
 * Вход агента пайплайна в составы чатов. Агент читает участников под аккаунтом Гоблин Шефа
 * и приносит списки сюда:
 *
 *   ssh <сервер> 'docker exec -i <контейнер> node dist/admin/roster-cli.js --roster' < json
 *
 * Чат с `members: null` прочитать не удалось: запись о чате обновляем, людей не трогаем.
 */

const CHAT = z.string().regex(/^-\d+$/);

export const RosterInput = z.object({
  chats: z
    .array(
      z.object({
        chatId: CHAT,
        title: z.string().max(255),
        chatType: z.enum(['channel', 'group', 'basic']),
        lairRole: z.enum(['creator', 'admin', 'member']),
        members: z
          .array(
            z.object({
              userId: z.number().int().positive(),
              username: z.string().max(64).nullable(),
              firstName: z.string().max(255).nullable(),
              lastName: z.string().max(255).nullable(),
              role: z.enum(['creator', 'admin', 'member']),
              isBot: z.boolean(),
            }),
          )
          .max(20000)
          .nullable(),
      }),
    )
    .max(100),
});

const CHUNK = 500;

export async function recordRosters(input: z.infer<typeof RosterInput>): Promise<string> {
  let people = 0;
  let gone = 0;
  for (const chat of input.chats) {
    await db.transaction(async (trx) => {
      const readable = chat.members !== null;
      await trx('chat_rosters')
        .insert({
          chat_id: chat.chatId,
          title: chat.title,
          chat_type: chat.chatType,
          lair_role: chat.lairRole,
          readable,
          members: chat.members?.filter((member) => !member.isBot).length ?? null,
          scanned_at: readable ? trx.fn.now() : null,
        })
        .onConflict('chat_id')
        .merge({
          title: chat.title,
          chat_type: chat.chatType,
          lair_role: chat.lairRole,
          readable,
          ...(readable
            ? {
                members: chat.members?.filter((member) => !member.isBot).length ?? null,
                scanned_at: trx.fn.now(),
              }
            : {}),
          updated_at: trx.fn.now(),
        });
      if (!chat.members) return;
      for (let offset = 0; offset < chat.members.length; offset += CHUNK) {
        await trx('chat_members')
          .insert(
            chat.members.slice(offset, offset + CHUNK).map((member) => ({
              chat_id: chat.chatId,
              user_id: member.userId,
              username: member.username,
              first_name: member.firstName,
              last_name: member.lastName,
              role: member.role,
              is_bot: member.isBot,
            })),
          )
          .onConflict(['chat_id', 'user_id'])
          .merge({
            username: trx.raw('excluded.username'),
            first_name: trx.raw('excluded.first_name'),
            last_name: trx.raw('excluded.last_name'),
            role: trx.raw('excluded.role'),
            is_bot: trx.raw('excluded.is_bot'),
            seen_at: trx.fn.now(),
            gone_at: null,
          });
      }
      people += chat.members.length;
      // Кого в свежем списке нет, тот вышел: строку оставляем, чтобы помнить, что человек тут был.
      gone += await trx('chat_members')
        .where('chat_id', chat.chatId)
        .whereNull('gone_at')
        .whereNotIn(
          'user_id',
          chat.members.map((member) => member.userId),
        )
        .update({ gone_at: trx.fn.now() });
    });
  }
  return `rosters: chats ${input.chats.length}, people ${people}, gone ${gone}`;
}

function readStdin(): Promise<string> {
  return new Promise((resolve, reject) => {
    let text = '';
    process.stdin.setEncoding('utf8');
    process.stdin.on('data', (chunk) => (text += chunk));
    process.stdin.on('end', () => resolve(text));
    process.stdin.on('error', reject);
  });
}

async function main(): Promise<string> {
  // Очередь изгнаний: что агенту выгнать или вернуть под аккаунтом Шефа, и его отчёт о сделанном.
  if (process.argv.includes('--expel-queue')) return JSON.stringify(await expulsionQueue());
  if (process.argv.includes('--expel-done')) {
    return recordQueueReport(QueueReport.parse(JSON.parse(await readStdin())));
  }
  if (!process.argv.includes('--roster')) {
    throw new Error('нужен режим: --roster, --expel-queue или --expel-done');
  }
  const payload: unknown = JSON.parse(await readStdin());
  return recordRosters(RosterInput.parse(payload));
}

if (require.main === module) {
  main()
    .then(async (reply) => {
      await db.destroy();
      process.stdout.write(`${reply}\n`, () => process.exit(0));
    })
    .catch(async (error: unknown) => {
      await db.destroy().catch(() => undefined);
      process.stderr.write(`${error instanceof Error ? error.message : String(error)}\n`, () =>
        process.exit(1),
      );
    });
}
