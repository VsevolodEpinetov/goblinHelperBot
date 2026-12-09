import type { Knex } from 'knex';

/**
 * Migration 028 — автопилот логова.
 *
 * Таблицы конвейера, который ведёт канал и группу без владельца:
 *   - `autopilot_sources`  — внешние источники поводов (каналы, RSS)
 *   - `autopilot_finds`    — что нашёл scout, с вердиктом мозга
 *   - `autopilot_posts`    — очередь постов: черновик → превью → публикация
 *   - `autopilot_outcomes` — замер через сутки после публикации
 *   - `autopilot_events`   — аудит: решения, отказы по лимитам, расход токенов
 *   - `autopilot_state`    — рантайм-переключатели и счётчики (глушилки)
 *   - `owner_feedback`     — правки владельца, подмешиваются в промпт
 *   - `persona_memory`     — устойчивые факты о персоне, чтобы не противоречить себе
 *
 * Всё идемпотентно через `hasTable`: миграция безопасно доезжает на базе,
 * где часть таблиц уже создана вручную.
 */
export async function up(knex: Knex): Promise<void> {
  const create = async (
    name: string,
    build: (t: Knex.CreateTableBuilder) => void,
  ): Promise<void> => {
    if (await knex.schema.hasTable(name)) return;
    await knex.schema.createTable(name, build);
  };

  await create('autopilot_sources', (t) => {
    t.increments('id').primary();
    t.string('kind').notNullable(); // tg_channel | rss
    t.string('ref').notNullable(); // @username или URL
    t.string('title');
    t.boolean('enabled').notNullable().defaultTo(true);
    t.timestamp('last_seen_at');
    t.timestamps(true, true);
    t.unique(['kind', 'ref']);
  });

  await create('autopilot_finds', (t) => {
    t.increments('id').primary();
    t.integer('source_id').references('id').inTable('autopilot_sources').onDelete('CASCADE');
    t.string('external_id').notNullable(); // id поста в источнике
    t.jsonb('raw').notNullable().defaultTo('{}');
    t.string('verdict'); // pending | relevant | rejected
    t.integer('score');
    t.text('angle');
    t.integer('used_post_id');
    t.timestamps(true, true);
    // Против повторной обработки одного и того же поста источника.
    t.unique(['source_id', 'external_id']);
  });

  await create('autopilot_posts', (t) => {
    t.increments('id').primary();
    t.string('surface').notNullable(); // channel | group
    t.string('kind').notNullable(); // catch | guide | lore | poll | digest | announcement
    t.string('pillar');
    // draft → previewed → scheduled → posted, либо killed на любом шаге
    t.string('status').notNullable().defaultTo('draft');
    t.bigInteger('chat_id');
    t.integer('topic_id');
    t.text('body').notNullable();
    t.jsonb('meta').notNullable().defaultTo('{}');
    t.string('image_ref');
    t.timestamp('scheduled_for').notNullable();
    t.timestamp('preview_sent_at');
    t.timestamp('recheck_at');
    t.string('recheck_verdict');
    t.text('recheck_reason');
    t.bigInteger('posted_message_id');
    t.timestamp('posted_at');
    t.integer('find_id');
    t.timestamps(true, true);
    t.index(['status', 'scheduled_for']);
  });

  await create('autopilot_outcomes', (t) => {
    t.increments('id').primary();
    t.integer('post_id')
      .notNullable()
      .references('id')
      .inTable('autopilot_posts')
      .onDelete('CASCADE');
    t.integer('reactions').notNullable().defaultTo(0);
    t.integer('replies').notNullable().defaultTo(0);
    t.integer('views');
    t.integer('forwards');
    t.jsonb('detail').notNullable().defaultTo('{}');
    t.timestamp('measured_at').notNullable().defaultTo(knex.fn.now());
    t.unique(['post_id']);
  });

  await create('autopilot_events', (t) => {
    t.increments('id').primary();
    t.string('kind').notNullable(); // decision | guard_block | error | spend | publish
    t.string('surface');
    t.integer('post_id');
    t.text('summary');
    t.jsonb('detail').notNullable().defaultTo('{}');
    // numeric без ограничения точности: это накопительный учёт расхода, и
    // фиксированное numeric(10,6) упёрлось бы в потолок 9999.999999.
    t.specificType('cost_usd', 'numeric');
    t.timestamp('created_at').notNullable().defaultTo(knex.fn.now());
    t.index(['kind', 'created_at']);
  });

  await create('autopilot_state', (t) => {
    t.string('key').primary();
    t.jsonb('value').notNullable().defaultTo('{}');
    t.timestamp('updated_at').notNullable().defaultTo(knex.fn.now());
  });

  await create('owner_feedback', (t) => {
    t.increments('id').primary();
    t.integer('post_id');
    t.string('verdict').notNullable(); // rewrite | kill | reschedule
    t.text('comment');
    t.timestamp('created_at').notNullable().defaultTo(knex.fn.now());
  });

  // Лёгкий лог сообщений главного чата. Нужен и пересмотру перед публикацией
  // («что сейчас в чате»), и персоне («контекст треда»). Хранится недолго:
  // это рабочая память, а не архив — архив уже есть в выгрузке.
  await create('chat_log', (t) => {
    t.bigIncrements('id').primary();
    t.bigInteger('chat_id').notNullable();
    t.bigInteger('message_id').notNullable();
    t.integer('topic_id');
    t.bigInteger('from_id');
    t.string('from_name');
    t.text('text');
    t.bigInteger('reply_to_message_id');
    t.timestamp('sent_at').notNullable();
    t.unique(['chat_id', 'message_id']);
    t.index(['chat_id', 'sent_at']);
  });

  await create('persona_memory', (t) => {
    t.increments('id').primary();
    t.string('topic').notNullable();
    t.text('fact').notNullable();
    t.integer('weight').notNullable().defaultTo(1);
    t.timestamp('last_used_at');
    t.timestamps(true, true);
    t.unique(['topic', 'fact']);
  });
}

export async function down(knex: Knex): Promise<void> {
  for (const name of [
    'persona_memory',
    'chat_log',
    'owner_feedback',
    'autopilot_state',
    'autopilot_events',
    'autopilot_outcomes',
    'autopilot_posts',
    'autopilot_finds',
    'autopilot_sources',
  ]) {
    await knex.schema.dropTableIfExists(name);
  }
}
