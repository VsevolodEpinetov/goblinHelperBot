import type { Knex } from 'knex';

/**
 * Migration 049 — из какого источника брать релиз по пометке «доложить».
 *
 * Пусто — агент выбирает сам (самый полный архив). Совет выбирает источник,
 * когда в шеринге у месяца их несколько и самый большой — не тот.
 */
export async function up(knex: Knex): Promise<void> {
  if (await knex.schema.hasColumn('sharing_marks', 'source')) return;
  await knex.schema.alterTable('sharing_marks', (t) => {
    t.string('source', 16);
  });
}

export async function down(knex: Knex): Promise<void> {
  await knex.schema.alterTable('sharing_marks', (t) => {
    t.dropColumn('source');
  });
}
