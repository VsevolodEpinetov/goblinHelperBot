import type { Knex } from 'knex';

/**
 * Migration 029 — drop two NOT NULLs the production table inherited from the
 * legacy dump but the code (and the fresh-build schema) treats as optional.
 *
 * 1. `payment_tracking.period` — the legacy table only ever held subscription
 *    payments, so `period` was NOT NULL (legacy/004). Kickstarter purchases
 *    paid in Stars have no period and `insertPending` writes NULL, so EVERY
 *    such payment died inside the transaction with
 *    `null value in column "period" ... violates not-null constraint`:
 *    the Stars were charged, nothing was granted, and the совет got the
 *    "платёж принят, но не обработан" alert. Confirmed on production —
 *    `payment_tracking` has zero rows of type 'ks'.
 *
 * 2. `kickstarters.creator` — nullable on a fresh build (017), NOT NULL in the
 *    production dump. The add wizard lets the admin skip the creator, so
 *    confirming such a draft failed with the same class of error. Exactly the
 *    situation 026 fixed for `pledge_name` / `pledge_cost`.
 *
 * `DROP NOT NULL` is idempotent (a no-op when the column is already nullable),
 * so this is safe on both fresh and production databases.
 */
export async function up(knex: Knex): Promise<void> {
  await knex.raw('ALTER TABLE "payment_tracking" ALTER COLUMN "period" DROP NOT NULL');
  await knex.raw('ALTER TABLE "kickstarters" ALTER COLUMN "creator" DROP NOT NULL');
}

export async function down(): Promise<void> {
  // Re-imposing NOT NULL would fail wherever period-less or creator-less rows
  // exist, and the app treats both as optional, so the rollback is a no-op.
}
