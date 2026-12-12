import type { Knex } from 'knex';

/**
 * Migration 035 — кадры релиза, из которых совет выбирает обложку в админке.
 *
 *   - `release_frames` — те же кандидаты, что бот превью показывает листом с
 *     номерами: общие промо релиза, основной кадр каждой модели и запасные
 *     ракурсы. В Логове не показываются: там по одному превью на модель.
 */
export async function up(knex: Knex): Promise<void> {
  if (!(await knex.schema.hasTable('release_frames'))) {
    await knex.schema.createTable('release_frames', (t) => {
      t.increments('id').primary();
      t.integer('release_id')
        .notNullable()
        .references('id')
        .inTable('releases')
        .onDelete('CASCADE');
      t.string('image').notNullable();
      t.integer('ord').notNullable().defaultTo(0);
      t.index(['release_id', 'ord']);
    });
  }
}

export async function down(knex: Knex): Promise<void> {
  await knex.schema.dropTableIfExists('release_frames');
}
