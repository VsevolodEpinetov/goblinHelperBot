import { describe, expect, it, vi } from 'vitest';

vi.mock('../core/bot', () => ({ bot: { telegram: {} } }));
vi.mock('../core/observability', () => ({ logger: { warn: vi.fn() } }));
vi.mock('../features/audit', () => ({ recordAudit: vi.fn() }));
vi.mock('../db/client', () => ({ db: vi.fn() }));

import { collectionRefusalReason } from './release-cover';

describe('collectionRefusalReason', () => {
  it('объясняет, что бота нет в канале коллекции, а не в личке', () => {
    const reason = collectionRefusalReason(new Error('400: Bad Request: chat not found'));
    expect(reason).toContain('бота нет в этом канале');
    expect(reason).not.toContain('личку');
  });

  it('остальные отказы объясняет как раньше', () => {
    expect(collectionRefusalReason(new Error("400: Bad Request: message can't be edited"))).toBe(
      'боту не выдано право редактировать посты в этом канале',
    );
  });
});
