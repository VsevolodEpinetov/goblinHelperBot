import type { Knex } from 'knex';

/**
 * Migration 030 — релизы месяца для мини-апки.
 *
 *   - `releases`         — студия, залитая в месячный канал: из неё собираются
 *                          коллаж месяца, витрина моделей и недельная сводка.
 *                          Пишет пайплайн заливки сразу после отправки в канал.
 *   - `release_previews` — по одному превью на модель релиза.
 *   - `notification_prefs` — от чего гоблин отписался. Отписка нужна с первой
 *                          рассылки, а не после первой жалобы (P74).
 *
 * Картинки в базе не лежат: в колонках имена файлов вида `<хеш>.webp`,
 * сами файлы — в каталоге медиа на сервере.
 */
export async function up(knex: Knex): Promise<void> {
  if (!(await knex.schema.hasTable('releases'))) {
    await knex.schema.createTable('releases', (t) => {
      t.increments('id').primary();
      t.string('period', 7).notNullable(); // 2026_11
      t.string('studio').notNullable();
      t.string('pack');
      t.string('cover');
      t.integer('models').notNullable().defaultTo(0);
      t.string('chat_id');
      t.string('message_id');
      t.timestamp('published_at').notNullable().defaultTo(knex.fn.now());
      t.timestamps(true, true);
      t.unique(['period', 'studio']);
      t.index(['published_at']);
    });
  }

  if (!(await knex.schema.hasTable('release_previews'))) {
    await knex.schema.createTable('release_previews', (t) => {
      t.increments('id').primary();
      t.integer('release_id')
        .notNullable()
        .references('id')
        .inTable('releases')
        .onDelete('CASCADE');
      t.string('name').notNullable();
      t.string('image').notNullable();
      t.integer('ord').notNullable().defaultTo(0);
      t.index(['release_id', 'ord']);
    });
  }

  if (!(await knex.schema.hasTable('notification_prefs'))) {
    await knex.schema.createTable('notification_prefs', (t) => {
      t.bigInteger('user_id').primary();
      t.boolean('weekly_digest').notNullable().defaultTo(true);
      // Неделя последней отправленной сводки (2026-W49): повторный запуск её не дублирует (P75).
      t.string('last_digest_week', 8);
      t.timestamps(true, true);
    });
  }
}

export async function down(knex: Knex): Promise<void> {
  await knex.schema.dropTableIfExists('notification_prefs');
  await knex.schema.dropTableIfExists('release_previews');
  await knex.schema.dropTableIfExists('releases');
}
