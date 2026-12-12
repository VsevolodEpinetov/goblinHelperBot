import { mkdtempSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { describe, expect, it } from 'vitest';

import { configureSharing, readSharingSnapshot } from './sharing';

describe('sharing snapshot', () => {
  it('is absent until the pipeline puts the file', async () => {
    configureSharing(mkdtempSync(join(tmpdir(), 'sharing-')));
    expect(await readSharingSnapshot()).toBeNull();
  });

  it('is re-read when the pipeline replaces the file', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'sharing-'));
    const file = join(dir, 'sharing.json.gz');
    configureSharing(dir);
    writeFileSync(file, 'first');
    expect((await readSharingSnapshot())?.toString()).toBe('first');
    writeFileSync(file, 'second');
    utimesSync(file, new Date(), new Date(Date.now() + 5000));
    expect((await readSharingSnapshot())?.toString()).toBe('second');
  });
});
