import type { Message } from 'telegraf/types';
import { describe, expect, it } from 'vitest';

import { byFileName, ImportCommandError, itemFromMessage, parseImportCommand } from './import';

const card = {
  name: 'Trench Druzhina',
  creator: 'Fellowship Games',
  link: 'https://www.kickstarter.com/projects/fellowship/trench-druzhina',
  cost: 270,
  files: 3,
  photos: 1,
};

describe('parseImportCommand', () => {
  it('ignores ordinary text', () => {
    expect(parseImportCommand('/start')).toBeNull();
    expect(parseImportCommand('#ksimportant')).toBeNull();
  });

  it('parses begin', () => {
    expect(parseImportCommand('#ksimport begin gb:-1004402384048')).toEqual({
      kind: 'begin',
      key: 'gb:-1004402384048',
    });
  });

  it('parses commit with defaults for optional fields', () => {
    const command = parseImportCommand(`#ksimport commit gb:1\n${JSON.stringify(card)}`);
    expect(command).toEqual({
      kind: 'commit',
      key: 'gb:1',
      card: { ...card, pledgeName: null, pledgeCost: null, source: null },
    });
  });

  it('rejects a commit without JSON', () => {
    expect(() => parseImportCommand('#ksimport commit gb:1')).toThrow(ImportCommandError);
    expect(() => parseImportCommand('#ksimport commit gb:1\n{oops')).toThrow('not JSON');
  });

  it('names the invalid card fields', () => {
    const bad = { ...card, cost: 0, files: 0 };
    expect(() => parseImportCommand(`#ksimport commit gb:1\n${JSON.stringify(bad)}`)).toThrow(
      'bad card: cost,files',
    );
  });

  it('rejects keys with spaces or unknown verbs', () => {
    expect(() => parseImportCommand('#ksimport begin two words')).toThrow(ImportCommandError);
    expect(() => parseImportCommand('#ksimport drop gb:1')).toThrow(ImportCommandError);
  });
});

describe('itemFromMessage', () => {
  it('takes a document as is', () => {
    const message = {
      message_id: 5,
      document: { file_id: 'F', file_unique_id: 'U', file_name: 'a.7z', file_size: 10 },
    } as unknown as Message;
    expect(itemFromMessage(message)).toEqual({
      kind: 'document',
      fileId: 'F',
      fileUniqueId: 'U',
      fileName: 'a.7z',
      fileSize: 10,
    });
  });

  it('takes the largest photo size', () => {
    const message = {
      message_id: 6,
      photo: [
        { file_id: 'small', file_unique_id: 's', width: 90, height: 90 },
        { file_id: 'big', file_unique_id: 'b', width: 1280, height: 720, file_size: 99 },
      ],
    } as unknown as Message;
    expect(itemFromMessage(message)?.fileId).toBe('big');
  });

  it('skips other messages', () => {
    expect(itemFromMessage({ message_id: 7, text: 'hi' } as unknown as Message)).toBeNull();
  });
});

describe('byFileName', () => {
  it('puts archive parts in numeric order', () => {
    const names = [
      'Kit.7z.010',
      'Kit.7z.002',
      'Kit.7z.001',
      'Addon.zip',
      'Kit.part10.rar',
      'Kit.part9.rar',
    ];
    expect([...names].sort(byFileName)).toEqual([
      'Addon.zip',
      'Kit.7z.001',
      'Kit.7z.002',
      'Kit.7z.010',
      'Kit.part9.rar',
      'Kit.part10.rar',
    ]);
  });
});
