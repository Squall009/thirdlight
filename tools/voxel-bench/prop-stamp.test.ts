/**
 * The prop stamp: models made in code (GLB files) voxelized into their
 * 0.125 m stamps, resampled by the one resampler into a world's 0.5 m cells
 * at full transforms (turned, tilted, scaled per axis), and those cells read
 * by the real derive (light coverage, walk blocks) and the real walk graph.
 * The owner's scale proofs: a trunk thinner than a sample's spacing keeps a
 * whole cell in every row, a sapling keeps its trunk, cell counts follow the
 * scale, a sparse crown lets light through, the same bytes in any order and
 * in a worker running the built module.
 */
import { Worker } from 'node:worker_threads';
import esbuild from 'esbuild';
import { describe, expect, it } from 'vitest';

import { buildPropStamp, materialMeanAlpha, modelAlphaSources, pngAlphaTexels, readModelGeometry } from '@thirdlight/project-model';
import {
  buildApron,
  cellOutputs,
  checkPropStamp,
  chunkGrid,
  composePropValue,
  createDenseChunk,
  createWorldStore,
  decodePropStamp,
  deriveSectionsWithApron,
  encodePropStamp,
  jobRadius,
  LIGHT_STOP_COVERAGE,
  localIndex,
  PROP_SAMPLES_PER_AXIS,
  PROP_STAMP_CELL_M,
  PROP_STAMP_COVER_MASK,
  PROP_STAMP_SOLID,
  PROP_STAMP_VERSION,
  propStampBox,
  propStampCell,
  recordValue,
  resamplePropStampInto,
  sectionGrid,
  sectionLocalOrigin,
  SHAPE_FULL,
  shapeDensity,
  valueMaterial,
  valueRole,
  valueShape,
  voxel,
  VOXEL_ROLE,
  VOXEL_SIZE_M,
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
import { REPO } from './stream-node';
import { rockGlb, testTreeGlb, thinTrunkGlb, TEST_TREE, THIN_TRUNK_TOP_M } from './prop-stamp-models';

const grid = chunkGrid(32);
const E = grid.edge;
const M = 0.5;
const MATS = { solid: 7, cover: 8 } as const;
/** The ground's top (m): terrain fills the cells under it. */
const GROUND_M = 2;
const GROUND_ROWS = GROUND_M / M;

/** A model's stamp, its materials' alphas read the pure way (PNG textures). */
function stampOf(glb: Uint8Array): PropStamp {
  const g = readModelGeometry(glb, { surface: true });
  if (!g.ok) throw new Error(g.message);
  const sources = modelAlphaSources(glb);
  if (typeof sources === 'string') throw new Error(sources);
  const made = buildPropStamp(g.geometry, sources.map((s) => materialMeanAlpha(s, pngAlphaTexels(s.image))));
  if (made.stamp === null) throw new Error(`no stamp: ${made.notes.join('; ')}`);
  return made.stamp;
}

const DEG = Math.PI / 180;
/** A unit quaternion: a yaw about the vertical after a tilt about x. */
function rotation(yawDeg: number, tiltDeg = 0): [number, number, number, number] {
  const y = (yawDeg * DEG) / 2, t = (tiltDeg * DEG) / 2;
  const [qy, wy] = [Math.sin(y), Math.cos(y)];
  const [qx, wx] = [Math.sin(t), Math.cos(t)];
  // q_yaw · q_tilt
  return [wy * qx, qy * wx, -qy * qx, wy * wx];
}
const placeAt = (position: [number, number, number], yawDeg: number, scale: number | [number, number, number], tiltDeg = 0): PropPlace => ({ position, rotation: rotation(yawDeg, tiltDeg), scale: typeof scale === 'number' ? [scale, scale, scale] : scale });

/** The chunks a placement's box reaches. */
function chunksOf(stamp: PropStamp, place: PropPlace): [number, number, number][] {
  const b = propStampBox(stamp, place);
  const out: [number, number, number][] = [];
  for (let cx = Math.floor(b.lo[0] / E); cx <= Math.floor((b.hi[0] - 1) / E); cx++) for (let cy = Math.floor(b.lo[1] / E); cy <= Math.floor((b.hi[1] - 1) / E); cy++) for (let cz = Math.floor(b.lo[2] / E); cz <= Math.floor((b.hi[2] - 1) / E); cz++) out.push([cx, cy, cz]);
  return out;
}

/** A placement's cells, world cell key → prop value. */
function cellsOf(stamp: PropStamp, place: PropPlace): Map<string, number> {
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
    expect(seen).toBe(n);
  }
  return out;
}

