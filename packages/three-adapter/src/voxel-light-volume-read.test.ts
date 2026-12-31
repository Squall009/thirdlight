/**
 * The light volume's read as three builds it into a lit program (WGSL, no GPU): over the levels in a loop, which a
 * shader's compiler writes out once, with all eight cells of a level asked for before any of them is waited for, and on
 * an Intel GPU in the form that draws clean on the integrated one. The read written shorter (the eight cells as one loop
 * sharing an index load, only the faces with a weight loaded, one cell alone past a distance from the eye) drew white,
 * green, magenta and black pixels on roofs, gables and the ground by walls while every value it computed was finite and
 * in range; that form is kept out there, since nothing in Node can draw the pixels it made.
 */
import * as THREE from 'three/webgpu';
import * as TSL from 'three/tsl';
import { describe, expect, it } from 'vitest';

import { volumeReadFlag, VOLUME_LEVELS } from './voxel-light-volume-layout';
import { registerVoxelLightVolume, VoxelVolumeLight } from './voxel-light-volume-read';
import { fragmentWgslOf, litScene, wgslRenderer } from './test-wgsl';

function readProgram(flag: string | null, vendor?: string): string {
  registerVoxelLightVolume();
  const tex = (): THREE.Texture => new THREE.DataTexture(new Uint32Array(4), 2, 2, THREE.RedIntegerFormat, THREE.UnsignedIntType);
  const light = new VoxelVolumeLight({ pool: tex(), indexTex: tex(), originNodes: Array.from({ length: VOLUME_LEVELS }, () => TSL.uniform(new THREE.Vector3())) }, volumeReadFlag(flag));
  const scene = litScene();
  scene.add(light);
  const mesh = new THREE.Mesh(new THREE.BoxGeometry(), new THREE.MeshStandardNodeMaterial());
  scene.add(mesh);
  const renderer = wgslRenderer();
  if (vendor !== undefined) (renderer as unknown as { backend: { device: unknown } }).backend.device = { adapterInfo: { vendor } };
  return fragmentWgslOf(renderer, scene, mesh);
}

/** The text of one of the program's functions. */
function functionText(wgsl: string, name: string): string {
  const from = wgsl.search(new RegExp(`fn ${name} ?\\(`));
  expect(from, name).toBeGreaterThan(0);
  return wgsl.slice(from, wgsl.indexOf('\n}\n', from));
}

