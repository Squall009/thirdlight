/**
 * The light volume's read as three builds it into a lit program (WGSL, no GPU): the form that draws clean on the
 * integrated GPU. The read written shorter (the eight cells as one loop sharing an index load, only the faces with a
 * weight loaded, one cell alone past a distance from the eye) drew white, green, magenta and black pixels on roofs,
 * gables and the ground by walls while every value it computed was finite and in range; that form is kept out here,
 * since nothing in Node can draw the pixels it made.
 */
import * as THREE from 'three/webgpu';
import * as TSL from 'three/tsl';
import { describe, expect, it } from 'vitest';

import { volumeReadFlag, VOLUME_LEVELS, VOLUME_POOL_WIDTH } from './voxel-light-volume-layout';
import { registerVoxelLightVolume, VoxelVolumeLight } from './voxel-light-volume-read';
import { fragmentWgslOf, litScene, wgslRenderer } from './test-wgsl';

function readProgram(flag: string | null): string {
  registerVoxelLightVolume();
  const tex = (): THREE.Texture => new THREE.DataTexture(new Uint32Array(4), 2, 2, THREE.RedIntegerFormat, THREE.UnsignedIntType);
  const light = new VoxelVolumeLight({ pool: tex(), indexTex: tex(), originNodes: Array.from({ length: VOLUME_LEVELS }, () => TSL.uniform(new THREE.Vector3())) }, volumeReadFlag(flag));
  const scene = litScene();
  scene.add(light);
  const mesh = new THREE.Mesh(new THREE.BoxGeometry(), new THREE.MeshStandardNodeMaterial());
  scene.add(mesh);
  const wgsl = fragmentWgslOf(wgslRenderer(), scene, mesh);
  return wgsl;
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

describe("the light volume's read in a lit program", () => {
  it('reads every level at every distance the same way: eight calls of a cell, each its own index load and its three faces; no loop, no distance', () => {
    const wgsl = readProgram(null);
    const level = functionText(wgsl, 'tlVolumeLevel');
    const cell = functionText(wgsl, 'tlVolumeCell');
    expect(level + cell).not.toMatch(/\bfor\s*\(/);
    expect(level + cell).not.toMatch(/cameraPosition/);
    expect(calls(level, 'tlVolumeCell')).toBe(8);
    expect(loadsOf(cell)).toEqual({ pool: 3, index: 1 });
    expect(calls(wgsl.slice(wgsl.indexOf('fn main')), 'tlVolumeLevel')).toBe(VOLUME_LEVELS);
  });

  it('writes the read once a program: the cell and the level are each one function, and each returns only at its end', () => {
    const wgsl = readProgram(null);
    for (const name of ['tlVolumeLevel', 'tlVolumeCell']) {
      expect(wgsl.match(new RegExp(`fn ${name} ?\\(`, 'g'))).toHaveLength(1);
      // A branch that returned would leave the cells after it unread.
      expect(functionText(wgsl, name).match(/\breturn\b/g)).toHaveLength(1);
    }
    expect(loadsOf(wgsl)).toEqual({ pool: 3, index: 1 });
  });

  it('its index probe loads no face', () => {
    expect(loadsOf(readProgram('index'))).toEqual({ pool: 0, index: 1 });
  });
});
