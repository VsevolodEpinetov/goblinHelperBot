import { describe, expect, it, vi } from 'vitest';

vi.mock('../../db/client', () => ({ db: {} }));

import { proposalName } from './thread';

const place = { chatId: '-1001812007776', topicId: 15045 };
const post = {
  chatId: -1001812007776,
  threadId: 15045,
  messageId: 290475,
  caption: 'Artel W',
  hasMedia: true,
};

describe('пост по шаблону в теме голосований', () => {
  it('картинка с подписью — предложение студии', () => {
    expect(proposalName({ post, place })).toBe('Artel W');
  });

  it('имя — первая строка подписи, ссылки и цены пропускаются', () => {
    expect(
      proposalName({
        post: { ...post, caption: 'https://example.com\n$15\nComet Lord\nкрутые' },
        place,
      }),
    ).toBe('Comet Lord');
  });

  it('снимок альбома без подписи не в счёт', () => {
    expect(proposalName({ post: { ...post, caption: undefined }, place })).toBeUndefined();
  });

  it('текст без картинки — не шаблон (разделитель «Превью ядра»)', () => {
    expect(
      proposalName({
        post: { ...post, hasMedia: false, caption: 'Превью ядра голосования' },
        place,
      }),
    ).toBeUndefined();
  });

  it('другая тема или чат не в счёт', () => {
    expect(proposalName({ post: { ...post, threadId: 1 }, place })).toBeUndefined();
    expect(proposalName({ post: { ...post, chatId: -100 }, place })).toBeUndefined();
  });

  it('без настроенной темы ничего не собираем', () => {
    expect(proposalName({ post, place: { chatId: place.chatId } })).toBeUndefined();
  });
});
