import type { Knex } from 'knex';

/**
 * Migration 053 — тихий импорт кикстартеров пересылкой от доверенного аккаунта.
 *
 * Telegram не даёт боту чужие file_id, поэтому аккаунт-импортёр пересылает файлы боту в личку:
 * каждый документ и фото ложатся в kickstarter_import_items по message_id. Пачка — это
 * сообщения между «begin» и «commit» с одним ключом; ключ даёт повторяемость (второй commit
 * того же ключа не создаёт дубль), а запись в kickstarter_imports связывает кикстартер
 * с источником для будущей пересборки.
 */
export async function up(knex: Knex): Promise<void> {
  if (!(await knex.schema.hasTable('kickstarter_import_items'))) {
    await knex.schema.createTable('kickstarter_import_items', (t) => {
      t.increments('id').primary();
      t.bigInteger('importer_id').notNullable();
      t.integer('message_id').notNullable();
      t.string('kind', 16).notNullable();
      t.text('file_id').notNullable();
      t.text('file_unique_id').notNullable();
      t.text('file_name');
      t.bigInteger('file_size');
      t.timestamp('created_at').notNullable().defaultTo(knex.fn.now());
      t.unique(['importer_id', 'message_id']);
    });
  }
  if (!(await knex.schema.hasTable('kickstarter_imports'))) {
    await knex.schema.createTable('kickstarter_imports', (t) => {
      t.increments('id').primary();
      t.string('import_key', 128).notNullable().unique();
      t.bigInteger('importer_id').notNullable();
      t.integer('begin_message_id').notNullable();
      t.integer('kickstarter_id').references('id').inTable('kickstarters').onDelete('SET NULL');
      t.jsonb('source');
      t.timestamp('created_at').notNullable().defaultTo(knex.fn.now());
      t.timestamp('committed_at');
    });
  }
}

export async function down(knex: Knex): Promise<void> {
  await knex.schema.dropTableIfExists('kickstarter_imports');
  await knex.schema.dropTableIfExists('kickstarter_import_items');
}