const parse = (k: string): [number, number, number] => k.split(',').map(Number) as [number, number, number];
const wholeOf = (cells: Map<string, number>): [number, number, number][] => [...cells].filter(([, v]) => valueShape(v) === SHAPE_FULL).map(([k]) => parse(k));

/** A small world: ground under {@link GROUND_M}, the placements' cells composed over it, derived by the real rules. */
class World {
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

const THIN = stampOf(thinTrunkGlb());
const TRUNK_AT: [number, number, number] = [8.3, GROUND_M, 8.6];

describe('the prop stamp format', () => {
  it('holds a box of 0.125 m cells, a byte a cell, in version 1, and refuses another version or a reserved bit', () => {
    expect([PROP_STAMP_VERSION, PROP_STAMP_CELL_M]).toEqual([1, VOXEL_SIZE_M / PROP_SAMPLES_PER_AXIS]);
    expect(propStampCell(9, true, 1)).toBe(9 | PROP_STAMP_SOLID | 0x20);
    const bytes = encodePropStamp(THIN);
    const back = decodePropStamp(bytes);
    expect([back.lo, back.size, back.cells]).toEqual([THIN.lo, THIN.size, THIN.cells]);
    const other = bytes.slice();
    other[4] = 2;
    expect(() => decodePropStamp(other)).toThrow(/version 2/);
    const reserved = bytes.slice();
    reserved[reserved.length - 1] = reserved[reserved.length - 1]! | 0x40;
    expect(() => decodePropStamp(reserved)).toThrow(/reserved bit/);
    expect(() => checkPropStamp({ lo: [0, 0, 0], size: [2, 1, 1], cells: new Uint8Array(1) })).toThrow(/its box 2/);
    // The thin trunk's box: its crown (2 m across) by its height (4.9 m), in 0.125 m cells.
    expect(THIN.size).toEqual([16, 40, 16]);
  });
});

describe('a 0.15 m _COL trunk at scale 0.6 (0.09 m across), and at 0.3', () => {
  // At 0.6 the trunk's solid stamp cells (two a side: it touches both cells about its axis) are 0.15 m across, still
  // wider than the 0.125 m between a cell's samples; at 0.3 (0.045 m drawn, 0.075 m of solid cells) only the overlap
  // rule keeps a cell in every row.
  const CASES = [
    { name: 'yaw 0°', place: placeAt(TRUNK_AT, 0, 0.6), scale: 0.6 },
    { name: 'yaw 30°', place: placeAt(TRUNK_AT, 30, 0.6), scale: 0.6 },
    { name: 'yaw 45°', place: placeAt(TRUNK_AT, 45, 0.6), scale: 0.6 },
    { name: 'tilted 7° at yaw 30°', place: placeAt(TRUNK_AT, 30, 0.6, 7), scale: 0.6 },
    { name: 'scale 0.3 at yaw 30°', place: placeAt(TRUNK_AT, 30, 0.3), scale: 0.3 },
    { name: 'scale 0.3 tilted 7° at yaw 45°', place: placeAt(TRUNK_AT, 45, 0.3, 7), scale: 0.3 },
  ];
  /** The trunk's axis (m) at height y above its foot, for a placement. */
  const axisAt = (p: PropPlace, h: number): [number, number, number] => {
    const [x, y, z, w] = p.rotation;
    // The model's point (0, h / scale, 0) turned: the rotation's second column times h.
    return [p.position[0] + 2 * (x * y - z * w) * h, p.position[1] + (1 - 2 * (x * x + z * z)) * h, p.position[2] + 2 * (y * z + x * w) * h];
  };

  it('stamps a whole cell in every row from its foot to its crown, and only round its axis', () => {
    for (const c of CASES) {
      const cells = cellsOf(THIN, c.place);
      const whole = wholeOf(cells);
      const topRow = Math.floor(axisAt(c.place, THIN_TRUNK_TOP_M * c.scale)[1] / M);
      for (let row = GROUND_ROWS; row <= topRow; row++) {
        const inRow = whole.filter((w) => w[1] === row);
        expect(inRow.length, `${c.name}: whole cells in row ${row}`).toBeGreaterThan(0);
        // Each within a cell of where the trunk's axis passes through the row (a cell wide, two where it straddles).
        const ax = axisAt(c.place, (row + 0.5) * M - GROUND_M);
        for (const w of inRow) for (const a of [0, 2] as const) expect(Math.abs((w[a] + 0.5) * M - ax[a]), `${c.name}: row ${row} cell ${w}`).toBeLessThanOrEqual(M * 1.01 + 0.06);
      }
      // No whole cell outside the trunk: the crown has no _COL.
      expect(Math.max(...whole.map((w) => w[1])), c.name).toBeLessThanOrEqual(topRow);
    }
  });

  it('stops a ray at the trunk\'s height through the stamped cells, which passes without it', () => {
    for (const c of CASES) {
      const w = new World([cellsOf(THIN, c.place)]);
      const bare = new World([]);
      const ax = axisAt(c.place, 0.75 * c.scale / 0.6);
      for (const yaw of [0, 30, 45, 90, 137]) {
        const dir = [Math.cos(yaw * DEG), 0, Math.sin(yaw * DEG)];
        const from = [ax[0] - dir[0]! * 3, ax[1], ax[2] - dir[2]! * 3];
        const hit = w.ray(from, dir, 6);
        expect(hit, `${c.name}: the ray at ${yaw}° is stopped`).not.toBeNull();
        expect(Math.hypot((hit![0] + 0.5) * M - ax[0], (hit![2] + 0.5) * M - ax[2]), `${c.name}: stopped at the trunk, ${hit}`).toBeLessThanOrEqual(M * 1.5);
        expect(bare.ray(from, dir, 6), `${c.name}: the ray at ${yaw}° passes the bare ground`).toBeNull();
      }
    }
  });

  it('sends a walker round it on the walk graph', () => {
    for (const c of CASES) {
      const cells = cellsOf(THIN, c.place);
      const whole = new Set(wholeOf(cells).filter((w) => w[1] === GROUND_ROWS).map((w) => `${w[0]},${w[2]}`));
      const from: [number, number, number] = [TRUNK_AT[0] - 4, GROUND_M, TRUNK_AT[2]];
      const to: [number, number, number] = [TRUNK_AT[0] + 4, GROUND_M, TRUNK_AT[2]];
      const bare = new World([]).path(from, to);
      expect(bare.status).toBe('found');
      const bareCols: string[] = [];
      for (let k = 0; k < bare.cells.length; k += 3) bareCols.push(`${bare.cells[k]},${bare.cells[k + 2]}`);
      expect(bareCols.some((k) => whole.has(k)), `${c.name}: the bare path runs through the trunk's cells`).toBe(true);
      const p = new World([cells]).path(from, to);
      expect(p.status, c.name).toBe('found');
      for (let k = 0; k < p.cells.length; k += 3) expect(whole.has(`${p.cells[k]},${p.cells[k + 2]}`), `${c.name}: the path stands in a trunk cell`).toBe(false);
      expect(p.cost, `${c.name}: round, not through`).toBeGreaterThan(bare.cost);
    }
  });
});

describe('the test tree at its scales', () => {
  const DENSE = stampOf(testTreeGlb({ kind: 'dense' }));
  const AT: [number, number, number] = [8.2, GROUND_M, 8.4];

  it('keeps a 0.5× sapling\'s trunk: every row whole, its whole cells against the 1× stamp\'s within the edge allowance', () => {
    for (const yaw of [0, 30]) {
      const big = wholeOf(cellsOf(DENSE, placeAt(AT, yaw, 1))).length;
      const sapling = wholeOf(cellsOf(DENSE, placeAt(AT, yaw, 0.5)));
      // Volume goes with the cube of the scale: 1/8 of the 1× trunk's. A conservative overlap rounds each side out to
      // the cell boundaries, so the allowance is the cells a one-cell layer round the sapling's trunk box adds: its
      // turned box's cells (ceil + 1 a side) less the cells wholly inside it (floor a side).
      const side = (TEST_TREE.trunkSide * 0.5 * (Math.abs(Math.cos(yaw * DEG)) + Math.abs(Math.sin(yaw * DEG)))) / M;
      const height = (TEST_TREE.trunkHeight * 0.5) / M;
      const outer = (Math.ceil(side) + 1) ** 2 * (Math.ceil(height) + 1);
      const inner = Math.floor(side) ** 2 * Math.floor(height);
      const allowance = outer - inner;
      expect(Math.abs(sapling.length - big / 8), `yaw ${yaw}: ${sapling.length} whole against ${big} / 8, allowance ${allowance}`).toBeLessThanOrEqual(allowance);
      for (let row = GROUND_ROWS; row < GROUND_ROWS + height; row++) expect(sapling.some((w) => w[1] === row), `yaw ${yaw}: sapling row ${row}`).toBe(true);
    }
  });

  it('gives monotone cell counts and a crown height that follows the scale from 0.5 to 2.0', () => {
    let last = { whole: 0, all: 0 };
    for (let s = 0.5; s <= 2.0001; s += 0.25) {
      const cells = cellsOf(DENSE, placeAt(AT, 30, s));
      const now = { whole: wholeOf(cells).length, all: cells.size };
      expect(now.whole, `whole cells at ${s}`).toBeGreaterThanOrEqual(last.whole);
      expect(now.all, `cells at ${s}`).toBeGreaterThan(last.all);
      last = now;
      const top = Math.max(...[...cells.keys()].map((k) => parse(k)[1]));
      const crown = GROUND_M + TEST_TREE.top * s;
      // The crown's top cell holds the top of the crown (the sphere's last row of samples, within a cell).
      expect((top + 1) * M, `crown top at ${s}`).toBeGreaterThanOrEqual(crown - M);
      expect(top * M, `crown top at ${s}`).toBeLessThan(crown);
    }
  });

  it('follows a scale per axis', () => {
    const scale: [number, number, number] = [2, 1, 0.5];
    const cells = cellsOf(DENSE, placeAt(AT, 0, scale));
    const extent = (list: [number, number, number][], a: 0 | 1 | 2): number => (Math.max(...list.map((w) => w[a])) - Math.min(...list.map((w) => w[a])) + 1) * M;
    const whole = wholeOf(cells);
    const all = [...cells.keys()].map(parse);
    // The trunk 0.6 m by 4 m by 0.6 m and the crown 3 m round, each scaled: within a cell each side.
    for (const [a, want] of [[0, TEST_TREE.trunkSide * 2], [1, TEST_TREE.trunkHeight], [2, TEST_TREE.trunkSide * 0.5]] as const) {
      expect(extent(whole, a), `trunk on axis ${a}`).toBeGreaterThanOrEqual(want);
      expect(extent(whole, a), `trunk on axis ${a}`).toBeLessThanOrEqual(want + 2 * M);
    }
    for (const [a, want] of [[0, 3 * 2], [1, TEST_TREE.top], [2, 3 * 0.5]] as const) {
      expect(extent(all, a), `tree on axis ${a}`).toBeGreaterThanOrEqual(want - 2 * M);
      expect(extent(all, a), `tree on axis ${a}`).toBeLessThanOrEqual(want + 2 * M);
    }
  });
});

describe('crowns by their cards\' alpha', () => {
  const AT: [number, number, number] = [8, GROUND_M, 8];
  /** The cells of the crown's middle (well inside its 3 m box, 4 m to 7 m up). */
  const middle = (cells: Map<string, number>): number[] => [...cells].filter(([k]) => {
    const [x, y, z] = parse(k);
    return Math.abs((x + 0.5) * M - AT[0]) < 1 && Math.abs((z + 0.5) * M - AT[2]) < 1 && y * M >= GROUND_M + 4.5 && (y + 1) * M <= GROUND_M + 6.5;
  }).map(([, v]) => v);

  it('lets light through a sparse crown (30 % of its texels) by each cell\'s coverage, and a dense one stops it', () => {
    const sparse = cellsOf(stampOf(testTreeGlb({ kind: 'cards', mask: 0.3 })), placeAt(AT, 30, 1));
    const crown = [...sparse].filter(([k]) => parse(k)[1] * M >= GROUND_M + TEST_TREE.trunkHeight + M).map(([, v]) => v);
    expect(crown.length).toBeGreaterThan(50);
    for (const v of crown) {
      expect(valueShape(v)).toBeGreaterThan(0);
      expect(valueShape(v), 'a sparse crown cell').toBeLessThan(8);
      expect(valueMaterial(v), 'a crown cell takes the cover material').toBe(MATS.cover);
    }
    const w = new World([sparse]);
    for (const [k, v] of sparse) {
      const [x, y, z] = parse(k);
      if (valueShape(v) === SHAPE_FULL) continue;
      // Light by coverage: what passes is 1 − coverage, so under half the cell never stops it.
      const out = w.outputs(x, y, z);
      expect(out.light, `cell ${k}`).toBe(shapeDensity(valueShape(v)));
      expect(out.light).toBeLessThan(LIGHT_STOP_COVERAGE);
    }
    for (const dense of [stampOf(testTreeGlb({ kind: 'cards', mask: 1 })), stampOf(testTreeGlb({ kind: 'dense' }))]) {
      const cells = cellsOf(dense, placeAt(AT, 30, 1));
      const mid = middle(cells);
      expect(mid.length).toBeGreaterThan(20);
      for (const v of mid) expect(valueShape(v), 'a dense crown cell: whole or near whole').toBeGreaterThanOrEqual(13);
      const dw = new World([cells]);
      const hit = dw.ray([AT[0] - 3, GROUND_M + 5.5, AT[2] + 0.1], [1, 0, 0], 6);
      expect(hit, 'a ray through a dense crown is stopped').not.toBeNull();
    }
  });
});

describe('a model with no _COL', () => {
  it('is solid only where its drawn parts fill half a cell, and its cards never', () => {
    const lo = [0.03, 0.03, 0.03];
    const hi = [1.03, 0.98, 0.69];
    const s = stampOf(rockGlb(lo, hi, true));
    const h = PROP_STAMP_CELL_M / 4;
    // Sub-points (4 an axis a cell, at their middles) inside the box, per axis: the fill is their product of 64.
    const inAxis = (a: number, cell: number): number => {
      let n = 0;
      for (let k = 0; k < 4; k++) {
        const p = (cell * 4 + k + 0.5) * h;
        if (p >= lo[a]! && p < hi[a]!) n++;
      }
      return n;
    };
    let solid = 0;
    let cards = 0;
    for (let x = 0; x < s.size[0]; x++) for (let z = 0; z < s.size[2]; z++) for (let y = 0; y < s.size[1]; y++) {
      const c = s.cells[(x * s.size[2] + z) * s.size[1] + y]!;
      const [gx, gy, gz] = [s.lo[0] + x, s.lo[1] + y, s.lo[2] + z];
      const fill = inAxis(0, gx) * inAxis(1, gy) * inAxis(2, gz);
      expect((c & PROP_STAMP_SOLID) !== 0, `cell ${gx},${gy},${gz} filled ${fill}/64`).toBe(fill >= 32);
      if ((c & PROP_STAMP_SOLID) !== 0) solid++;
      if ((gx + 0.5) * PROP_STAMP_CELL_M > hi[0]! + 0.2 && (c & PROP_STAMP_COVER_MASK) > 0) cards++;
    }
    expect(solid).toBeGreaterThan(200);
    expect(cards, 'the fern\'s cards cover cells, none solid').toBeGreaterThan(20);
  });
});

describe('a model with _COL parts', () => {
  it('is solid in every cell its parts touch, by 5 mm too, and nowhere else', () => {
    // The part's faces lie 5 mm into their outer cells: no sub-point of those cells is inside it, only a face crosses.
    const lo = [0.12, 0.245, 0.37];
    const hi = [0.63, 0.755, 1.005];
    const s = stampOf(rockGlb([0, 0, 0], [1.25, 1.25, 1.25], false, { min: lo, max: hi }));
    const touches = (a: number, cell: number): boolean => cell * PROP_STAMP_CELL_M < hi[a]! && (cell + 1) * PROP_STAMP_CELL_M > lo[a]!;
    let solid = 0;
    for (let x = 0; x < s.size[0]; x++) for (let z = 0; z < s.size[2]; z++) for (let y = 0; y < s.size[1]; y++) {
      const c = s.cells[(x * s.size[2] + z) * s.size[1] + y]!;
      const [gx, gy, gz] = [s.lo[0] + x, s.lo[1] + y, s.lo[2] + z];
      expect((c & PROP_STAMP_SOLID) !== 0, `cell ${gx},${gy},${gz}`).toBe(touches(0, gx) && touches(1, gy) && touches(2, gz));
      if ((c & PROP_STAMP_SOLID) !== 0) solid++;
    }
    // 0.12–0.63 touches cells 0–5, 0.245–0.755 cells 1–6, 0.37–1.005 cells 2–8.
    expect(solid).toBe(6 * 6 * 7);
  });
});

describe('one placement, the same bytes', () => {
  const tree = stampOf(testTreeGlb({ kind: 'cards', mask: 0.3 }));
  const rock = stampOf(rockGlb([0, 0, 0], [1.7, 1.1, 1.3]));
  const PLACED: { stamp: PropStamp; place: PropPlace }[] = [
    { stamp: THIN, place: placeAt([9.1, GROUND_M, 15.7], 30, 0.6, 7) },
    { stamp: tree, place: placeAt([15.4, GROUND_M, 16.3], 117, [1.2, 0.9, 1.1]) },
    { stamp: rock, place: placeAt([16.6, GROUND_M - 0.3, 15.2], 45, 1.5, -11) },
    { stamp: tree, place: placeAt([14.9, GROUND_M, 17.8], 250, 0.7) },
  ];
  const CHUNKS: [number, number, number][] = [];
  for (let cx = 0; cx <= 1; cx++) for (let cz = 0; cz <= 1; cz++) CHUNKS.push([cx, 0, cz]);

  /** Every chunk's planes after the placements in `order`, the chunks in `chunks` order. */
  const write = (order: readonly number[], chunks: readonly [number, number, number][]): Map<string, DenseChunk> => {
    const out = new Map<string, DenseChunk>();
    for (const [cx, cy, cz] of chunks) {
      const ch = createDenseChunk(grid);
      for (const i of order) resamplePropStampInto(ch, grid, cx, cy, cz, PLACED[i]!.stamp, PLACED[i]!.place, MATS);
      out.set(`${cx},${cy},${cz}`, ch);
    }
    return out;
  };

  it('in any order of placements and chunks, and in a worker running the built module', async () => {
    const a = write([0, 1, 2, 3], CHUNKS);
    const b = write([3, 1, 0, 2], [...CHUNKS].reverse());
    let cells = 0;
    for (const [k, ch] of a) {
      expect(b.get(k), k).toEqual(ch);
      cells += ch.role.reduce((n, r) => n + (r === 0 ? 0 : 1), 0);
    }
    expect(cells).toBeGreaterThan(300);
    // The package built as one module, run in a worker_threads worker on the stamps' bytes.
    const built = await esbuild.build({
      stdin: {
        contents: `
          import { parentPort, workerData } from 'node:worker_threads';
          import { chunkGrid, createDenseChunk, decodePropStamp, resamplePropStampInto } from './packages/voxel/src/index.ts';
          const grid = chunkGrid(32);
          const out = [];
          for (const [cx, cy, cz] of workerData.chunks) {
            const ch = createDenseChunk(grid);
            for (const p of workerData.placed) resamplePropStampInto(ch, grid, cx, cy, cz, decodePropStamp(p.stamp), p.place, workerData.mats);
            out.push([cx + ',' + cy + ',' + cz, ch]);
          }
          parentPort.postMessage(out);`,
        resolveDir: REPO,
        loader: 'ts',
      },
      bundle: true,
      platform: 'node',
      format: 'esm',
      target: 'node22',
      write: false,
      logLevel: 'warning',
    });
    const code = built.outputFiles[0]!.text;
    const fromWorker = await new Promise<[string, DenseChunk][]>((resolve, reject) => {
      const w = new Worker(new URL(`data:text/javascript,${encodeURIComponent(code)}`), {
        workerData: { chunks: CHUNKS, placed: [2, 0, 3, 1].map((i) => ({ stamp: encodePropStamp(PLACED[i]!.stamp), place: PLACED[i]!.place })), mats: MATS },
      });
      w.once('message', (m: [string, DenseChunk][]) => {
        void w.terminate();
        resolve(m);
      });
      w.once('error', reject);
    });
    expect(fromWorker.length).toBe(CHUNKS.length);
    for (const [k, ch] of fromWorker) {
      const mine = a.get(k)!;
      expect(new Uint16Array(ch.material), k).toEqual(mine.material);
      expect(new Uint8Array(ch.role), k).toEqual(mine.role);
      expect(new Uint8Array(ch.shape), k).toEqual(mine.shape);
    }
  }, 60_000);
});

