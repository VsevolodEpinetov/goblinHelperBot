import type { Knex } from 'knex';

import { up as createCollections } from './038_create_collections';

/**
 * Migration 039 — на проде от прежней версии бота осталась таблица `collections (id, name, link)`
 * со своими спутниками (`collectionPhotos`, `collectionFiles`, `userCollections`); код ими не
 * пользуется. Из-за неё 038 не создала свою `collections` и привязала `collection_items`
 * и `collection_fills` к старой. Старую отодвигаем под имя `collections_legacy` (связи спутников
 * переезжают вместе с ней) и создаём всё заново. Где 038 отработала как надо, миграция ничего не делает.
 */
export async function up(knex: Knex): Promise<void> {
  if (!(await knex.schema.hasTable('collections'))) return;
  if (await knex.schema.hasColumn('collections', 'studio')) return;
  await knex.schema.dropTableIfExists('collection_fills');
  await knex.schema.dropTableIfExists('collection_items');
  await knex.raw('ALTER TABLE collections RENAME TO collections_legacy');
  await knex.raw('ALTER INDEX IF EXISTS collections_pkey RENAME TO collections_legacy_pkey');
  await knex.raw('ALTER SEQUENCE IF EXISTS collections_id_seq RENAME TO collections_legacy_id_seq');
  await createCollections(knex);
}

export async function down(): Promise<void> {
  // Обратно не двигаем: старая таблица никому не нужна под прежним именем.
}
