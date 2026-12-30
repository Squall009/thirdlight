import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { gzipSync } from 'node:zlib';

import { afterEach, describe, expect, it } from 'vitest';

import { EMPTY, lacking, merged, readList } from './shader-list.mjs';
import { fewest, shapeOf } from './shader-list/survey.mjs';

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

  it('stays as it was when nothing could be recorded', () => {
    const [folder, keep] = [0, 1].map(() => mkdtempSync(join(tmpdir(), 'shader-list-')));
    folders.push(folder, keep);
    mkdirSync(join(folder, 'js'));
    writeFileSync(join(folder, 'js/main.js'), '');
    writeFileSync(join(keep, 'shaders.bin'), 'of another engine');
    const play = join(folder, 'play.mjs');
    writeFileSync(play, "export const levels = ['high'];\nexport const runs = { match: async () => {} };\n");
    writeFileSync(join(folder, 'shaders.bin'), gzipSync(JSON.stringify({ engine: 'another', ...list(['a', 'high']) })));
    const before = readFileSync(join(folder, 'shaders.bin'));
    const { status, stderr } = spawnSync(process.execPath, [fileURLToPath(new URL('shader-list.mjs', import.meta.url)), folder, '--play', play, '--keep', keep, '--browser', join(folder, 'none')], { encoding: 'utf8' });
    expect([status, stderr.includes('no shader was recorded')]).toEqual([1, true]);
    expect(readFileSync(join(folder, 'shaders.bin'))).toEqual(before);
    expect(readFileSync(join(keep, 'shaders.bin'), 'utf8')).toBe('of another engine');
  });
});

describe('one of each kind', () => {
  it('counts what differs in numbers and colours alone as the same, and a number there as another than none', () => {
    const lamp = (intensity, castShadow) => shapeOf({ type: 'spot', color: '#ff0000', intensity, castShadow });
    expect(lamp(4, true)).toEqual(shapeOf({ castShadow: true, color: '#00ff00', intensity: 9, type: 'spot' }));
    expect(lamp(4, true)).not.toEqual(lamp(0, true));
    expect(lamp(4, true)).not.toEqual(lamp(4, false));
  });

  it('is as few as have everything', () => {
    expect(fewest(['ab', 'a', 'bcd', 'd', 'e'], (x) => [...x])).toEqual(['bcd', 'ab', 'e']);
  });
});
