import type { Knex } from 'knex';

/**
 * Migration 052 — откуда пришёл кандидат голосования и история итогов.
 *
 * Студии предлагают постом по шаблону в теме голосований (картинка, в подписи имя),
 * «+» в чате и в админке. Чтобы перед запуском было видно, кто откуда, у кандидата
 * появляются origin и пост. Ядро получает дату и автора: им теперь управляют из админки.
 *
 * vote_history — итог каждой студии в каждом голосовании: прошла или нет и с каким
 * процентом. Прошлые итоги (с января 2024) перенесены из темы «Результаты прошлых
 * голосований», новые пишет утверждение. По ним видно, кого держать в ядре.
 */
export async function up(knex: Knex): Promise<void> {
  if (!(await knex.schema.hasColumn('polls_studios', 'origin'))) {
    await knex.schema.alterTable('polls_studios', (t) => {
      /** thread — пост по шаблону в теме голосований, plus — «+» в чате, admin — админка. */
      t.string('origin', 16).notNullable().defaultTo('plus');
      t.integer('message_id');
      t.bigInteger('added_by');
    });
  }
  if (!(await knex.schema.hasColumn('polls_core_studios', 'added_by'))) {
    await knex.schema.alterTable('polls_core_studios', (t) => {
      t.bigInteger('added_by');
      /** Последний пост-превью студии в теме голосований. */
      t.integer('message_id');
    });
  }
  if (!(await knex.schema.hasTable('vote_history'))) {
    await knex.schema.createTable('vote_history', (t) => {
      t.increments('id').primary();
      t.string('period', 7).notNullable();
      t.string('studio', 255).notNullable();
      t.boolean('won').notNullable();
      /** Процент от участников чата, как его всегда считал /count. */
      t.smallint('percent');
      t.integer('votes');
      /** legacy — перенос из темы итогов, round — утверждение в админке. */
      t.string('origin', 16).notNullable();
      t.unique(['period', 'studio']);
      t.index(['period']);
    });
  }
}

export async function down(knex: Knex): Promise<void> {
  await knex.schema.dropTableIfExists('vote_history');
  await knex.schema.alterTable('polls_core_studios', (t) => {
    t.dropColumn('added_by');
    t.dropColumn('message_id');
  });
  await knex.schema.alterTable('polls_studios', (t) => {
    t.dropColumn('origin');
    t.dropColumn('message_id');
    t.dropColumn('added_by');
  });
}
