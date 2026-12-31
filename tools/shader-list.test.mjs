import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { gzipSync } from 'node:zlib';

import { afterEach, describe, expect, it } from 'vitest';

import { EMPTY, lacking, merged, readList, readLevels, sharper } from './shader-list.mjs';
import { fewest, handed, handedLater, shapeOf, survey } from './shader-list/survey.mjs';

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
    writeFileSync(file, 'damaged');
    expect(readList(file, 'e1')).toEqual(EMPTY);
  });

  it('keeps what it says to have the shaders of, each level by itself', () => {
    const [a, b] = [{ light: 'l', kinds: ['1'] }, { light: 'l', kinds: ['1', '2'] }];
    expect(merged({ ...list(['a', 'high']), seen: { high: a } }, list(['b', 'high'])).seen).toEqual({ high: a });
    expect(merged({ ...list(), seen: { high: a } }, { ...list(), seen: { low: b } }).seen).toEqual({ high: a, low: b });
    expect(merged(list(), list())).not.toHaveProperty('seen');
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

  it('has what hangs on something in the hands as held itself', () => {
    const viewAttach = { camera: 'eye' };
    const of = (id, components, parentId) => ({ id, ...(parentId ? { parentId } : {}), components });
    const model = { asset: { assetId: 'm' } };
    const held = handed([of('gun', { model, viewAttach }), of('sight', { model, socketAttach: { target: 'gun', socket: 'rail' } }), of('dot', { model }, 'sight'), of('crate', { model }), of('lid', { model }, 'crate'), of('hand', { light: {} }, 'gun')]);
    expect(held.map((c) => c.viewAttach !== undefined)).toEqual([true, true, true, false, false, false]);
  });

  it('has what a script can hang there as held too: what lies in the light layers of something held', () => {
    const viewAttach = { camera: 'eye' };
    const of = (assetId, lightLayers) => ({ model: { asset: { assetId }, ...(lightLayers ? { lightLayers } : {}) } });
    const shown = [{ ...of('gun', 2), viewAttach }, of('sight', 2), of('crate'), of('lamp', 4)];
    expect(handedLater(shown)).toEqual([{ ...of('sight', 2), viewAttach }]);
    // A held thing without layers of its own says nothing of the rest.
    expect(handedLater([{ ...of('gun'), viewAttach }, of('crate')])).toEqual([]);
  });

  it('is as few as have everything', () => {
    expect(fewest(['ab', 'a', 'bcd', 'd', 'e'], (x) => [...x])).toEqual(['bcd', 'ab', 'e']);
  });
});

