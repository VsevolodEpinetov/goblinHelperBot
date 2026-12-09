import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { describe, expect, it } from 'vitest';

import { buildAssets } from './assets';

function publicDir(files: Record<string, string>): string {
  const dir = mkdtempSync(join(tmpdir(), 'assets-'));
  for (const [name, body] of Object.entries(files)) writeFileSync(join(dir, name), body);
  return dir;
}

const hashedName = (names: string[], file: string) => {
  const [base, ext] = file.split('.');
  return names.find((name) => name.startsWith(`${base}.`) && name.endsWith(`.${ext}`))!;
};

describe('buildAssets', () => {
  it('rewrites module imports to hashed names, dependencies first', () => {
    const dir = publicDir({
      'index.html':
        '<script type="module" src="/app.js"></script><link rel="stylesheet" href="/ops.css">',
      'app.js': "import { a } from './views.js';\nimport { b } from './ops.js';",
      'views.js': "import { b } from './ops.js';",
      'ops.js': 'export const b = 1;',
      'ops.css': 'body{}',
    });
    const table = buildAssets(dir);
    const names = [...table.hashed.keys()];
    const app = table.hashed.get(hashedName(names, 'app.js'))!.body.toString();
    const views = table.hashed.get(hashedName(names, 'views.js'))!.body.toString();
    expect(app).toContain(`'./${hashedName(names, 'views.js')}'`);
    expect(app).toContain(`'./${hashedName(names, 'ops.js')}'`);
    expect(views).toContain(`'./${hashedName(names, 'ops.js')}'`);
    const page = table.page.toString();
    expect(page).toContain(`/${hashedName(names, 'app.js')}`);
    expect(page).toContain(`/${hashedName(names, 'ops.css')}`);
  });

  it('changes the importer hash when only its dependency changed', () => {
    const before = buildAssets(
      publicDir({
        'index.html': '<script src="/app.js"></script>',
        'app.js': "import './ops.js';",
        'ops.js': '1',
      }),
    );
    const after = buildAssets(
      publicDir({
        'index.html': '<script src="/app.js"></script>',
        'app.js': "import './ops.js';",
        'ops.js': '2',
      }),
    );
    expect(hashedName([...before.hashed.keys()], 'app.js')).not.toBe(
      hashedName([...after.hashed.keys()], 'app.js'),
    );
  });
});
