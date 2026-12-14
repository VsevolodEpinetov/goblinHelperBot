import type { Knex } from 'knex';

/**
 * Migration 040 — доступ в коллекции: продажа за звёзды и вход по ключу от бота.
 *
 *   - `collections.price_stars` — цена доступа; пусто — коллекция не продаётся.
 *   - `collections.seat_limit`  — потолок участников канала; пусто — без потолка.
 *   - `collection_access`       — кому можно войти: купил (`stars`) или впустил совет (`council`).
 *                                 `joined_at` ставит бот, когда одобряет заявку в канал.
 */
export async function up(knex: Knex): Promise<void> {
  await knex.schema.alterTable('collections', (t) => {
    t.integer('price_stars');
    t.integer('seat_limit');
  });
  await knex.schema.createTable('collection_access', (t) => {
    t.increments('id').primary();
    t.integer('collection_id')
      .notNullable()
      .references('id')
      .inTable('collections')
      .onDelete('CASCADE');
    t.bigInteger('user_id').notNullable();
    t.string('source', 12).notNullable();
    t.integer('payment_id');
    t.bigInteger('granted_by');
    t.timestamp('joined_at', { useTz: true });
    t.timestamp('created_at', { useTz: true }).notNullable().defaultTo(knex.fn.now());
    t.unique(['collection_id', 'user_id']);
    t.index('user_id');
  });
}

export async function down(knex: Knex): Promise<void> {
  await knex.schema.dropTableIfExists('collection_access');
  await knex.schema.alterTable('collections', (t) => {
    t.dropColumn('price_stars');
    t.dropColumn('seat_limit');
  });
}
