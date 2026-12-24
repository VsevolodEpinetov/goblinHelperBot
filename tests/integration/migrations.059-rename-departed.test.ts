import type { Knex } from 'knex';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { setupTestDb } from './setup';

describe('migration 059 — departed становится former', () => {
  let db: Knex;
  let cleanup: () => Promise<void>;

  beforeEach(async () => {
    ({ db, cleanup } = await setupTestDb());
  });

  afterEach(async () => {
    await cleanup();
  });

  it('роль ушедшего переименована, человек её сохранил', async () => {
    await db.migrate.up({ name: '058_create_dues.ts' });
    await db('users').insert({ id: 1, first_name: 'Гоблин' });
    await db('user_roles').insert({ user_id: 1, role: 'departed' });

    await db.migrate.up({ name: '059_rename_departed_role.ts' });

    expect(await db('user_roles').where('user_id', 1).pluck('role')).toEqual(['former']);
  });
});