describe('what is shown of an export', () => {
  const folders = [];
  afterEach(() => folders.splice(0).forEach((f) => rmSync(f, { recursive: true })));

  /** An export of one scene with a box in each of `materials` (a colour each, and whether it is seen from both sides). */
  function exported(materials, environment = { sky: { mode: 'color', color: '#000000' } }, lamps = []) {
    const folder = mkdtempSync(join(tmpdir(), 'shader-survey-'));
    folders.push(folder);
    const put = (path, value) => (writeFileSync(join(folder, path), JSON.stringify(value)), { path });
    const scene = { sceneId: 'main', environment, entities: materials.map((_, i) => ({ id: `box-${i}`, components: { transform: { position: [i, 0, 0] }, box: { size: [1, 1, 1] }, materials: { '*': `m${i}` } } })).concat(lamps.map((light, i) => ({ id: `lamp-${i}`, components: { transform: { position: [0, 5, 0] }, light } }))) };
    const catalog = {
      files: [{ key: 'materials', ...put('materials.json', materials.map(([color, doubleSided], i) => ({ materialId: `m${i}`, name: `M ${i}`, shader: 'standard', params: { color, doubleSided }, textures: {} }))) }],
      scenes: [{ sceneId: 'main', start: true, ...put('scene.json', scene), dependencies: put('needs.json', []) }],
      entries: [], libraries: [],
    };
    put('manifest.json', { sceneDigest: '', catalog: put('catalog.json', catalog) });
    return folder;
  }
  const said = (s) => [s.rooms.length > 0, /(\d+) materials/.exec(s.said)[1]];

  it('is all of it the first time, and nothing where the list has it', () => {
    const folder = exported([['#ff0000', true], ['#00ff00', false], ['#0000ff', true]]);
    const first = survey(folder);
    expect(said(first)).toEqual([true, '2']);
    expect(said(survey(folder, first))).toEqual([false, '0']);
  });

  it('is each as many copies and as few, with marks and without: they are drawn by other shaders', () => {
    const asked = survey(exported([['#ff0000', true]])).rooms.map((r) => new URLSearchParams(r.query)).filter((q) => q.get('batching') === 'on' && q.get('merging') === 'off');
    expect(asked.map((q) => [q.get('everyShader') === 'on' && q.get('occlusion') === null, q.get('occlusion') === 'off', q.get('decals')])).toEqual([[true, false, 'all'], [true, false, 'off'], [false, true, 'all'], [false, true, 'off']]);
    // Also what a world has built itself, which stands where a player starts.
    const { rooms } = survey(exported([['#ff0000', true]]));
    const at = (name) => rooms.find((r) => r.name === name);
    expect(at('all, without marks').query).toContain('everyShader=on');
    expect([at('all, without marks'), at('few copies, without marks')].map((r) => r.files)).toEqual([at('all, as it comes').files, at('all, as it comes').files]);
  });

  it('is only what is new after that: another colour is not, another way to draw is', () => {
    const first = survey(exported([['#ff0000', true]]));
    expect(said(survey(exported([['#123456', true]]), first))).toEqual([false, '0']);
    expect(said(survey(exported([['#ff0000', true], ['#ff0000', false]]), first))).toEqual([true, '1']);
  });

  it('is all of it again in another light', () => {
    const first = survey(exported([['#ff0000', true]]));
    expect(said(survey(exported([['#ff0000', true]], { sky: { mode: 'color', color: '#ffffff' } }), first))).toEqual([false, '0']);
    expect(said(survey(exported([['#ff0000', true]], { sky: { mode: 'gradient', topColor: '#ffffff' } }), first))).toEqual([true, '1']);
  });

  const sun = { type: 'directional', color: '#ffffff', intensity: 2, castShadow: true };
  const shownIn = (s) => JSON.parse(s.rooms[0].files.get('scene.json').toString()).entities.map((e) => e.components);

  it('has the lamps in it when a single thing is new, and shows all again under another kind of lamp', () => {
    const first = survey(exported([['#ff0000', true]], undefined, [sun]));
    const more = survey(exported([['#ff0000', true], ['#ff0000', false]], undefined, [{ ...sun, intensity: 3 }]), first);
    expect(said(more)).toEqual([true, '1']);
    expect(shownIn(more).filter((c) => c.light !== undefined)).toHaveLength(1);
    expect(said(survey(exported([['#ff0000', true]], undefined, [sun, { ...sun, type: 'ambient' }]), first))).toEqual([true, '1']);
  });

  it('has what is new in the middle, where shadows are drawn', () => {
    const at = shownIn(survey(exported([['#ff0000', true]]))).filter((c) => c.materials !== undefined).map((c) => Math.abs(c.transform.position[0]));
    expect(Math.max(...at)).toBeLessThan(5);
  });
});

describe('how sharp textures are needed', () => {
  it('is the sharper of what two runs asked for, by name', () => {
    expect(JSON.stringify(sharper({ wall: 2, bark: 0 }, { wall: 1, sky: 3 }))).toBe('{"bark":0,"sky":3,"wall":1}');
  });

  it('is nothing where nothing was written down', () => {
    expect(readLevels('/nowhere/textures.json')).toEqual({});
  });
});
