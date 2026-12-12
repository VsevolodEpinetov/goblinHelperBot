import type { Knex } from 'knex';

/**
 * Migration 034 — обложку релиза можно заменить из админки.
 *
 *   - `releases.cover_manual`     — обложку поставил совет: пайплайн заливки при
 *                                   повторной записи релиза её не перезаписывает.
 *   - `releases.cover_post_stale` — в Логове обложка новая, а пост в канале
 *                                   заменить не удалось: админка предлагает повторить.
 */
export async function up(knex: Knex): Promise<void> {
  if (!(await knex.schema.hasColumn('releases', 'cover_manual'))) {
    await knex.schema.alterTable('releases', (t) => {
      t.boolean('cover_manual').notNullable().defaultTo(false);
      t.boolean('cover_post_stale').notNullable().defaultTo(false);
    });
  }
}

export async function down(knex: Knex): Promise<void> {
  if (await knex.schema.hasColumn('releases', 'cover_manual')) {
    await knex.schema.alterTable('releases', (t) => {
      t.dropColumn('cover_manual');
      t.dropColumn('cover_post_stale');
    });
  }
}
