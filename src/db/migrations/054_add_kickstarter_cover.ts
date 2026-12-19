import type { Knex } from 'knex';

/**
 * Migration 054 — обложка кикстартера для мини-апки.
 *
 * Имя файла в каталоге медиа (хеш содержимого), как у обложек релизов. Заполняет его
 * скрипт вне бота: картинку страницы кампании отдаёт предпросмотр ссылки в телеграме.
 */
export async function up(knex: Knex): Promise<void> {
  if (!(await knex.schema.hasColumn('kickstarters', 'cover'))) {
    await knex.schema.alterTable('kickstarters', (t) => {
      t.text('cover');
    });
  }
}

export async function down(knex: Knex): Promise<void> {
  if (await knex.schema.hasColumn('kickstarters', 'cover')) {
    await knex.schema.alterTable('kickstarters', (t) => {
      t.dropColumn('cover');
    });
  }
}
