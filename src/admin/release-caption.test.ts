import { describe, expect, it } from 'vitest';

import { rewriteCaption } from './release-caption';

describe('rewriteCaption', () => {
  it('renames the studio and keeps the month and tags', () => {
    const result = rewriteCaption({
      text: 'CobraMode (Сентябрь 2026)\nMonth 80\n#fantasy',
      oldStudio: 'CobraMode',
      newStudio: 'Cobra Mode',
      oldPack: 'Month 80',
      newPack: 'Month 80',
    });
    expect(result.text).toBe('Cobra Mode (Сентябрь 2026)\nMonth 80\n#fantasy');
    expect(result.entities).toEqual([
      { type: 'bold', offset: 0, length: 10 },
      { type: 'italic', offset: 27, length: 8 },
    ]);
  });

  it('inserts a pack line when the release had no name', () => {
    const result = rewriteCaption({
      text: 'Great Grimoire (Август 2026)\n#fantasy',
      oldStudio: 'Great Grimoire',
      newStudio: 'Great Grimoire',
      oldPack: null,
      newPack: 'Wild Hunt',
    });
    expect(result.text).toBe('Great Grimoire (Август 2026)\nWild Hunt\n#fantasy');
    expect(result.entities[1]).toEqual({ type: 'italic', offset: 29, length: 9 });
  });

  it('drops the pack line when the name is cleared', () => {
    const result = rewriteCaption({
      text: 'Nerikson (Ноябрь 2026)\nOld Pack\n#scifi',
      oldStudio: 'Nerikson',
      newStudio: 'Nerikson',
      oldPack: 'Old Pack',
      newPack: null,
    });
    expect(result.text).toBe('Nerikson (Ноябрь 2026)\n#scifi');
    expect(result.entities).toHaveLength(1);
  });

  it('finds the studio line below an age mark and matches it case-insensitively', () => {
    const result = rewriteCaption({
      text: '🔞\nprimalcollectibles (Сентябрь 2026)\nLEGEND',
      oldStudio: 'PrimalCollectibles',
      newStudio: 'Primal Collectibles',
      oldPack: 'LEGEND',
      newPack: 'Legend',
    });
    expect(result.text).toBe('🔞\nPrimal Collectibles (Сентябрь 2026)\nLegend');
    expect(result.entities[0]).toEqual({ type: 'bold', offset: 3, length: 19 });
  });
});
