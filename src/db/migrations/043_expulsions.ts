import type { Knex } from 'knex';

/**
 * Migration 043 — изгнание: человека убирают из всех чатов логова разом.
 *
 *   - `expulsions`      — кого и кто выгнал; `lifted_at` стоит, когда изгнание сняли.
 *   - `expulsion_chats` — работа по каждому чату. Что может, делает бот сразу, остальное берёт
 *                         агент под аккаунтом Гоблин Шефа: строки ждут его в `queued`.
 *                         `action` — выгнать (`ban`) или снять запрет (`unban`).
 */
export async function up(knex: Knex): Promise<void> {
  await knex.schema.createTable('expulsions', (t) => {
    t.increments('id').primary();
    t.bigInteger('user_id').notNullable().index();
    t.bigInteger('actor_id').notNullable();
    t.timestamp('created_at', { useTz: true }).notNullable().defaultTo(knex.fn.now());
    t.timestamp('lifted_at', { useTz: true });
    t.bigInteger('lifted_by');
  });
  await knex.schema.createTable('expulsion_chats', (t) => {
    t.increments('id').primary();
    t.integer('expulsion_id')
      .notNullable()
      .references('id')
      .inTable('expulsions')
      .onDelete('CASCADE');
    t.string('chat_id', 32).notNullable();
    t.string('action', 8).notNullable().defaultTo('ban');
    t.string('status', 8).notNullable().defaultTo('queued');
    t.string('via', 8);
    t.string('note');
    t.timestamp('done_at', { useTz: true });
    t.unique(['expulsion_id', 'chat_id']);
    t.index(['status']);
  });
}

export async function down(knex: Knex): Promise<void> {
  await knex.schema.dropTableIfExists('expulsion_chats');
  await knex.schema.dropTableIfExists('expulsions');
}
