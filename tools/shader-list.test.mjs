import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { gzipSync } from 'node:zlib';

import { afterEach, describe, expect, it } from 'vitest';

import { EMPTY, lacking, merged, readList } from './shader-list.mjs';

const list = (...programs) => ({ v: 1, texts: Object.fromEntries(programs.map(([key]) => [`t${key}`, `wgsl ${key}`])), layouts: {}, programs: programs.map(([key, ...levels]) => ({ key, name: `name ${key}`, levels, of: { compute: { module: `t${key}` } } })) });

describe('the recorded list of a game\'s shaders', () => {
  const folders = [];
  afterEach(() => folders.splice(0).forEach((f) => rmSync(f, { recursive: true })));

  it('has each shader once, for the levels of all runs, with every text', () => {
    const both = merged(list(['b', 'high'], ['a', 'high']), list(['a', 'low'], ['c', 'low']));
    expect(both.programs.map((p) => [p.key, p.levels])).toEqual([['a', ['high', 'low']], ['b', ['high']], ['c', ['low']]]);
    expect(Object.keys(both.texts).sort()).toEqual(['ta', 'tb', 'tc']);
  });

  it('is checked for each level by itself', () => {
    expect(lacking(list(['a', 'high'], ['b', 'high', 'low']), list(['a', 'low'], ['b', 'low'], ['c', 'low']))).toEqual(['low: name a', 'low: name c']);
  });

  it('counts only when it is this engine\'s', () => {
    const folder = mkdtempSync(join(tmpdir(), 'shader-list-'));
    folders.push(folder);
    const file = join(folder, 'shaders.bin');
    expect(readList(file, 'e1')).toEqual(EMPTY);
    writeFileSync(file, gzipSync(JSON.stringify({ engine: 'e1', ...list(['a', 'high']) })));
    expect(readList(file, 'e1')).toEqual(list(['a', 'high']));
    expect(readList(file, 'e2')).toEqual(EMPTY);
  });
});
