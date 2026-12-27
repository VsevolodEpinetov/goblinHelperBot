import type { Knex } from 'knex';

/**
 * Migration 057 — управление агентом из админки: пауза, порядок дел, «сделать сейчас» и
 * правила для отдельных релизов. Агент читает их между шагами и сам сюда ничего не решает.
 */
export async function up(knex: Knex): Promise<void> {
  if (!(await knex.schema.hasTable('agent_control'))) {
    await knex.schema.createTable('agent_control', (t) => {
      t.integer('id').primary();
      t.boolean('paused').notNullable().defaultTo(false);
      t.jsonb('lanes').notNullable();
      t.string('run_now', 16);
      t.timestamp('run_now_at');
      t.timestamp('updated_at').notNullable().defaultTo(knex.fn.now());
    });
  }
  if (!(await knex.schema.hasTable('agent_rules'))) {
    await knex.schema.createTable('agent_rules', (t) => {
      t.string('period', 7).notNullable();
      t.string('studio', 200).notNullable();
      t.string('rule', 8).notNullable();
      t.timestamp('at').notNullable().defaultTo(knex.fn.now());
      t.primary(['period', 'studio']);
    });
  }
}

export async function down(knex: Knex): Promise<void> {
  await knex.schema.dropTableIfExists('agent_rules');
  await knex.schema.dropTableIfExists('agent_control');
}
