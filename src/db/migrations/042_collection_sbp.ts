import type { Knex } from 'knex';

/**
 * Migration 042 — доступ в коллекцию переводом по СБП.
 *
 *   - `collections.price_rub`           — цена в рублях для тех, кому открыт перевод; пусто — только звёзды.
 *   - `payment_tracking.collection_id`  — за какую коллекцию заявка СБП (у месяцев эту роль играет `period`).
 */
export async function up(knex: Knex): Promise<void> {
  await knex.schema.alterTable('collections', (t) => {
    t.integer('price_rub');
  });
  await knex.schema.alterTable('payment_tracking', (t) => {
    t.integer('collection_id');
  });
}

export async function down(knex: Knex): Promise<void> {
  await knex.schema.alterTable('payment_tracking', (t) => {
    t.dropColumn('collection_id');
  });
  await knex.schema.alterTable('collections', (t) => {
    t.dropColumn('price_rub');
  });
}
