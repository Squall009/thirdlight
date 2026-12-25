/**
 * tools/lint.mjs run as `npm run lint` runs it, in small workspaces of its
 * own with a one-rule configuration: the workspace is split over several
 * ESLint processes, so what matters is that no file falls between them and
 * none is reported twice, that one package's findings fail the whole run, and
 * that the processes' caches are apart.
 */
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';

import { lintJobs } from './lint.mjs';

const REPO = resolve(import.meta.dirname, '..');
const TOOL = join(REPO, 'tools', 'lint.mjs');

const roots = [];
afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

/** A workspace with these files (their text by path) and a configuration that refuses `debugger`. */
function workspace(files) {
  const root = mkdtempSync(join(tmpdir(), 'tl-lint-'));
  roots.push(root);
  const all = { 'eslint.config.mjs': "export default [{ files: ['**/*.js'], rules: { 'no-debugger': 'error' } }];\n", ...files };
  for (const [path, text] of Object.entries(all)) {
    mkdirSync(dirname(join(root, path)), { recursive: true });
    writeFileSync(join(root, path), text);
  }
  return root;
}

const lint = (root, ...options) => spawnSync(process.execPath, [TOOL, ...options], { cwd: root, encoding: 'utf8' });

describe('npm run lint', { timeout: 60_000 }, () => {
  it('reports a fault in any file of the workspace, once, and fails', () => {
    const paths = ['packages/a/src/x.js', 'packages/a/src/deep/y.js', 'packages/b/src/z.js', 'packages/b/build.js', 'packages/no-src/lib.js', 'tools/t.js', 'top.js'];
    const root = workspace(Object.fromEntries(paths.map((p) => [p, 'debugger;\n'])));
    const r = lint(root);
    expect(r.status).toBe(1);
    expect(Object.fromEntries(paths.map((p) => [p, r.stdout.split(`${join(root, p)}\n`).length - 1]))).toEqual(Object.fromEntries(paths.map((p) => [p, 1])));
    expect(r.stderr).toMatch(/lint: errors in a \(exit 1\)/);
    expect(r.stderr).toMatch(/lint: errors in the rest \(exit 1\)/);
  });

  it('fails for one package, names it, and hands ESLint its options', () => {
    const root = workspace({ 'packages/a/src/x.js': 'export const x = 1;\n', 'packages/b/src/z.js': 'debugger;\n', 'top.js': 'export {};\n' });
    const r = lint(root, '--format', 'json');
    expect(r.status).toBe(1);
    expect(r.stdout).toMatch(/lint: FAILED: b in /);
    expect(r.stdout).toContain('"ruleId":"no-debugger"');
  });

  it('is clean on a clean workspace, with a cache for each process', () => {
    const root = workspace({ 'packages/a/src/x.js': 'export const x = 1;\n', 'packages/b/src/z.js': 'export const z = 1;\n', 'top.js': 'export {};\n' });
    const r = lint(root, '--cache');
    expect(r.stderr).toBe('');
    expect(r.status).toBe(0);
    expect(r.stdout).toMatch(/^lint: clean in /m);
    expect(readdirSync(join(root, 'node_modules', '.cache', 'eslint')).sort()).toEqual(['a', 'b', 'the-rest']);
  });
});

describe('the processes of this workspace', () => {
  it('has one for each package with sources, and the rest of the workspace last', () => {
    const jobs = lintJobs(REPO);
    const packages = readdirSync(join(REPO, 'packages')).filter((name) => existsSync(join(REPO, 'packages', name, 'src')));
    expect(jobs.slice(0, -1).map((j) => j.name).sort()).toEqual(packages.sort());
    expect(jobs.at(-1).name).toBe('the rest');
  });
});
