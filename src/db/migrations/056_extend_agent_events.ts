import type { Knex } from 'knex';

/**
 * Migration 056 — подробный журнал агента и снимок состояния его машины.
 *
 * В журнал добавлены имя файла или работы (label) и полный текст ошибки (detail). Снимок
 * присылает отдельный сторож раз в пару минут: когда машина включилась, какие процессы и
 * задачи живы. Замолчал сторож — значит, машина выключена или без связи.
 */
export async function up(knex: Knex): Promise<void> {
  if (!(await knex.schema.hasColumn('agent_events', 'label'))) {
    await knex.schema.alterTable('agent_events', (t) => {
      t.string('label', 200);
      t.text('detail');
      t.index(['period', 'studio', 'at']);
    });
  }
  if (!(await knex.schema.hasTable('agent_state'))) {
    await knex.schema.createTable('agent_state', (t) => {
      t.string('host', 64).primary();
      t.timestamp('at').notNullable();
      t.jsonb('state').notNullable();
    });
  }
}

export async function down(knex: Knex): Promise<void> {
  await knex.schema.dropTableIfExists('agent_state');
  if (await knex.schema.hasColumn('agent_events', 'label')) {
    await knex.schema.alterTable('agent_events', (t) => {
      t.dropIndex(['period', 'studio', 'at']);
      t.dropColumn('label');
      t.dropColumn('detail');
    });
  }
}
