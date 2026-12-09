import type { Knex } from 'knex';

/**
 * Migration 031 — облик гоблина в мини-апке.
 *
 *   - `user_look`    — выбранная рамка и печати на витрине. NULL = «по умолчанию»:
 *                      рамка текущей ступени, все заработанные печати (до трёх).
 *   - `user_avatars` — копия фото профиля из телеграма на нашем сервере. Телеграм
 *                      не отдаёт чужим ссылку на фото без токена бота, поэтому файл
 *                      держим у себя и раз в несколько дней перепроверяем.
 */
export async function up(knex: Knex): Promise<void> {
  if (!(await knex.schema.hasTable('user_look'))) {
    await knex.schema.createTable('user_look', (t) => {
      t.bigInteger('user_id').primary();
      t.string('frame', 32);
      t.jsonb('badges');
      t.timestamps(true, true);
    });
  }

  if (!(await knex.schema.hasTable('user_avatars'))) {
    await knex.schema.createTable('user_avatars', (t) => {
      t.bigInteger('user_id').primary();
      // NULL — фото нет или оно скрыто настройками приватности.
      t.string('image', 32);
      t.timestamp('checked_at').notNullable().defaultTo(knex.fn.now());
    });
  }
}

export async function down(knex: Knex): Promise<void> {
  await knex.schema.dropTableIfExists('user_avatars');
  await knex.schema.dropTableIfExists('user_look');
}
