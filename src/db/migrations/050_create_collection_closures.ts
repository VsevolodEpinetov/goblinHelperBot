import type { Knex } from 'knex';

/**
 * Migration 050 — перерывы студии: «закрыта с такого-то месяца по такой-то» или «по сей день».
 *
 * Месяцы перерыва для порядка докладки считаются как «релиза не было», только ставятся
 * одним диапазоном. Открытый перерыв (без конца) закрывает и каждый новый месяц.
 */
export async function up(knex: Knex): Promise<void> {
  if (await knex.schema.hasTable('collection_closures')) return;
  await knex.schema.createTable('collection_closures', (t) => {
    t.increments('id').primary();
    t.integer('collection_id')
      .notNullable()
      .references('id')
      .inTable('collections')
      .onDelete('CASCADE');
    t.string('from_period', 7).notNullable();
    t.string('to_period', 7);
    t.bigInteger('created_by');
    t.timestamp('created_at').notNullable().defaultTo(knex.fn.now());
    t.index(['collection_id']);
  });
}

export async function down(knex: Knex): Promise<void> {
  await knex.schema.dropTableIfExists('collection_closures');
}
