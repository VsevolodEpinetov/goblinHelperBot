import { z } from 'zod';

import { db } from '../db/client';
import { bindArchiveChat } from '../features/admin/service';
import { recordAudit } from '../features/audit';

/**
 * Привязка каналов месяца, созданных агентом на компьютере владельца:
 *
 *   ... node dist/web/bind-archives.js --list    привязанные архивы (JSON в stdout)
 *   ... node dist/web/bind-archives.js < binds   [{ period, tier, chatId }] из stdin
 *
 * Привязка та же, что у `/this_is` после подтверждения кнопкой: один чат — один архив.
 */

const Bind = z.object({
  period: z.string().regex(/^\d{4}_\d{2}$/),
  tier: z.enum(['regular', 'plus']),
  chatId: z.string().regex(/^-100\d+$/),
});

async function readStdin(): Promise<string> {
  const chunks: Buffer[] = [];
  for await (const chunk of process.stdin) chunks.push(chunk as Buffer);
  return Buffer.concat(chunks).toString('utf8');
}

async function main(): Promise<string> {
  if (process.argv.includes('--list')) {
    const rows: Array<{ period: string; type: string; chat_id: string | null }> = await db('months')
      .whereNotNull('chat_id')
      .select('period', 'type', 'chat_id');
    return JSON.stringify(
      rows.map((row) => ({ period: row.period, tier: row.type, chatId: String(row.chat_id) })),
    );
  }
  const binds = z.array(Bind).parse(JSON.parse(await readStdin()));
  for (const bind of binds) {
    await bindArchiveChat(bind.period, bind.tier, bind.chatId);
    await recordAudit({
      actorId: null,
      kind: 'months',
      action: 'month.bind',
      target: { type: 'month', id: bind.period },
      detail: { tier: bind.tier, chatId: bind.chatId },
    });
  }
  return `bound ${binds.length}`;
}

if (require.main === module) {
  main()
    .then((reply) => {
      console.log(reply);
      return db.destroy();
    })
    .catch(async (err: unknown) => {
      console.error(err instanceof Error ? err.message : err);
      await db.destroy();
      process.exit(1);
    });
}
