import { describe, expect, it } from 'vitest';

import { otherSpellings, studioKey } from './studio-key';

describe('ключ студии', () => {
  it('сводит написания из прошлых итогов', () => {
    expect(studioKey('Comet Lord Miniatures')).toBe(studioKey('Comet Lord'));
    expect(studioKey('RNEStudio Tribes')).toBe(studioKey('RN Estudio Tribes'));
    expect(studioKey('Clay Cyanide Miniatures')).toBe(studioKey('Clay Cyanide'));
    expect(studioKey('BadRollGames')).toBe(studioKey('Bad Roll Games'));
    expect(studioKey('BROKEN SWORD MINIATURES')).toBe(studioKey('Broken Sword'));
  });

  it('кириллица, похожая на латиницу, не мешает', () => {
    expect(studioKey('Мiniatureland')).toBe(studioKey('MiniatureLand'));
  });

  it('не съедает имя целиком', () => {
    expect(studioKey('Games')).toBe('games');
    expect(studioKey('Mini Monster Mayhem')).toBe('minimonstermayhem');
  });

  it('разные студии остаются разными', () => {
    expect(studioKey('Sin’s Miniatures')).not.toBe(studioKey('SolGood Creations'));
    expect(studioKey('Papsikels SciFi')).not.toBe(studioKey('Papsikels Cyberpunk'));
  });

  it('сокращение и полное имя — одна студия, соседи отдельно', () => {
    for (const name of ['DTL', 'The DTL', 'The Dragon Trapper’s Lodge']) {
      expect(studioKey(name)).toBe(studioKey('Dragon Trappers Lodge'));
    }
    expect(studioKey('Vermilion')).toBe(studioKey('Vermillion Miniatures'));
    expect(studioKey('Dungeon Dog Props')).not.toBe(studioKey('Dungeon Dog'));
    expect(studioKey('Mammoth Factory Props')).not.toBe(studioKey('Mammoth Factory'));
    expect(otherSpellings('The DTL')).toContain('Dragon Trappers Lodge');
    expect(otherSpellings('Dungeon Dog')).toEqual([]);
  });
});
