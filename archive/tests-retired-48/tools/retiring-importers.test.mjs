/**
 * The retiring-importers check: imports followed through a package barrel to
 * the file that defines the name, dynamic imports and worker URLs counted,
 * a staying importer off the cut list reported, a later group's importer of
 * an earlier group's file put on the earlier cut list, and a stale cut entry
 * reported, over a small git workspace on disk.
 */

import { afterEach, describe, it, expect } from 'vitest';
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { RETIRING_FILE, checkRetiring, moduleFacts } from './retiring-importers.mjs';

const roots = [];
afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

function workspace(files) {
  const root = mkdtempSync(join(tmpdir(), 'tl-retiring-'));
  roots.push(root);
  for (const [path, text] of Object.entries(files)) {
    mkdirSync(join(root, path, '..'), { recursive: true });
    writeFileSync(join(root, path), typeof text === 'string' ? text : JSON.stringify(text));
  }
  execFileSync('git', ['init', '-q'], { cwd: root });
  execFileSync('git', ['add', '-A'], { cwd: root });
  return root;
}

const PKG = {
  'packages/a/package.json': { name: '@x/a', exports: { '.': './src/index.ts' } },
  'packages/a/src/index.ts': "export * from './old';\nexport { kept } from './kept';\n",
  'packages/a/src/old.ts': 'export const OLD_LIMIT = 4;\nexport function oldThing(): number { return 1; }\n',
  'packages/a/src/later.ts': "import { oldThing } from './old';\nexport const later = oldThing();\n",
  'packages/a/src/kept.ts': 'export const kept = 1;\n',
  'packages/b/package.json': { name: '@x/b', exports: { '.': './src/index.ts' } },
  'packages/b/src/index.ts': "import { kept, OLD_LIMIT } from '@x/a';\nexport const both = kept + OLD_LIMIT;\n",
};
const groups = { first: { item: '1', files: ['packages/a/src/old.ts'], tests: [] }, second: { item: '2', files: ['packages/a/src/later.ts'], tests: [] } };

describe('retiring importers', () => {
  it('follows a name through the barrel to the retiring file that defines it', () => {
    const root = workspace({ ...PKG, [RETIRING_FILE]: { groups, cuts: { first: ['packages/a/src/index.ts', 'packages/a/src/later.ts'] } } });
    const res = checkRetiring(root);
    expect(res.outside.map((e) => [e.from, e.to, e.names])).toEqual([['packages/b/src/index.ts', 'packages/a/src/old.ts', ['OLD_LIMIT']]]);
    expect(res.missing).toEqual([]);
  });

  it('is clean once the importer is on its group cut list, and reports a stale entry', () => {
    const root = workspace({ ...PKG, [RETIRING_FILE]: { groups, cuts: { first: ['packages/a/src/index.ts', 'packages/a/src/later.ts', 'packages/b/src/index.ts'], second: ['packages/a/src/kept.ts'] } } });
    const res = checkRetiring(root);
    expect(res.outside).toEqual([]);
    expect(res.stale).toEqual([{ group: 'second', file: 'packages/a/src/kept.ts' }]);
  });

  it('puts a later group importing an earlier group on the earlier cut list', () => {
    const root = workspace({ ...PKG, [RETIRING_FILE]: { groups, cuts: { first: ['packages/a/src/index.ts', 'packages/b/src/index.ts'] } } });
    expect(checkRetiring(root).outside.map((e) => e.from)).toEqual(['packages/a/src/later.ts']);
  });

  it('counts dynamic imports, worker URLs, vi.mock paths and build paths', () => {
    const f = moduleFacts("const m = await import('./x');\nnew Worker(new URL('./w.ts', import.meta.url));\nvi.mock('./y');\nconst entry = 'packages/a/src/old.ts';\n", 'packages/c/src/t.ts');
    expect(f.imports.map((i) => i.spec)).toEqual(['./x', './w.ts', './y']);
    expect(f.paths.map((p) => p.path)).toEqual(['packages/a/src/old.ts']);
  });
});
