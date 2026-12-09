import { db } from '../../db/client';
import { ACHIEVEMENTS } from '../../shared/achievements';
import { sendTrophyNotification } from '../loyalty/notifications';

import { AUTO_TROPHIES, type AutoTrophyKey } from './auto';
import { awardDueTrophies } from './auto';

/**
 * Разовая выдача автотрофеев тем, кто перешёл порог ещё до их появления.
 *
 *   node dist/features/achievements/backfill-auto.js            — кто что получит
 *   node dist/features/achievements/backfill-auto.js --go       — выдать молча
 *   node dist/features/achievements/backfill-auto.js --go --notify — выдать и написать в личку
 *
 * Сухой прогон считает пороги в транзакции и откатывает её — ничего не пишет.
 */
async function main(): Promise<void> {
  const go = process.argv.includes('--go');
  const notify = process.argv.includes('--notify');
  const users: Array<{ id: string | number }> = await db('users').select('id');
  const keys = Object.keys(AUTO_TROPHIES) as AutoTrophyKey[];
  const tally = new Map<string, number>();
  let notified = 0;

  for (const user of users) {
    const userId = Number(user.id);
    let granted: AutoTrophyKey[] = [];
    if (go) {
      granted = await awardDueTrophies(db, { userId, keys });
    } else {
      await db
        .transaction(async (trx) => {
          granted = await awardDueTrophies(trx, { userId, keys });
          throw new Error('dry-run');
        })
        .catch((err: unknown) => {
          if (!(err instanceof Error && err.message === 'dry-run')) throw err;
        });
    }
    for (const key of granted) {
      tally.set(key, (tally.get(key) ?? 0) + 1);
      if (go && notify) {
        await sendTrophyNotification(userId, key);
        notified += 1;
        await new Promise((resolve) => setTimeout(resolve, 60));
      }
    }
  }

  for (const key of keys) {
    console.log(`${ACHIEVEMENTS[key].displayName}: ${tally.get(key) ?? 0}`);
  }
  console.log(
    go
      ? `выдано${notify ? `, писем: ${notified}` : ', без писем'}`
      : 'сухой прогон — ничего не записано',
  );
}

if (require.main === module) {
  main()
    .then(() => db.destroy())
    .catch(async (err: unknown) => {
      console.error(err instanceof Error ? err.message : err);
      await db.destroy();
      process.exit(1);
    });
}
