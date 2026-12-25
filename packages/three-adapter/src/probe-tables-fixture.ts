/**
 * Test-only: the probe textures on a GPU as their uploads leave them, and the shader's look-ups in them.
 * NOT part of the public surface — imported only by .test.ts files.
 */
import type * as THREE from 'three/webgpu';

import type { ProbeTileStore } from './probe-atlas';
import { PROBE_TEXEL_BYTES, TABLE_TEXELS } from './probe-pack';
import type { CellGrid } from './probe-brick-cells';
import { cpuRenderer, type CpuRenderer } from './region-renderer-fixture';

/** Bytes of a texel of the tables. */
const TABLE_TEXEL_BYTES = 16;

/** A renderer that keeps a probe store's two textures: the probes are 3D, the tables 2D. */
export const probeRenderer = (webgl = false): CpuRenderer => cpuRenderer(webgl, (t) => ((t as { isData3DTexture?: boolean }).isData3DTexture === true ? PROBE_TEXEL_BYTES : TABLE_TEXEL_BYTES));

/** The tables' numbers as the shader loads them. */
export function tableNumbers(renderer: CpuRenderer, texture: THREE.Texture): Float32Array {
  const bytes = renderer.texels(texture);
  return new Float32Array(bytes.buffer, bytes.byteOffset, bytes.byteLength / 4);
}

/**
 * The row of the brick the shader finds at `p` (-1: none), by its own arithmetic (`probe-lighting.ts`) over `numbers`:
 * the place's cell, then the entry in the cell's table, the place held inside the map.
 */
export function shaderBrickAt(numbers: Float32Array, map: CellGrid, p: readonly number[]): number {
  const { origin, top, dims } = map;
  if (dims[0] === 0) return -1;
  const q = p.map((v, a) => Math.min(origin[a]! + dims[a]! * top - 1e-3, Math.max(origin[a]!, v)));
  const cell = q.map((v, a) => Math.min(dims[a]! - 1, Math.floor((v - origin[a]!) / top)));
  const head = map.at + (cell[0]! + dims[0] * (cell[1]! + dims[1] * cell[2]!)) * 4;
  const side = numbers[head + 1]!;
  if (side <= 0) return -1;
  const sub = q.map((v, a) => Math.min(side - 1, Math.max(0, Math.floor(((v - origin[a]! - cell[a]! * top) * side) / top))));
  return numbers[(numbers[head]! + sub[0]! + side * (sub[1]! + side * sub[2]!)) * 4]!;
}

/** What the shader samples for a tile's row: where its probes are in the texture, from the row on the GPU. */
export function placeOfRow(store: ProbeTileStore, numbers: Float32Array, row: number): { scale: number[]; offset: number[]; at: { x: number; y: number }; size: number[] } {
  const o = (store.tables.rowsTexel + row * TABLE_TEXELS) * 4;
  const v = [...numbers.subarray(o, o + TABLE_TEXELS * 4)] as [number, number, number, number, number, number, number, number, number, number, number, number];
  return { scale: v.slice(0, 3), offset: v.slice(4, 7), at: { x: v[10], y: v[11] }, size: [v[8], v[9], v[7]] };
}

/** `count` × `ny` rows of half floats at `at`, `nx` wide and `depth` deep, as they are in the probe texture. */
export function halvesAt(renderer: CpuRenderer, atlas: THREE.Data3DTexture, at: { x: number; y: number }, nx: number, ny: number, depth: number): Uint16Array {
  const bytes = renderer.texels(atlas);
  const all = new Uint16Array(bytes.buffer, bytes.byteOffset, bytes.byteLength / 2);
  const { width, height } = atlas.image as { width: number; height: number };
  const out = new Uint16Array(nx * ny * depth * 4);
  for (let z = 0; z < depth; z += 1) {
    for (let y = 0; y < ny; y += 1) {
      const from = ((z * height + at.y + y) * width + at.x) * 4;
      out.set(all.subarray(from, from + nx * 4), (z * ny + y) * nx * 4);
    }
  }
  return out;
}
