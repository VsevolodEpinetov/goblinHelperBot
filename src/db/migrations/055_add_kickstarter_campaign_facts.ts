import type { Knex } from 'knex';

/**
 * Migration 055 — сведения о кампании для мини-апки: когда запущена, сколько бэкеров, о чём она.
 *
 * Заполняет скрипт вне бота из данных страницы кампании. У кикстартеров без ссылки и у кампаний
 * MyMiniFactory (там даты на странице нет) поля остаются пустыми — сортировка и показ это учитывают.
 */
const COLUMNS = ['launched_at', 'backers', 'blurb'] as const;

export async function up(knex: Knex): Promise<void> {
  const missing: string[] = [];
  for (const column of COLUMNS) {
    if (!(await knex.schema.hasColumn('kickstarters', column))) missing.push(column);
  }
  if (missing.length === 0) return;
  await knex.schema.alterTable('kickstarters', (t) => {
    if (missing.includes('launched_at')) t.timestamp('launched_at');
    if (missing.includes('backers')) t.integer('backers');
    if (missing.includes('blurb')) t.text('blurb');
  });
}

export async function down(knex: Knex): Promise<void> {
  for (const column of COLUMNS) {
    if (await knex.schema.hasColumn('kickstarters', column)) {
      await knex.schema.alterTable('kickstarters', (t) => {
        t.dropColumn(column);
      });
    }
  }
}
