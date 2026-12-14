import type { Knex } from 'knex';

/**
 * Migration 041 — составы чатов логова: кто состоит в главном зале, каналах месяцев и коллекциях.
 * Читает их агент пайплайна под аккаунтом Гоблин Шефа (бот списка участников канала не видит).
 *
 *   - `chat_rosters` — чат и итог последнего чтения. `readable` ложно там, где Шеф не админ
 *                      и список участников ему не отдают.
 *   - `chat_members` — человек в чате. Имя храним здесь: в чатах есть люди, которых бот не знает.
 *                      Не встретился при очередном чтении — ставим `gone_at`, строку не удаляем.
 */
export async function up(knex: Knex): Promise<void> {
  await knex.schema.createTable('chat_rosters', (t) => {
    t.string('chat_id', 32).primary();
    t.string('title').notNullable();
    t.string('chat_type', 12).notNullable();
    t.string('lair_role', 12).notNullable();
    t.boolean('readable').notNullable().defaultTo(false);
    t.integer('members');
    t.timestamp('scanned_at', { useTz: true });
    t.timestamp('updated_at', { useTz: true }).notNullable().defaultTo(knex.fn.now());
  });
  await knex.schema.createTable('chat_members', (t) => {
    t.increments('id').primary();
    t.string('chat_id', 32)
      .notNullable()
      .references('chat_id')
      .inTable('chat_rosters')
      .onDelete('CASCADE');
    t.bigInteger('user_id').notNullable();
    t.string('username');
    t.string('first_name');
    t.string('last_name');
    t.string('role', 12).notNullable().defaultTo('member');
    t.boolean('is_bot').notNullable().defaultTo(false);
    t.timestamp('first_seen_at', { useTz: true }).notNullable().defaultTo(knex.fn.now());
    t.timestamp('seen_at', { useTz: true }).notNullable().defaultTo(knex.fn.now());
    t.timestamp('gone_at', { useTz: true });
    t.unique(['chat_id', 'user_id']);
    t.index('user_id');
  });
}

export async function down(knex: Knex): Promise<void> {
  await knex.schema.dropTableIfExists('chat_members');
  await knex.schema.dropTableIfExists('chat_rosters');
}
