import type { Knex } from 'knex';

/**
 * Migration 033 — журнал совета и скриншот перевода СБП.
 *
 *   - `admin_audit` — кто, что и с кем сделал: из админки и из решений в боте
 *                     (заявки, переводы СБП). actor_id NULL — действие агента.
 *   - `payment_tracking.proof_file_id` — file_id скриншота перевода, чтобы
 *     админка показала его без похода в чат совета.
 */
export async function up(knex: Knex): Promise<void> {
  if (!(await knex.schema.hasTable('admin_audit'))) {
    await knex.schema.createTable('admin_audit', (t) => {
      t.bigIncrements('id').primary();
      t.bigInteger('actor_id');
      t.string('kind', 32).notNullable();
      t.string('action', 64).notNullable();
      t.string('target_type', 32);
      t.string('target_id', 64);
      t.jsonb('detail');
      t.timestamp('created_at').notNullable().defaultTo(knex.fn.now());
      t.index(['created_at']);
      t.index(['target_type', 'target_id']);
      t.index(['kind', 'created_at']);
    });
  }

  if (!(await knex.schema.hasColumn('payment_tracking', 'proof_file_id'))) {
    await knex.schema.alterTable('payment_tracking', (t) => {
      t.string('proof_file_id', 255);
      t.boolean('proof_is_document').notNullable().defaultTo(false);
    });
  }
}

export async function down(knex: Knex): Promise<void> {
  if (await knex.schema.hasColumn('payment_tracking', 'proof_file_id')) {
    await knex.schema.alterTable('payment_tracking', (t) => {
      t.dropColumn('proof_file_id');
      t.dropColumn('proof_is_document');
    });
  }
  await knex.schema.dropTableIfExists('admin_audit');
}
