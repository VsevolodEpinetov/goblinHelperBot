/*
 * One-off recovery for Stars-paid kickstarter purchases that were charged but
 * never granted.
 *
 * Cause (fixed by migration 029): `payment_tracking.period` was NOT NULL in the
 * production dump, so `insertPending` with the period-less kickstarter row blew
 * up inside the transaction — money taken, nothing written, no refund. Telegram
 * never redelivers a `successful_payment` update, so the only way back is to
 * replay the charge through the exact production path.
 *
 * Replays each charge below through `processKickstarterPayment` (payment row,
 * purchase, +300 XP, notifications — all of it), then delivers the files and
 * the same confirmation the live handler sends. Idempotent: the partial UNIQUE
 * on `telegram_payment_charge_id` makes a second run report `already_processed`
 * and skip delivery.
 *
 * Connects via the app's own db client and Telegraf instance, so it uses the
 * same credentials as the bot. Does NOT call `bot.launch()` — no polling
 * conflict with the running process.
 *
 * Usage (on the VDS, from /opt/projects/goblin-bot):
 *   tsx scripts/recover-stuck-ks-payments.ts            # DRY RUN — report only
 *   tsx scripts/recover-stuck-ks-payments.ts --apply    # grant + deliver
 */

import { Markup } from 'telegraf';

import { bot } from '../src/core/bot';
import { router } from '../src/core/router';
import { db } from '../src/db/client';
import { getKickstarterFiles, hasUserPurchased } from '../src/features/kickstarters/repo';
import { ksCallback } from '../src/features/kickstarters/schemas';
import { homeButton } from '../src/features/onboarding/menus';
import { processKickstarterPayment } from '../src/features/payments/service';

/** The stuck charges, straight off the "нужно разгрести руками" alerts. */
const STUCK = [
  {
    userId: 6131929859,
    kickstarterId: 34,
    amount: 97,
    chargeId:
      'stxJgInTrtdgoA2cUZay51ZOYzIPlAnIjRvAIXPZ0NAq4od-y32c6VHc0omH3WeOlWwexj3mq6h9RmPS_MxE12-t490NoQt-Zswe-a4OWSWZvQ',
  },
  {
    userId: 6131929859,
    kickstarterId: 46,
    amount: 165,
    chargeId:
      'stxWapi5bGtbO5q-6gndg_hdwlpzV3zjLWtiCHGB7yZfQGWbLW6WeaJ0M_xrCMHCQRqiaH76JHrtxK2X6GJg0_ypPqY9btmCeu62vycw5TwqL0',
  },
];

const CURRENCY = 'XTR';
const APPLY = process.argv.includes('--apply');

/** Same delivery the live `successful_payment` handler does for a ks purchase. */
async function deliver(userId: number, kickstarterId: number): Promise<void> {
  const files = await getKickstarterFiles(db, kickstarterId);
  for (const f of files) {
    await bot.telegram.sendDocument(userId, f.fileId);
  }
  await bot.telegram.sendMessage(
    userId,
    '🎯 Звёзды в казне, добыча твоя — лежит теперь в «🎯 Мои кикстартеры», оттуда никто не утащит.',
    Markup.inlineKeyboard([
      [Markup.button.callback('🎯 Мои кикстартеры', router.encode(ksCallback, { a: 'ksMine' }))],
      [homeButton()],
    ]),
  );
}

async function main(): Promise<void> {
  console.log(APPLY ? '=== APPLY ===' : '=== DRY RUN (--apply to execute) ===');

  for (const charge of STUCK) {
    const { userId, kickstarterId, amount, chargeId } = charge;
    const ks = await db('kickstarters').where('id', kickstarterId).first('id', 'name');
    const owned = await hasUserPurchased(db, userId, kickstarterId);
    const existing = await db('payment_tracking')
      .where('telegram_payment_charge_id', chargeId)
      .first('id', 'status');
    const files = await getKickstarterFiles(db, kickstarterId);

    console.log(
      `\n#${kickstarterId} «${ks?.name ?? '???'}» — ${amount} ${CURRENCY}, user ${userId}\n` +
        `  покупка в user_kickstarters: ${owned ? 'есть' : 'нет'}\n` +
        `  строка платежа по charge_id:  ${existing ? `#${existing.id} (${existing.status})` : 'нет'}\n` +
        `  файлов к выдаче:              ${files.length}`,
    );

    if (!ks) {
      console.log('  ПРОПУСК: кикстартера нет в базе');
      continue;
    }
    if (!APPLY) continue;

    const result = await processKickstarterPayment(
      { t: 'ks', userId, kickstarterId },
      amount,
      CURRENCY,
      chargeId,
    );
    console.log(`  processKickstarterPayment → ${result.status}`);

    if (result.status === 'processed') {
      await deliver(userId, kickstarterId);
      console.log(`  выдано: ${files.length} файлов + подтверждение`);
    } else {
      console.log('  доставка пропущена (не свежая обработка)');
    }
  }

  // Let the fire-and-forget XP notifications (setImmediate inside the service)
  // reach Telegram before the process tears the pool down.
  if (APPLY) await new Promise((r) => setTimeout(r, 3000));
  await db.destroy();
}

main().catch(async (err) => {
  console.error(err);
  await db.destroy();
  process.exit(1);
});
