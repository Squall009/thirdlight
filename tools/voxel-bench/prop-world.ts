/**
 * A small world for tests of stamped objects: ground under 2 m on two by two
 * 32-cell chunks, a model's prop stamp resampled into its cells at a
 * placement and composed over the ground, derived by the real world rules;
 * a light-coverage ray and the default walker's path over its walk graph.
 * Shared by the stamp's tests and the running world's.
 */
import { buildPropStamp, materialMeanAlpha, modelAlphaSources, pngAlphaTexels, readModelGeometry } from '@thirdlight/project-model';
import {
  buildApron,
  cellOutputs,
  chunkGrid,
  composePropValue,
  createDenseChunk,
  createWorldStore,
  deriveSectionsWithApron,
  jobRadius,
  LIGHT_STOP_COVERAGE,
  localIndex,
  propStampBox,
  recordValue,
  resamplePropStampInto,
  sectionGrid,
  sectionLocalOrigin,
  SHAPE_FULL,
  valueMaterial,
  valueRole,
  valueShape,
  voxel,
  VOXEL_ROLE,
  WalkGraph,
  WalkQueries,
  WORLD_RULES,
  type DenseChunk,
  type DerivedData,
  type DeriveOutput,
  type PropPlace,
  type PropStamp,
  type WalkPathAnswer,
} from '@thirdlight/voxel';

export const grid = chunkGrid(32);
export const E = grid.edge;
export const M = 0.5;
export const MATS = { solid: 7, cover: 8 } as const;
/** The ground's top (m): terrain fills the cells under it. */
export const GROUND_M = 2;
export const GROUND_ROWS = GROUND_M / M;

/** A model's stamp, its materials' alphas read the pure way (PNG textures). */
export function stampOf(glb: Uint8Array): PropStamp {
  const g = readModelGeometry(glb, { surface: true });
  if (!g.ok) throw new Error(g.message);
  const sources = modelAlphaSources(glb);
  if (typeof sources === 'string') throw new Error(sources);
  const made = buildPropStamp(g.geometry, sources.map((s) => materialMeanAlpha(s, pngAlphaTexels(s.image))));
  if (made.stamp === null) throw new Error(`no stamp: ${made.notes.join('; ')}`);
  return made.stamp;
}

export const DEG = Math.PI / 180;
/** A unit quaternion: a yaw about the vertical after a tilt about x. */
export function rotation(yawDeg: number, tiltDeg = 0): [number, number, number, number] {
  const y = (yawDeg * DEG) / 2, t = (tiltDeg * DEG) / 2;
  const [qy, wy] = [Math.sin(y), Math.cos(y)];
  const [qx, wx] = [Math.sin(t), Math.cos(t)];
  // q_yaw · q_tilt
  return [wy * qx, qy * wx, -qy * qx, wy * wx];
}
export const placeAt = (position: [number, number, number], yawDeg: number, scale: number | [number, number, number], tiltDeg = 0): PropPlace => ({ position, rotation: rotation(yawDeg, tiltDeg), scale: typeof scale === 'number' ? [scale, scale, scale] : scale });

/** The chunks a placement's box reaches. */
export function chunksOf(stamp: PropStamp, place: PropPlace): [number, number, number][] {
  const b = propStampBox(stamp, place);
  const out: [number, number, number][] = [];
  for (let cx = Math.floor(b.lo[0] / E); cx <= Math.floor((b.hi[0] - 1) / E); cx++) for (let cy = Math.floor(b.lo[1] / E); cy <= Math.floor((b.hi[1] - 1) / E); cy++) for (let cz = Math.floor(b.lo[2] / E); cz <= Math.floor((b.hi[2] - 1) / E); cz++) out.push([cx, cy, cz]);
  return out;
}

/** A placement's cells, world cell key → prop value. */
export function cellsOf(stamp: PropStamp, place: PropPlace): Map<string, number> {
  const out = new Map<string, number>();
  const ch = createDenseChunk(grid);
  for (const [cx, cy, cz] of chunksOf(stamp, place)) {
    for (const a of [ch.material, ch.role, ch.shape, ch.wetness]) a.fill(0);
    const n = resamplePropStampInto(ch, grid, cx, cy, cz, stamp, place, MATS);
    let seen = 0;
    for (let x = 0; x < E; x++) for (let z = 0; z < E; z++) for (let y = 0; y < E; y++) {
      const i = localIndex(grid, x, y, z);
      if (ch.role[i] === 0) continue;
      seen++;
      out.set(`${cx * E + x},${cy * E + y},${cz * E + z}`, recordValue(ch.material[i]!, ch.role[i]!, ch.shape[i]!, 0));
    }
    if (seen !== n) throw new Error(`resampled ${n} cells, ${seen} seen`);
  }
  return out;
}

