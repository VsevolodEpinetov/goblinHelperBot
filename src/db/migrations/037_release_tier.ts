import type { Knex } from 'knex';

/**
 * Migration 037 — релиз знает, в каком уровне месяца он лежит.
 *
 *   - `releases.tier`            — младший уровень, которому релиз доступен:
 *                                  `regular` лежит в обычном канале (его видят оба уровня),
 *                                  `plus` — только в расширенной группе.
 *   - `releases.plus_chat_id`,
 *     `releases.plus_message_id` — пост в расширенной группе. `chat_id` и `message_id`
 *                                  остаются постом обычного канала.
 */
export async function up(knex: Knex): Promise<void> {
  if (!(await knex.schema.hasColumn('releases', 'tier'))) {
    await knex.schema.alterTable('releases', (t) => {
      t.string('tier', 8).notNullable().defaultTo('regular');
      t.string('plus_chat_id');
      t.string('plus_message_id');
    });
  }
}

export async function down(knex: Knex): Promise<void> {
  if (await knex.schema.hasColumn('releases', 'tier')) {
    await knex.schema.alterTable('releases', (t) => {
      t.dropColumn('tier');
      t.dropColumn('plus_chat_id');
      t.dropColumn('plus_message_id');
    });
  }
}
