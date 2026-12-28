/**
 * The light volume's read as three builds it into a lit program (WGSL, no GPU): in loops, which a shader's compiler
 * writes out once, and on an Intel GPU in the form that draws clean on the integrated one. The read written shorter (the eight cells as one loop sharing an index load, only the faces with a
 * weight loaded, one cell alone past a distance from the eye) drew white, green, magenta and black pixels on roofs,
 * gables and the ground by walls while every value it computed was finite and in range; that form is kept out there,
 * since nothing in Node can draw the pixels it made.
 */
import * as THREE from 'three/webgpu';
import * as TSL from 'three/tsl';
import { describe, expect, it } from 'vitest';

import { volumeReadFlag, VOLUME_LEVELS, VOLUME_POOL_WIDTH } from './voxel-light-volume-layout';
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
const loadsOf = (text: string): { pool: number; index: number } => {
  const loads = text.match(/textureLoad\([^;]*/g) ?? [];
  const pool = loads.filter((l) => l.includes(`% ${VOLUME_POOL_WIDTH}u`)).length;
  return { pool, index: loads.length - pool };
};

/** The program's text from its main function on. */
const mainOf = (wgsl: string): string => wgsl.slice(wgsl.indexOf('fn main'));
/** The ends of a function's loops, as written. */
const loopEnds = (text: string): string[] => [...text.matchAll(/for \( var \w+ : \w+ = \w+; \w+ < ([\w.]+);/g)].map((m) => m[1]!);

describe("the light volume's read in a lit program", () => {
  it('goes over the levels and over the eight cells of each in loops: one call of each, one index load and three faces in all', () => {
    const wgsl = readProgram(null, 'nvidia');
    const [levels, level, cell] = ['tlVolumeLevels', 'tlVolumeLevel', 'tlVolumeCell'].map((name) => functionText(wgsl, name)) as [string, string, string];
    expect(calls(mainOf(wgsl), 'tlVolumeLevels')).toBe(1);
    expect(calls(levels, 'tlVolumeLevel')).toBe(1);
    expect(calls(level, 'tlVolumeCell')).toBe(1);
    expect(loadsOf(wgsl)).toEqual({ pool: 3, index: 1 });
    // The loops end at numbers the compiler does not know, so it cannot write their bodies out one after the other.
    for (const [text, n] of [[levels, 1], [level, 3]] as const) {
      expect(loopEnds(text)).toHaveLength(n);
      for (const end of loopEnds(text)) expect(end).toMatch(/^render\./);
    }
    // A cell is still read on its own: nothing of it is shared with the one before it, and nothing depends on the distance.
    expect(cell).not.toMatch(/\bfor\s*\(/);
    expect(level + cell).not.toMatch(/cameraPosition/);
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

  it('writes the read once a program: the cell and the level are each one function, and each returns only at its end', () => {
    for (const vendor of ['intel', 'nvidia']) {
      const wgsl = readProgram(null, vendor);
      for (const name of ['tlVolumeLevel', 'tlVolumeCell']) {
        expect(wgsl.match(new RegExp(`fn ${name} ?\\(`, 'g'))).toHaveLength(1);
        // A branch that returned would leave the cells after it unread.
        expect(functionText(wgsl, name).match(/\breturn\b/g)).toHaveLength(1);
      }
      expect(loadsOf(wgsl)).toEqual({ pool: 3, index: 1 });
    }
  });

  it('its index probe loads no face', () => {
    for (const vendor of ['intel', 'nvidia']) expect(loadsOf(readProgram('index', vendor))).toEqual({ pool: 0, index: 1 });
  });
});
