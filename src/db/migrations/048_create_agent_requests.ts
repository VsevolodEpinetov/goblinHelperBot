import type { Knex } from 'knex';

/**
 * Migration 048 — просьбы к агенту «перепроверь сейчас» из админки.
 *
 * Агент живёт на другой машине: слушатель там раз в минуту спрашивает, нет ли новых просьб,
 * и забирает их (taken_at). Зависшая просьба через полчаса снова считается свободной.
 */
export async function up(knex: Knex): Promise<void> {
  if (await knex.schema.hasTable('agent_requests')) return;
  await knex.schema.createTable('agent_requests', (t) => {
    t.increments('id').primary();
    t.string('kind', 16).notNullable();
    t.string('subject', 200).notNullable();
    t.string('label', 200).notNullable();
    t.bigInteger('requested_by');
    t.timestamp('requested_at').notNullable().defaultTo(knex.fn.now());
    t.timestamp('taken_at');
    t.timestamp('done_at');
    t.boolean('ok');
    t.string('note', 250);
    t.index(['kind', 'subject']);
    t.index(['done_at']);
  });
}

export async function down(knex: Knex): Promise<void> {
  await knex.schema.dropTableIfExists('agent_requests');
}
