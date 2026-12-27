import type { Knex } from 'knex';

/**
 * Migration 060 — голосование закрывается само (features/polls/autoclose.ts).
 *
 * announced_at — итоги опубликованы: перезапуск бота посреди закрытия не должен ни повторить
 * пост, ни потерять его. Уже утверждённые голосования считаются объявленными.
 */
export async function up(knex: Knex): Promise<void> {
  if (await knex.schema.hasColumn('vote_rounds', 'announced_at')) return;
  await knex.schema.alterTable('vote_rounds', (t) => {
    t.timestamp('announced_at');
  });
  await knex('vote_rounds').where({ status: 'approved' }).update({ announced_at: knex.fn.now() });
}

export async function down(knex: Knex): Promise<void> {
  await knex.schema.alterTable('vote_rounds', (t) => {
    t.dropColumn('announced_at');
  });
}
