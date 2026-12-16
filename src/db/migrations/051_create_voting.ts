import type { Knex } from 'knex';

/**
 * Migration 051 — голосования за студии месяца и план месяца.
 *
 * План месяца раньше жил листом Google-таблицы «БГ»: победителей голосования туда
 * переносили руками, агент читал лист. Теперь голосование, его итоги и план — в базе.
 *   vote_rounds  — голосование за месяц: черновик → идёт → подсчёт → утверждено;
 *   vote_polls   — телеграм-опросы голосования (их несколько: в опросе до 10 вариантов);
 *   vote_answers — голоса: последний ответ участника в каждом опросе;
 *   month_plan   — студии месяца с ответственным и статусом заливки.
 */
export async function up(knex: Knex): Promise<void> {
  if (!(await knex.schema.hasTable('vote_rounds'))) {
    await knex.schema.createTable('vote_rounds', (t) => {
      t.increments('id').primary();
      t.string('period', 7).notNullable().unique();
      t.string('status', 16).notNullable().defaultTo('open');
      /** Участников общего чата на момент закрытия: от них считается число победителей. */
      t.integer('members');
      t.bigInteger('chat_id');
      t.integer('topic_id');
      t.bigInteger('opened_by');
      t.timestamp('opened_at').notNullable().defaultTo(knex.fn.now());
      t.timestamp('closed_at');
      t.bigInteger('approved_by');
      t.timestamp('approved_at');
    });
  }
  if (!(await knex.schema.hasTable('vote_polls'))) {
    await knex.schema.createTable('vote_polls', (t) => {
      t.increments('id').primary();
      t.integer('round_id')
        .notNullable()
        .references('id')
        .inTable('vote_rounds')
        .onDelete('CASCADE');
      t.integer('part').notNullable();
      t.bigInteger('chat_id').notNullable();
      t.integer('message_id').notNullable();
      t.string('poll_id', 64).notNullable().unique();
      /** Варианты опроса по порядку; «Пустой вариант» тоже здесь, его просто не считаем. */
      t.jsonb('options').notNullable();
      t.index(['round_id']);
    });
  }
  if (!(await knex.schema.hasTable('vote_answers'))) {
    await knex.schema.createTable('vote_answers', (t) => {
      t.string('poll_id', 64).notNullable();
      t.bigInteger('user_id').notNullable();
      /** Индексы выбранных вариантов; пустой массив — участник отозвал голос. */
      t.jsonb('option_ids').notNullable();
      t.timestamp('answered_at').notNullable().defaultTo(knex.fn.now());
      t.primary(['poll_id', 'user_id']);
    });
  }
  if (!(await knex.schema.hasTable('month_plan'))) {
    await knex.schema.createTable('month_plan', (t) => {
      t.increments('id').primary();
      t.string('period', 7).notNullable();
      t.string('studio', 255).notNullable();
      /** vote — победитель голосования, manual — добавлен руками, sheet — перенесён из таблицы. */
      t.string('origin', 16).notNullable();
      t.string('responsible', 100).notNullable().defaultTo('Claude');
      /** planned / waiting / available / uploaded / flawed / missing — см. admin/month-plan.ts. */
      t.string('status', 16).notNullable().defaultTo('planned');
      t.integer('votes');
      t.string('note', 500);
      t.timestamp('created_at').notNullable().defaultTo(knex.fn.now());
      t.timestamp('updated_at').notNullable().defaultTo(knex.fn.now());
      t.unique(['period', 'studio']);
      t.index(['period']);
    });
  }
}

export async function down(knex: Knex): Promise<void> {
  await knex.schema.dropTableIfExists('month_plan');
  await knex.schema.dropTableIfExists('vote_answers');
  await knex.schema.dropTableIfExists('vote_polls');
  await knex.schema.dropTableIfExists('vote_rounds');
}