const calls = (text: string, name: string): number => text.match(new RegExp(`= ${name}\\(`, 'g'))?.length ?? 0;
/** The textures a text loads from, in order: a cell's slot is looked up before its faces, so the first is the index and the other the pool. */
const loaded = (text: string): string[] => [...text.matchAll(/textureLoad\(\s*(\w+)/g)].map((m) => m[1]!);
const loadsOf = (text: string): { pool: number; index: number } => {
  const from = loaded(text);
  const index = from.filter((t) => t === from[0]).length;
  return { pool: from.length - index, index };
};

/** The program's text from its main function on. */
const mainOf = (wgsl: string): string => wgsl.slice(wgsl.indexOf('fn main'));
/** The ends of a function's loops, as written. */
const loopEnds = (text: string): string[] => [...text.matchAll(/for \( var \w+ : \w+ = \w+; \w+ < ([\w.]+);/g)].map((m) => m[1]!);

describe("the light volume's read in a lit program", () => {
  it('goes over the levels in a loop, and asks for all of a level before it waits for any of it: the slots of its eight cells, then their three faces each', () => {
    const wgsl = readProgram(null, 'nvidia');
    const [levels, level] = ['tlVolumeLevels', 'tlVolumeLevel'].map((name) => functionText(wgsl, name)) as [string, string];
    expect(calls(mainOf(wgsl), 'tlVolumeLevels')).toBe(1);
    expect(calls(levels, 'tlVolumeLevel')).toBe(1);
    expect(loadsOf(wgsl)).toEqual({ pool: 24, index: 8 });
    expect(loadsOf(level)).toEqual({ pool: 24, index: 8 });
    // The loops (over the levels, and over the steps from cell to cell a surface's light goes) end at numbers the
    // compiler does not know, so it cannot write their bodies out one after the other.
    for (const text of [levels, level]) {
      expect(loopEnds(text)).toHaveLength(1);
      expect(loopEnds(text)[0]).toMatch(/^render\./);
    }
    // No load hangs on what another brought but a face on its slot: they stand one after another in the arm of the
    // level's window, the slots first, with nothing between them that uses one of the faces.
    const lines = level.split('\n');
    const at = lines.flatMap((l, i) => (l.includes('textureLoad(') ? [i] : []));
    expect(new Set(at.map((i) => /^\t*/.exec(lines[i]!)![0].length))).toEqual(new Set([2]));
    const pool = at.filter((i) => loaded(lines[i]!)[0] !== loaded(level)[0]);
    expect(Math.min(...pool)).toBeGreaterThan(Math.max(...at.filter((i) => !pool.includes(i))));
    const between = lines.slice(pool[0], pool.at(-1)! + 1);
    // (A load's value is put into the variable of its face, a line of its own.)
    const faces = between.flatMap((l) => /^\t+(tlCell[XYZ]\d) = \w+;$/.exec(l)?.[1] ?? []);
    expect(new Set(faces).size).toBeGreaterThanOrEqual(23);
    for (const line of between) if (!/^\t+tlCell[XYZ]\d = \w+;$/.test(line)) expect(line).not.toMatch(/\btlCell[XYZ]\d\b/);
    // Nothing depends on the distance.
    expect(level).not.toMatch(/cameraPosition/);
  });

  it("goes over a level's cells in a loop where the page asks for it, and for the probes that leave a part of a cell's read out: one index load and three faces in all", () => {
    const wgsl = readProgram('loop', 'nvidia');
    const level = functionText(wgsl, 'tlVolumeLevel');
    expect(loadsOf(level)).toEqual({ pool: 3, index: 1 });
    expect(loopEnds(level)).toHaveLength(2);
    for (const end of loopEnds(level)) expect(end).toMatch(/^render\./);
    expect(loadsOf(readProgram('nodecode', 'amd'))).toEqual({ pool: 3, index: 1 });
  });

  it("an Intel GPU, one that does not say what it is, and the flag's `calls` keep a call a level and a cell; `cellcalls` one a cell", () => {
    const counts = (wgsl: string): number[] => [calls(mainOf(wgsl), 'tlVolumeLevel'), calls(functionText(wgsl, 'tlVolumeLevel'), 'tlVolumeCell')];
    expect(counts(readProgram(null, 'intel'))).toEqual([VOLUME_LEVELS, 8]);
    expect(counts(readProgram(null))).toEqual([VOLUME_LEVELS, 8]);
    expect(counts(readProgram('calls', 'nvidia'))).toEqual([VOLUME_LEVELS, 8]);
    const cells = readProgram('cellcalls', 'amd');
    expect(calls(functionText(cells, 'tlVolumeLevels'), 'tlVolumeLevel')).toBe(1);
    expect(calls(functionText(cells, 'tlVolumeLevel'), 'tlVolumeCell')).toBe(8);
  });

  it('on an Intel GPU reads every level at every distance the same way: eight calls of a cell, each its own index load and its three faces; no loop, no distance', () => {
    const wgsl = readProgram(null, 'intel');
    const level = functionText(wgsl, 'tlVolumeLevel');
    const cell = functionText(wgsl, 'tlVolumeCell');
    expect(level + cell).not.toMatch(/\bfor\s*\(/);
    expect(level + cell).not.toMatch(/cameraPosition/);
    expect(calls(level, 'tlVolumeCell')).toBe(8);
    expect(loadsOf(cell)).toEqual({ pool: 3, index: 1 });
    expect(calls(mainOf(wgsl), 'tlVolumeLevel')).toBe(VOLUME_LEVELS);
  });

  it('writes the read once a program: the level (and on an Intel GPU the cell) is one function that returns only at its end', () => {
    for (const [vendor, names, loads] of [['intel', ['tlVolumeLevel', 'tlVolumeCell'], { pool: 3, index: 1 }], ['nvidia', ['tlVolumeLevel'], { pool: 24, index: 8 }]] as const) {
      const wgsl = readProgram(null, vendor);
      for (const name of names) {
        expect(wgsl.match(new RegExp(`fn ${name} ?\\(`, 'g'))).toHaveLength(1);
        // A branch that returned would leave the cells after it unread.
        expect(functionText(wgsl, name).match(/\breturn\b/g)).toHaveLength(1);
      }
      expect(loadsOf(wgsl)).toEqual(loads);
    }
  });

  it('its index probe loads no face', () => {
    for (const vendor of ['intel', 'nvidia']) expect(loadsOf(readProgram('index', vendor))).toEqual({ pool: 0, index: 1 });
  });
});
