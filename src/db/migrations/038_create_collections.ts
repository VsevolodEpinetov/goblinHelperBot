import type { Knex } from 'knex';

/**
 * Migration 038 — коллекции студий: каналы, где лежат все релизы одной студии.
 *
 *   - `collections`       — учёт: студия, канал, статус, архивариус, что там может Гоблин Шеф.
 *                           `lair_names` — под какими именами релизы этой студии лежат в месяцах
 *                           логова (сверяет агент, у него общий ключ студии). `build_status` —
 *                           просьба совета собрать коллекцию агентом: queued → building → done | failed.
 *   - `collection_items`  — указатель: посты-обложки канала. `period` пуст у вещей вне месяцев
 *                           (Welcome Pack, награды).
 *   - `collection_fills`  — очередь «доложить месяц в коллекцию»: ставит совет (manual), агент
 *                           после заливки нового релиза (auto) или сборка (build).
 *                           Статус ведёт агент: queued → copying → done | failed.
 */
export async function up(knex: Knex): Promise<void> {
  if (!(await knex.schema.hasTable('collections'))) {
    await knex.schema.createTable('collections', (t) => {
      t.increments('id').primary();
      t.string('studio').notNullable().unique();
      t.jsonb('aliases').notNullable().defaultTo('[]');
      t.jsonb('lair_names').notNullable().defaultTo('[]');
      t.string('title');
      t.string('chat_id').unique();
      t.string('status', 16).notNullable().defaultTo('taken');
      t.string('archivist');
      t.integer('subscribers');
      t.string('lair_role', 12).notNullable().defaultTo('none');
      t.boolean('can_post').notNullable().defaultTo(false);
      t.boolean('auto_fill').notNullable().defaultTo(false);
      t.timestamp('auto_since');
      t.boolean('listed').notNullable().defaultTo(true);
      t.string('build_status', 16);
      t.string('build_note');
      t.timestamp('scanned_at');
      t.timestamps(true, true);
    });
  }
  if (!(await knex.schema.hasTable('collection_items'))) {
    await knex.schema.createTable('collection_items', (t) => {
      t.increments('id').primary();
      t.integer('collection_id')
        .notNullable()
        .references('id')
        .inTable('collections')
        .onDelete('CASCADE');
      t.string('period', 7);
      t.string('pack', 255);
      t.integer('message_id').notNullable();
      t.string('cover');
      t.timestamp('published_at');
      t.unique(['collection_id', 'message_id']);
      t.index(['collection_id', 'period']);
    });
  }
  if (!(await knex.schema.hasTable('collection_fills'))) {
    await knex.schema.createTable('collection_fills', (t) => {
      t.increments('id').primary();
      t.integer('collection_id')
        .notNullable()
        .references('id')
        .inTable('collections')
        .onDelete('CASCADE');
      t.string('period', 7).notNullable();
      t.string('status', 16).notNullable().defaultTo('queued');
      t.string('source', 8).notNullable().defaultTo('manual');
      t.string('note');
      t.bigInteger('created_by');
      t.timestamps(true, true);
      t.unique(['collection_id', 'period']);
      t.index(['status']);
    });
  }
}

export async function down(knex: Knex): Promise<void> {
  await knex.schema.dropTableIfExists('collection_fills');
  await knex.schema.dropTableIfExists('collection_items');
  await knex.schema.dropTableIfExists('collections');
}
