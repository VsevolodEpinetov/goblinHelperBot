import type { Knex } from 'knex';

/** Migration 059 — роль ушедшего зовётся `former`; люди с ней остаются как были. */

async function renameRole(knex: Knex, input: { from: string; to: string }): Promise<void> {
  const found = await knex('pg_enum')
    .join('pg_type', 'pg_type.oid', 'pg_enum.enumtypid')
    .where({ 'pg_type.typname': 'userRole', 'pg_enum.enumlabel': input.from })
    .first('pg_enum.oid');
  if (found) await knex.raw(`ALTER TYPE "userRole" RENAME VALUE '${input.from}' TO '${input.to}'`);
}

export async function up(knex: Knex): Promise<void> {
  await renameRole(knex, { from: 'departed', to: 'former' });
}

export async function down(knex: Knex): Promise<void> {
  await renameRole(knex, { from: 'former', to: 'departed' });
}
