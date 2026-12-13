import type { Knex } from 'knex';

/**
 * Migration 036 — пометки «доложить» из раздела «Шеринг».
 *
 *   - `sharing_marks` — совет отмечает студию и месяц из шеринга и говорит, куда
 *     положить релиз: в обычный канал месяца или в расширенную группу. Очередь
 *     разбирает агент пайплайна и сам ведёт `status`: queued → building →
 *     review → shipped, либо failed с причиной в `note`.
 */
export async function up(knex: Knex): Promise<void> {
  if (!(await knex.schema.hasTable('sharing_marks'))) {
    await knex.schema.createTable('sharing_marks', (t) => {
      t.increments('id').primary();
      t.string('studio').notNullable();
      t.string('period', 7).notNullable();
      t.string('tier', 16).notNullable();
      t.string('status', 16).notNullable().defaultTo('queued');
      t.string('note');
      t.bigInteger('created_by');
      t.timestamps(true, true);
      t.unique(['studio', 'period', 'tier']);
      t.index(['status']);
    });
  }
}

export async function down(knex: Knex): Promise<void> {
  await knex.schema.dropTableIfExists('sharing_marks');
}
