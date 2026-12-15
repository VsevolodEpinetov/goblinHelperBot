import type { Knex } from 'knex';

/**
 * Migration 047 — журнал шагов агента для страницы «Очередь».
 *
 * Агент живёт на другой машине и присылает события пачками: план прогона, начало и конец
 * шага (скачивание, распаковка, сборка, заливка), прогресс скачивания, ожидание решения
 * в чате превью. id события ставит агент, поэтому повторная отправка ничего не дублирует.
 */
export async function up(knex: Knex): Promise<void> {
  if (await knex.schema.hasTable('agent_events')) return;
  await knex.schema.createTable('agent_events', (t) => {
    t.uuid('id').primary();
    t.timestamp('at').notNullable();
    t.string('type', 16).notNullable();
    t.string('period', 7);
    t.string('studio', 200);
    t.string('kind', 16);
    t.string('source', 32);
    t.bigInteger('bytes');
    t.bigInteger('done');
    t.boolean('ok');
    t.string('note', 250);
    t.jsonb('items');
    t.index(['at']);
  });
}

export async function down(knex: Knex): Promise<void> {
  await knex.schema.dropTableIfExists('agent_events');
}
