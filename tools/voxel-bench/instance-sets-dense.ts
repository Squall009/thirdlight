/**
 * The instance-sets bench's `--dense` shape as data (instance-sets-cli.ts places it): a town's props the way a game
 * tiles them, many models of a few to many primitives, one set a model a 256 m tile, so that a view in the town holds
 * a few hundred sets of over a hundred models (a game's town square), and a flight along the strip meets new sets all
 * the way. A strip of `DENSE.columns` × `DENSE.rows` tiles north of the origin (x from -256 m, z from 0); every tile
 * holds `DENSE.setsPerTile` sets of distinct models, `DENSE.copies` copies each scattered over the tile.
 */
import { INSTANCE_FLOATS, PLANT_TILE_M } from '@thirdlight/project-model';

import { boxMesh, cylinderMesh, testModelGlb, type TestMaterial, type TestMesh } from './prop-stamp-models';

export const DENSE = Object.freeze({
  models: 130,
  columns: 3,
  rows: 11,
  setsPerTile: 30,
  copies: 18,
  /** Primitives a model: from `minPrimitives` to `maxPrimitives`, most models near the low end. */
  minPrimitives: 2,
  maxPrimitives: 28,
});


/** The materials a model's primitives cycle through (a game's building has a few: walls, roof, trim, glass…). */
const PALETTE: readonly TestMaterial[] = Array.from({ length: 12 }, (_, i) => ({ name: `mat${i}`, colour: [0.3 + 0.05 * (i % 6), 0.28 + 0.04 * ((i * 5) % 7), 0.25 + 0.06 * ((i * 3) % 5)] as const }));

/** A number in [0, 1) from integers (stable across runs and hosts). */
export function unitHash(seed: number, ...k: number[]): number {
  const s = Math.sin(k.reduce((a, v, i) => a + v * [12.9898, 78.233, 37.719, 4.581][i % 4]!, seed * 0.618)) * 43758.5453;
  return s - Math.floor(s);
}

/** Model `i`'s primitive count. */
export function densePrimitives(i: number, seed: number): number {
  const u = unitHash(seed, i, 11);
  return DENSE.minPrimitives + Math.floor((DENSE.maxPrimitives - DENSE.minPrimitives + 1) * u * u * u);
}

/** Model `i`'s primitives: boxes and posts inside its footprint (4–14 m across, 3–12 m tall), each with its material. */
export function denseModelParts(i: number, seed: number): { mesh: TestMesh; material: number }[] {
  const n = densePrimitives(i, seed);
  const w = 4 + 10 * unitHash(seed, i, 1);
  const d = 4 + 10 * unitHash(seed, i, 2);
  const h = 3 + 9 * unitHash(seed, i, 3);
  const parts: { mesh: TestMesh; material: number }[] = [];
  for (let j = 0; j < n; j += 1) {
    const u = (k: number): number => unitHash(seed, i, 100 + j, k);
    const material = j % PALETTE.length;
    if (j === 0) parts.push({ mesh: boxMesh([-w / 2, 0, -d / 2], [w / 2, h, d / 2]), material });
    else if (j % 4 === 3) parts.push({ mesh: cylinderMesh((u(0) - 0.5) * w, (u(1) - 0.5) * d, 0.2 + 0.3 * u(2), 0, h * (0.5 + 0.6 * u(3)), 8), material });
    else {
      const x = (u(0) - 0.5) * w;
      const z = (u(1) - 0.5) * d;
      const sx = 0.5 + 0.3 * w * u(2);
      const sz = 0.5 + 0.3 * d * u(3);
      const y = h * u(4);
      parts.push({ mesh: boxMesh([x - sx / 2, y, z - sz / 2], [x + sx / 2, y + 0.3 + 2 * u(5), z + sz / 2]), material });
    }
  }
  return parts;
}

/** Model `i` as a GLB: one node, its primitives each a mesh of its own with its material (no levels of detail). */
export function denseModelGlb(i: number, seed: number): Uint8Array {
  const parts = denseModelParts(i, seed);
  const used = Math.min(parts.length, PALETTE.length);
  return testModelGlb([{ name: 'building', mesh: parts[0]!.mesh, material: parts[0]!.material, more: parts.slice(1) }], PALETTE.slice(0, used));
}

export interface DenseSet {
  readonly name: string;
  readonly model: number;
  readonly tile: readonly [number, number];
  /** The copies' transforms (`INSTANCE_FLOATS` each) in world space. */
  readonly floats: Float32Array;
}

/** The tile's world origin (its south-west corner). */
export function denseTileOrigin(tx: number, tz: number): [number, number] {
  return [(tx - Math.floor(DENSE.columns / 2)) * PLANT_TILE_M, tz * PLANT_TILE_M];
}

/** The start view's place (x, z): the middle of the strip's middle column, second row. */
export const DENSE_START: readonly [number, number] = [denseTileOrigin(Math.floor(DENSE.columns / 2), 1)[0] + PLANT_TILE_M / 2, 1.5 * PLANT_TILE_M];

/** Every set of the strip: tile by tile, `setsPerTile` distinct models each, copies spread over the tile. */
export function denseLayout(seed: number): DenseSet[] {
  const out: DenseSet[] = [];
  for (let tz = 0; tz < DENSE.rows; tz += 1) {
    for (let tx = 0; tx < DENSE.columns; tx += 1) {
      const t = tz * DENSE.columns + tx;
      const [ox, oz] = denseTileOrigin(tx, tz);
      for (let k = 0; k < DENSE.setsPerTile; k += 1) {
        const model = (t * 37 + k) % DENSE.models;
        const floats = new Float32Array(DENSE.copies * INSTANCE_FLOATS);
        for (let c = 0; c < DENSE.copies; c += 1) {
          const u = (j: number): number => unitHash(seed, t, k * 64 + c, j);
          const yaw = u(2) * Math.PI * 2;
          const scale = 0.8 + 0.4 * u(3);
          floats.set([ox + u(0) * PLANT_TILE_M, 0, oz + u(1) * PLANT_TILE_M, 0, Math.sin(yaw / 2), 0, Math.cos(yaw / 2), scale, scale, scale], c * INSTANCE_FLOATS);
        }
        out.push({ name: `Bench dense set ${tx}-${tz}-${k}`, model, tile: [tx, tz], floats });
      }
    }
  }
  return out;
}
