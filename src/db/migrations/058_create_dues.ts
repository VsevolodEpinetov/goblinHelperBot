import type { Knex } from 'knex';

/**
 * Migration 058 — неоплаченный месяц: отсрочки, которые ставит совет, след каждого
 * напоминания и общий выключатель рассылки. Рассылка рождается выключенной.
 */
export async function up(knex: Knex): Promise<void> {
  if (!(await knex.schema.hasTable('due_deferrals'))) {
    await knex.schema.createTable('due_deferrals', (t) => {
      t.bigInteger('user_id').primary();
      t.string('until_period', 7).notNullable();
      t.bigInteger('actor_id').notNullable();
      t.timestamp('at').notNullable().defaultTo(knex.fn.now());
    });
  }
  if (!(await knex.schema.hasTable('due_reminders'))) {
    await knex.schema.createTable('due_reminders', (t) => {
      t.bigInteger('user_id').notNullable();
      t.string('period', 7).notNullable();
      t.string('stage', 8).notNullable();
      t.string('status', 8).notNullable();
      t.string('note', 200);
      t.timestamp('at').notNullable().defaultTo(knex.fn.now());
      t.primary(['user_id', 'period', 'stage']);
    });
  }
  if (!(await knex.schema.hasTable('due_settings'))) {
    await knex.schema.createTable('due_settings', (t) => {
      t.integer('id').primary();
      t.boolean('reminders_on').notNullable().defaultTo(false);
    });
  }
}

export async function down(knex: Knex): Promise<void> {
  await knex.schema.dropTableIfExists('due_settings');
  await knex.schema.dropTableIfExists('due_reminders');
  await knex.schema.dropTableIfExists('due_deferrals');
}
