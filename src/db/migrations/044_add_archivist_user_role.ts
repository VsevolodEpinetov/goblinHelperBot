import type { Knex } from 'knex';

/**
 * Migration 044 — add `archivist` to the `userRole` enum.
 *
 * The archivist runs releases, sharing and collections in the web admin and sees
 * nothing about people or payments. `ALTER TYPE ... ADD VALUE` cannot run inside
 * a transaction block on older Postgres, hence no per-migration transaction.
 */
export const config = { transaction: false };

export async function up(knex: Knex): Promise<void> {
  await knex.raw(`ALTER TYPE "userRole" ADD VALUE IF NOT EXISTS 'archivist'`);
}

export async function down(): Promise<void> {
  // Postgres has no DROP VALUE for enums; the extra value is harmless.
}
