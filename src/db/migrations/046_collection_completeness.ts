import type { Knex } from 'knex';

/**
 * Migration 046 — полнота коллекций считается, а не ставится руками.
 *
 *   - `source_periods`     — месяцы, в которые студия есть в источниках (K2M, MPE, SOP…).
 *                            Каталог источников живёт у агента, он и присылает список при сверке.
 *   - `sources_checked_at` — когда агент сверял последний раз.
 *   - Статусы «актуальна» и «в работе» сливаются в «ведётся»: актуальность теперь факт,
 *     который админка считает сама, а ручной статус говорит только о намерении.
 */
export async function up(knex: Knex): Promise<void> {
  if (!(await knex.schema.hasColumn('collections', 'source_periods'))) {
    await knex.schema.alterTable('collections', (t) => {
      t.jsonb('source_periods').notNullable().defaultTo('[]');
      t.timestamp('sources_checked_at');
    });
  }
  await knex('collections').whereIn('status', ['actual', 'working']).update({ status: 'kept' });
}

export async function down(knex: Knex): Promise<void> {
  await knex('collections').where('status', 'kept').update({ status: 'actual' });
  await knex.schema.alterTable('collections', (t) => {
    t.dropColumn('source_periods');
    t.dropColumn('sources_checked_at');
  });
}
