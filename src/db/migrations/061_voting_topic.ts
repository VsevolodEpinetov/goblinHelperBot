import type { Knex } from 'knex';

/**
 * Migration 061 — порядок в теме голосований (features/polls/topic.ts).
 *
 * vote_topic_posts — посты с картинками из темы. Предложенные студии бот помнит только до
 * запуска и только по посту с подписью, а убирать после голосования надо весь альбом.
 * Колонки vote_rounds — что уже сделано: тема закрыта, объявление, открыта снова.
 */
export async function up(knex: Knex): Promise<void> {
  if (!(await knex.schema.hasTable('vote_topic_posts'))) {
    await knex.schema.createTable('vote_topic_posts', (t) => {
      t.integer('message_id').primary();
      t.string('album', 64);
      /** proposal — предложенная студия, core — превью ядра, пусто — снимок без подписи. */
      t.string('role', 16);
      t.timestamp('posted_at').notNullable();
    });
  }
  if (!(await knex.schema.hasColumn('vote_rounds', 'topic_closed_at'))) {
    await knex.schema.alterTable('vote_rounds', (t) => {
      t.timestamp('topic_closed_at');
      t.integer('notice_message_id');
      t.timestamp('reopened_at');
    });
  }
}

export async function down(knex: Knex): Promise<void> {
  await knex.schema.alterTable('vote_rounds', (t) => {
    t.dropColumn('topic_closed_at');
    t.dropColumn('notice_message_id');
    t.dropColumn('reopened_at');
  });
  await knex.schema.dropTableIfExists('vote_topic_posts');
}
