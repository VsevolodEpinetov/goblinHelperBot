import type { Knex } from 'knex';

/**
 * Migration 045 — пометки «в этом месяце релиза не было» у коллекций.
 *
 * Месяцы докладываются в коллекцию только подряд. Месяц, в который студия ничего не
 * выпустила, закрывается такой пометкой: без неё следующие месяцы ждали бы его вечно.
 */
export async function up(knex: Knex): Promise<void> {
  if (await knex.schema.hasTable('collection_skips')) return;
  await knex.schema.createTable('collection_skips', (t) => {
    t.increments('id').primary();
    t.integer('collection_id')
      .notNullable()
      .references('id')
      .inTable('collections')
      .onDelete('CASCADE');
    t.string('period', 7).notNullable();
    t.bigInteger('created_by');
    t.timestamp('created_at').notNullable().defaultTo(knex.fn.now());
    t.unique(['collection_id', 'period']);
  });
}

export async function down(knex: Knex): Promise<void> {
  await knex.schema.dropTableIfExists('collection_skips');
}
