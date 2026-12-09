import { describe, expect, it } from 'vitest';

import { councilAlert, messageLink, spamReason } from '../../src/features/autopilot/moderation';

/**
 * Эвристика спама намеренно узкая: в закрытом платном клубе обиженный живой
 * новичок дороже пропущенного спама. Поэтому тесты на «не срабатывает» здесь
 * важнее тестов на «срабатывает».
 */
describe('спам-фильтр первых сообщений', () => {
  it('ловит внешнюю ссылку', () => {
    expect(spamReason('заходи https://t.me/joinchat/xxx', false)).toMatch(/ссылка/);
  });

  it('ловит приглашение через @юзернейм', () => {
    expect(spamReason('пиши @cryptoguru2026', false)).toMatch(/ссылка|приглашение/);
  });

  it('ловит пересылку', () => {
    expect(spamReason('смотрите что нашёл', true)).toMatch(/пересылка/);
  });

  it('ловит классическую спам-лексику', () => {
    expect(spamReason('заработок от 5000 в день, инвестиции', false)).toMatch(/лексика/);
  });

  it('не трогает обычную реплику новичка', () => {
    expect(spamReason('всем привет, печатаю на сатурне, играю в сигмар', false)).toBeNull();
    expect(spamReason('а какая смола лучше для тонких деталей?', false)).toBeNull();
    expect(spamReason('спасибо!', false)).toBeNull();
  });

  it('не считает спамом ссылку внутрь самой группы', () => {
    // t.me/c/... — ссылка на сообщение закрытого чата, ей тут самое место.
    expect(spamReason('вот тут обсуждали t.me/c/1234567/890', false)).toBeNull();
  });

  it('не срабатывает на коротких упоминаниях вроде @шеф', () => {
    expect(spamReason('@shef привет', false)).toBeNull();
  });
});

describe('ссылка на сообщение логова', () => {
  it('срезает -100 у id супергруппы', () => {
    expect(messageLink('-1001234567890', 42)).toBe('https://t.me/c/1234567890/42');
  });

  it('подставляет тему, когда сообщение в ветке форума', () => {
    expect(messageLink(-1001234567890, 42, 7)).toBe('https://t.me/c/1234567890/7/42');
  });
});

describe('доклад совету', () => {
  const alert = (): string =>
    councilAlert('@newbie', 'ссылка в первых сообщениях', 'купи <дёшево>', 'https://t.me/c/1/2');

  it('не обещает удаления: сообщение остаётся в чате', () => {
    expect(alert()).toMatch(/не трогал/);
    expect(alert()).not.toMatch(/снял|удалил/i);
  });

  it('даёт ссылку, по которой старейшина откроет сообщение', () => {
    expect(alert()).toContain('<a href="https://t.me/c/1/2">');
  });

  it('экранирует цитату, иначе HTML-разметка рвёт доклад', () => {
    expect(alert()).toContain('купи &lt;дёшево&gt;');
  });
});