export const parse = (k: string): [number, number, number] => k.split(',').map(Number) as [number, number, number];
export const wholeOf = (cells: Map<string, number>): [number, number, number][] => [...cells].filter(([, v]) => valueShape(v) === SHAPE_FULL).map(([k]) => parse(k));

/** A small world: ground under {@link GROUND_M}, the placements' cells composed over it, derived by the real rules. */
export class World {
  readonly store = createWorldStore(grid);
  readonly sections = new Map<string, DerivedData>();
  readonly lo: readonly [number, number, number] = [0, 0, 0];
  readonly hi: readonly [number, number, number] = [1, 0, 1];

  constructor(props: readonly Map<string, number>[]) {
    const terrain = voxel(1, VOXEL_ROLE.terrain, SHAPE_FULL);
    for (let x = 0; x < 2 * E; x++) for (let z = 0; z < 2 * E; z++) for (let y = 0; y < GROUND_ROWS; y++) this.store.setVoxel(x, y, z, terrain);
    const v = voxel();
    for (const cells of props) for (const [k, p] of cells) {
      const [x, y, z] = parse(k);
      this.store.voxelAt(x, y, z, v);
      const c = composePropValue(recordValue(v.material, v.role, v.shape, v.wetness), p);
      this.store.setVoxel(x, y, z, voxel(valueMaterial(c), valueRole(c), valueShape(c)));
    }
    const R = jobRadius(WORLD_RULES);
    for (let cx = this.lo[0]; cx <= this.hi[0]; cx++) for (let cz = this.lo[2]; cz <= this.hi[2]; cz++) {
      const results = deriveSectionsWithApron(grid, WORLD_RULES, buildApron(this.store, cx, 0, cz, R), (out: DenseChunk) => this.store.exportChunk(cx, 0, cz, out), 16, [0, 1, 2, 3, 4, 5, 6, 7]);
      for (const r of results) {
        const [lx, ly, lz] = sectionLocalOrigin(E, 16, r.id);
        this.sections.set(`${cx * 2 + lx / 16},${ly / 16},${cz * 2 + lz / 16}`, r.assembly!);
      }
    }
  }

  outputs(x: number, y: number, z: number): ReturnType<typeof cellOutputs> {
    return cellOutputs(this.sections.get(`${x >> 4},${y >> 4},${z >> 4}`)!, x & 15, y & 15, z & 15);
  }

  /**
   * A ray through the cells (6-connected: a step on one axis at a time), from `from` (m) along `dir` for `len` m:
   * the first cell whose derived light coverage stops light, or null.
   */
  ray(from: readonly number[], dir: readonly number[], len: number): [number, number, number] | null {
    const c = from.map((v) => Math.floor(v / M));
    const step = dir.map((d) => (d > 0 ? 1 : d < 0 ? -1 : 0));
    const tMax = dir.map((d, a) => (d === 0 ? Infinity : ((d > 0 ? (c[a]! + 1) * M : c[a]! * M) - from[a]!) / d));
    const tDelta = dir.map((d) => (d === 0 ? Infinity : M / Math.abs(d)));
    for (;;) {
      if (c[1]! >= 0 && c[1]! < 16 * 2 && this.outputs(c[0]!, c[1]!, c[2]!).light >= LIGHT_STOP_COVERAGE) return c as [number, number, number];
      const a = tMax[0]! < tMax[1]! ? (tMax[0]! < tMax[2]! ? 0 : 2) : tMax[1]! < tMax[2]! ? 1 : 2;
      if (tMax[a]! > len) return null;
      c[a]! += step[a]!;
      tMax[a]! += tDelta[a]!;
    }
  }

  /** The default walker's path between the cells of two places (m) over the world's walk graph. */
  path(from: readonly [number, number, number], to: readonly [number, number, number]): WalkPathAnswer {
    const view = {
      grid,
      sections: sectionGrid(16),
      derivedOf: (sx: number, sy: number, sz: number) => {
        const d = this.sections.get(`${sx},${sy},${sz}`);
        return d === undefined ? null : ({ assembly: d } as unknown as DeriveOutput);
      },
    };
    const g = new WalkGraph(view, M);
    for (let cx = this.lo[0]; cx <= this.hi[0]; cx++) for (let cz = this.lo[2]; cz <= this.hi[2]; cz++) g.touch(cx, 0, cz);
    g.update();
    const q = new WalkQueries(g);
    let out: WalkPathAnswer | null = null;
    const cell = (p: readonly number[]): [number, number, number] => p.map((v) => Math.floor(v / M)) as [number, number, number];
    q.path(cell(from), cell(to), {}, (a) => (out = a));
    while (out === null) q.serve(Infinity);
    return out;
  }
}
