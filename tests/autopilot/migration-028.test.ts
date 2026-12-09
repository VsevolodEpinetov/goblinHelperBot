import { newDb } from 'pg-mem';
import { beforeAll, describe, expect, it } from 'vitest';

import { up } from '../../src/db/migrations/028_create_autopilot_tables';

/**
 * Миграция 028 прогоняется на настоящем движке Postgres в памяти (pg-mem).
 *
 * Интеграционные тесты репозитория требуют живой базы, которой на машине
 * разработчика может не быть, и тогда схема остаётся непроверенной до первого
 * деплоя. Здесь схема создаётся по-настоящему: если миграция синтаксически
 * сломана или таблицы называются не так, как их зовёт `repo.ts`, тест упадёт
 * без всякого Postgres.
 */

const TABLES = [
  'autopilot_sources',
  'autopilot_finds',
  'autopilot_posts',
  'autopilot_outcomes',
  'autopilot_events',
  'autopilot_state',
  'owner_feedback',
  'chat_log',
  'persona_memory',
];

describe('миграция 028 — таблицы автопилота', () => {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  let knex: any;

  beforeAll(async () => {
    const mem = newDb();
    knex = mem.adapters.createKnex(0, {});
    await up(knex);
  });

  it('создаёт все девять таблиц конвейера', async () => {
    for (const table of TABLES) {
      expect(await knex.schema.hasTable(table), `нет таблицы ${table}`).toBe(true);
    }
  });

  it('идемпотентна: повторный прогон не падает', async () => {
    await expect(up(knex)).resolves.toBeUndefined();
  });

  it('очередь постов принимает запись и отдаёт её обратно', async () => {
    await knex('autopilot_posts').insert({
      surface: 'group',
      kind: 'question',
      status: 'draft',
      body: 'а вы на чём поддержки режете',
      scheduled_for: new Date('2026-09-09T09:00:00Z'),
    });
    const rows = await knex('autopilot_posts').select('*');
    expect(rows).toHaveLength(1);
    expect(rows[0].surface).toBe('group');
    expect(rows[0].status).toBe('draft');
  });

  it('находки защищены от дублей уникальным индексом', async () => {
    await knex('autopilot_sources').insert({ kind: 'tg_channel', ref: '@studio' });
    const source = await knex('autopilot_sources').where({ ref: '@studio' }).first();

    await knex('autopilot_finds').insert({
      source_id: source.id,
      external_id: '777',
      verdict: 'pending',
    });
    // Повтор того же поста источника не должен создавать вторую находку:
    // без этого разведка при каждом проходе плодила бы одни и те же черновики.
    await knex('autopilot_finds')
      .insert({ source_id: source.id, external_id: '777', verdict: 'pending' })
      .onConflict(['source_id', 'external_id'])
      .ignore();

    const rows = await knex('autopilot_finds').where({ external_id: '777' });
    expect(rows).toHaveLength(1);
  });

  it('лог чата защищён от дублей по паре чат+сообщение', async () => {
    const row = {
      chat_id: -1001,
      message_id: 42,
      text: 'привет',
      sent_at: new Date('2026-09-08T10:00:00Z'),
    };
    await knex('chat_log').insert(row);
    await knex('chat_log').insert(row).onConflict(['chat_id', 'message_id']).ignore();
    const rows = await knex('chat_log').where({ message_id: 42 });
    expect(rows).toHaveLength(1);
  });
});
