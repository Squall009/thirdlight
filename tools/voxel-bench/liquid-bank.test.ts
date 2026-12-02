/**
 * The liquid's tops carried under their banks (derived-liquid-bank.ts), judged against the ground the soft terrain
 * mesher draws (each chunk's derived `ground`, the same derive): on the town's ponds, the bench lake's bowl dug into
 * the 8 km world and filled to its level, the bench river written into that world's flat ground, and the world's sea
 * at its beach in the west valley (the open water filled to the sea's level from the bay). A point is under the
 * ground when a vertical line up from it crosses the drawn ground an odd number of times within 16 cells.
 */
import { splineVoxelDefinition, type SceneVoxelSpline } from '@thirdlight/project-model';
import {
  applyEdit,
  canonicalEditCommand,
  chunkGrid,
  createDenseChunk,
  createWorldStore,
  deriveFromStore,
  deriveSectionFromStore,
  emptyWorldRecord,
  isFillRole,
  isLiquidRole,
  joinLiquid,
  levelFill,
  LIQUID_BANK_RINGS,
  LIQUID_FACE,
  LIQUID_STEPS_PER_CELL,
  liquidQuad,
  POSITION_STEPS_PER_CELL,
  rewriteInWorld,
  sectionGrid,
  sectionLocalOrigin,
  SPLINE_WRITER,
  SURFACE_VERTEX_BYTES,
  valueMaterial,
  valueOf,
  valueRole,
  valueShape,
  valueWetness,
  WORLD_RULES,
  writeCells,
  type LiquidPart,
  type PaletteStore,
  type SurfaceBuffer,
} from '@thirdlight/voxel';
import { describe, expect, it } from 'vitest';
import { BENCH_SEA, BENCH_WATER_ID, lakeBowlStroke, WATER_LAKE, WATER_RIVER } from './bench-water';
import { farWorldChunks } from './far-world';
import { townWorld } from './town';
import { loadAreaCached } from './world-cache';

const grid = chunkGrid(32);
const E = grid.edge;
const S = LIQUID_STEPS_PER_CELL;
type Chunk = readonly [number, number, number];
/** How far under a surface a point is read for "meets or passes under the ground" (cells): the waterline itself. */
const EPS = 1 / 32;
/** How far a carried top may run under ground past the nearest place its water shows (cells). */
const UNDER_MARGIN = 1.5;
/** How far a river's waterline may lie from the line its half width draws (cells). */
const RIVER_WATERLINE_SLACK = 0.25;

function box(x0: number, x1: number, y0: number, y1: number, z0: number, z1: number): Chunk[] {
  const out: Chunk[] = [];
  for (let x = x0; x <= x1; x++) for (let y = y0; y <= y1; y++) for (let z = z0; z <= z1; z++) out.push([x, y, z]);
  return out;
}

/** The 8 km world's chunks of `chunks` and one round them, as the benches put them back. */
function farArea(chunks: readonly Chunk[]): PaletteStore {
  const s = createWorldStore(grid);
  const all = new Map<string, Chunk>();
  for (const [x, y, z] of chunks) for (const c of box(x - 1, x + 1, y - 1, y + 1, z - 1, z + 1)) all.set(c.join(','), c);
  for (const [k, cells] of farWorldChunks([...all.values()])) {
    const [cx, cy, cz] = k.split(',').map(Number) as [number, number, number];
    if (typeof cells !== 'number') {
      s.importChunk(cx, cy, cz, cells);
      continue;
    }
    const d = createDenseChunk(grid);
    d.material.fill(valueMaterial(cells));
    d.role.fill(valueRole(cells));
    d.shape.fill(valueShape(cells));
    d.wetness.fill(valueWetness(cells));
    s.importChunk(cx, cy, cz, d);
  }
  return s;
}

/** Water filled to `levelM` from `seedM` within `reachM`, as a water body's fill writes it (metres; the store's cells). */
function fill(s: PaletteStore, seedM: readonly number[], levelM: number, reachM: number): number {
  const r = { material: 0, role: 0, shape: 0, wetness: 0 };
  const f = levelFill({ seed: [Math.floor(seedM[0]! * 2), Math.floor(seedM[1]! * 2), Math.floor(seedM[2]! * 2)], level: levelM * 2, material: BENCH_WATER_ID, reach: reachM * 2 }, { value: (x, y, z) => valueOf(s.voxelAt(x, y, z, r)) });
  writeCells(s, 0, { cells: f.cells, values: f.values });
  return f.values.length;
}

/** The drawn ground of some chunks: its triangles binned by the cell column (world cells) their box covers. */
class Ground {
  private readonly bins = new Map<string, number[]>();
  private readonly tris: number[] = [];

  add(g: SurfaceBuffer, [cx, cy, cz]: Chunk): void {
    const d = new DataView(g.vertices.buffer, g.vertices.byteOffset, g.vertices.byteLength);
    const P = POSITION_STEPS_PER_CELL;
    const at = (v: number, k: number): number => d.getUint16(v * SURFACE_VERTEX_BYTES + 2 * k, true) / P + ([cx, cy, cz][k]! * E - 1);
    for (let t = 0; t < g.indices.length; t += 3) {
      const base = this.tris.length;
      for (let k = 0; k < 3; k++) {
        const v = g.indices[t + k]!;
        this.tris.push(at(v, 0), at(v, 1), at(v, 2));
      }
      const xs = [this.tris[base]!, this.tris[base + 3]!, this.tris[base + 6]!];
      const zs = [this.tris[base + 2]!, this.tris[base + 5]!, this.tris[base + 8]!];
      for (let x = Math.floor(Math.min(...xs)); x <= Math.floor(Math.max(...xs)); x++)
        for (let z = Math.floor(Math.min(...zs)); z <= Math.floor(Math.max(...zs)); z++) {
          const key = `${x},${z}`;
          const b = this.bins.get(key);
          if (b === undefined) this.bins.set(key, [base]);
          else b.push(base);
        }
    }
  }

  /**
   * The drawn surface's crossings of the vertical line at (x, z) between y − 16 and y + 16: height and whether the
   * triangle faces up (its winding's normal).
   */
  private crossings(x: number, y: number, z: number): Array<{ h: number; up: boolean }> {
    const out: Array<{ h: number; up: boolean }> = [];
    const T = this.tris;
    for (const b of this.bins.get(`${Math.floor(x)},${Math.floor(z)}`) ?? []) {
      const [ax, ay, az, bx, by, bz, qx, qy, qz] = [T[b]!, T[b + 1]!, T[b + 2]!, T[b + 3]!, T[b + 4]!, T[b + 5]!, T[b + 6]!, T[b + 7]!, T[b + 8]!];
      const det = (bz - qz) * (ax - qx) + (qx - bx) * (az - qz);
      if (Math.abs(det) < 1e-12) continue;
      const l1 = ((bz - qz) * (x - qx) + (qx - bx) * (z - qz)) / det;
      const l2 = ((qz - az) * (x - qx) + (ax - qx) * (z - qz)) / det;
      const l3 = 1 - l1 - l2;
      if (l1 < 0 || l2 < 0 || l3 < 0) continue;
      const h = l1 * ay + l2 * by + l3 * qy;
      // The normal's y of (b − a) × (q − a).
      const ny = (bz - az) * (qx - ax) - (bx - ax) * (qz - az);
      if (Math.abs(h - y) <= 16) out.push({ h, up: ny > 0 });
    }
    return out;
  }

  /** The highest drawn surface over column point (x, z) within 16 cells of y (diagnostics), or −Infinity. */
  heightAt(x: number, y: number, z: number): number {
    return Math.max(-Infinity, ...this.crossings(x, y, z).map((c) => c.h));
  }

  /** Whether point (x, y, z) (world cells) lies in the ground: the nearest drawn surface over it faces up. */
  under(x: number, y: number, z: number): boolean {
    let best: { h: number; up: boolean } | null = null;
    for (const c of this.crossings(x, y, z)) if (c.h >= y && (best === null || c.h < best.h)) best = c;
    return best !== null && best.up;
  }
}

/** A drawn top: its cell (world x, z), its surface (world steps) and whether it is carried under a bank. */
interface Top {
  readonly x: number;
  readonly z: number;
  readonly h: number;
  readonly bank: boolean;
}

interface Checked {
  tops: number;
  banks: number;
  /** Edges of the drawn tops toward natural ground in their row, and those whose waterline is not under the ground. */
  edges: number;
  /** Each such edge: where, how far out from the liquid's own tops (rings), how far the ground there lies over the surface (cells). */
  openEdges: Array<{ at: string; ring: number; over: number }>;
  /** Water cells with natural ground beside them, and those whose water ends before it reaches under the ground. */
  shores: number;
  /** Each such column: where, and how far out its water reaches (rings) before it ends. */
  gaps: Array<{ at: string; ring: number }>;
  /** Samples of carried tops under the ground, and those further than the margin from where their water shows. */
  underSamples: number;
  farUnder: string[];
  /** The drawn ground and tops, and the checked area (world cells: x0, x1, z0, z1), for the waterline's shape. */
  ground: Ground;
  drawn: readonly Top[];
  bounds: readonly number[];
}

/** Derives `chunks` (each with its ground) and checks the drawn tops of `inner` against the ground of all of them. */
function check(s: PaletteStore, chunks: readonly Chunk[], inner: (c: Chunk) => boolean): Checked {
  const ground = new Ground();
  const tops: Top[] = [];
  const bounds = [Infinity, -Infinity, Infinity, -Infinity];
  const out: Checked = { tops: 0, banks: 0, edges: 0, openEdges: [], shores: 0, gaps: [], underSamples: 0, farUnder: [], ground, drawn: tops, bounds };
  for (const c of chunks) {
    const d = deriveFromStore(s, c[0], c[1], c[2], WORLD_RULES);
    ground.add(d.ground, c);
    ground.add(d.base, c);
    if (!inner(c)) continue;
    bounds[0] = Math.min(bounds[0]!, c[0] * E);
    bounds[1] = Math.max(bounds[1]!, c[0] * E + E);
    bounds[2] = Math.min(bounds[2]!, c[2] * E);
    bounds[3] = Math.max(bounds[3]!, c[2] * E + E);
    const l: LiquidPart | null | undefined = d.liquid;
    for (let k = 0; k < (l?.count ?? 0); k++) {
      const q = liquidQuad(l!, k);
      if (q.face !== LIQUID_FACE.py) continue;
      for (let x = q.min[0] / S; x < q.max[0] / S; x++)
        for (let z = q.min[2] / S; z < q.max[2] / S; z++) tops.push({ x: c[0] * E + x, z: c[2] * E + z, h: c[1] * E * S + q.min[1], bank: q.bank });
    }
  }
  const r = { material: 0, role: 0, shape: 0, wetness: 0 };
  const drawn = new Map<string, Top>();
  for (const t of tops) drawn.set(`${t.x},${t.z},${t.h}`, t);
  const covers = (x: number, z: number, h: number): boolean => drawn.has(`${Math.floor(x)},${Math.floor(z)},${h}`);
  /** Natural ground in the row of a surface `h` steps high: where the drawn water meets a bank. */
  const bankCell = (x: number, z: number, h: number): boolean => {
    s.voxelAt(x, Math.ceil(h / S) - 1, z, r);
    return r.material !== 0 && isFillRole(r.role);
  };
  /** How many cells out from the liquid's own tops a drawn top lies (0: its own; Chebyshev, as the rings grow). */
  const ringOf = (t: Top): number => {
    for (let k = 0; k <= LIQUID_BANK_RINGS + 1; k++)
      for (let a = -k; a <= k; a++) for (let b = -k; b <= k; b++) {
        const o = drawn.get(`${t.x + a},${t.z + b},${t.h}`);
        if (o !== undefined && !o.bank) return k;
      }
    return Infinity;
  };
  const inside = (x: number, z: number): boolean => x >= bounds[0]! + 4 && x < bounds[1]! - 4 && z >= bounds[2]! + 4 && z < bounds[3]! - 4;
  const SIDES = [[1, 0], [-1, 0], [0, 1], [0, -1]] as const;
  for (const t of tops) {
    if (t.bank) out.banks++;
    else out.tops++;
    const y = t.h / S - EPS;
    for (const [dx, dz] of SIDES) {
      const nx = t.x + dx;
      const nz = t.z + dz;
      if (!inside(nx, nz) || drawn.has(`${nx},${nz},${t.h}`) || !bankCell(nx, nz, t.h)) continue;
      // An open edge of the drawn top against a bank: its waterline must lie in or under the ground drawn there.
      out.edges++;
      for (const f of [0.2, 0.5, 0.8]) {
        const ex = dx > 0 ? t.x + 1 : dx < 0 ? t.x : t.x + f;
        const ez = dz > 0 ? t.z + 1 : dz < 0 ? t.z : t.z + f;
        if (!ground.under(ex, y, ez)) {
          out.openEdges.push({ at: `${ex},${(t.h / S).toFixed(3)},${ez}`, ring: ringOf(t), over: ground.heightAt(ex, y, ez) - t.h / S });
          break;
        }
      }
    }
    if (t.bank) continue;
    s.voxelAt(t.x, Math.ceil(t.h / S) - 1, t.z, r);
    if (!isLiquidRole(r.role)) continue;
    for (const [dx, dz] of SIDES) {
      if (!inside(t.x + dx, t.z + dz) || !bankCell(t.x + dx, t.z + dz, t.h)) continue;
      // A shore column: walking out from its middle toward the bank, the drawn water reaches under the ground first.
      out.shores++;
      // Over drawn water all the way out (a rib of ground under the surface between two waters) is no gap either.
      let ok = true;
      let gapRing = 0;
      for (let d = 0; d <= (LIQUID_BANK_RINGS + 1) * 8; d++) {
        const px = t.x + 0.5 + (dx * d) / 8;
        const pz = t.z + 0.5 + (dz * d) / 8;
        if (ground.under(px, y, pz)) break;
        if (!covers(px, pz, t.h)) {
          ok = false;
          gapRing = Math.floor(Math.abs(dx * (px - t.x - 0.5) + dz * (pz - t.z - 0.5)) - 0.5);
          break;
        }
      }
      if (!ok) out.gaps.push({ at: `${t.x},${(t.h / S).toFixed(3)},${t.z} toward ${dx},${dz}`, ring: gapRing });
    }
  }
  // Where each drawn top shows (4 × 4 samples a cell), then how far a carried top runs under the ground past them.
  const shows = new Set<string>();
  const sample = (t: Top, f: (px: number, pz: number) => void): void => {
    for (let i = 0; i < 4; i++) for (let j = 0; j < 4; j++) f(t.x + (i + 0.5) / 4, t.z + (j + 0.5) / 4);
  };
  for (const t of tops) sample(t, (px, pz) => {
    if (!ground.under(px, t.h / S + EPS, pz)) shows.add(`${Math.floor(px * 4)},${Math.floor(pz * 4)},${t.h}`);
  });
  const reach = Math.ceil(UNDER_MARGIN * 4);
  for (const t of tops) {
    if (!t.bank || !inside(t.x, t.z)) continue;
    sample(t, (px, pz) => {
      if (!ground.under(px, t.h / S + EPS, pz)) return;
      out.underSamples++;
      const qx = Math.floor(px * 4);
      const qz = Math.floor(pz * 4);
      for (let a = -reach; a <= reach; a++) for (let b = -reach; b <= reach; b++) if (Math.hypot(a, b) <= UNDER_MARGIN * 4 && shows.has(`${qx + a},${qz + b},${t.h}`)) return;
      out.farUnder.push(`${px},${(t.h / S).toFixed(3)},${pz}`);
    });
  }
  return out;
}

/** The area's chunks less its outer ring (they lack the apron a derive reads), and the inner of those (checked). */
function rings(x0: number, x1: number, y0: number, y1: number, z0: number, z1: number): { chunks: Chunk[]; inner: (c: Chunk) => boolean } {
  return { chunks: box(x0, x1, y0, y1, z0, z1), inner: ([x, , z]) => x > x0 && x < x1 && z > z0 && z < z1 };
}

function expectReached(name: string, t: Checked, least: { shores: number }, gentle = false): void {
  console.log(`${name}: ${t.tops} tops, ${t.banks} carried under a bank, ${t.edges} open edges against a bank (${t.openEdges.length} not under the ground), ${t.shores} shore columns (${t.gaps.length} with a gap), ${t.underSamples} samples under the ground (${t.farUnder.length} past ${UNDER_MARGIN} cells of the shown water)`);
  expect(t.shores, `${name}: shore columns checked`).toBeGreaterThan(least.shores);
  expect(t.banks, `${name}: tops carried under a bank`).toBeGreaterThan(0);
  expect(t.farUnder.slice(0, 5), `${name}: a carried top runs under the ground past the margin`).toEqual([]);
  // A shore gentler than the rings can carry (a beach rising less than a cell over them) keeps its waterline at the
  // last ring, over ground still under the surface: what is left must be exactly that, never a cell's edge nearer in.
  const open = gentle ? t.openEdges.filter((e) => e.ring !== LIQUID_BANK_RINGS || e.over >= 0) : t.openEdges;
  const gaps = gentle ? t.gaps.filter((g) => g.ring < LIQUID_BANK_RINGS) : t.gaps;
  if (gentle) console.log(`${name}: ${t.openEdges.length} edges and ${t.gaps.length} columns end at the last ring over ground ${Math.min(...t.openEdges.map((e) => -e.over)).toFixed(3)} … ${Math.max(...t.openEdges.map((e) => -e.over)).toFixed(3)} cells under the surface`);
  expect(open.slice(0, 5), `${name}: a drawn top ends at a cell's edge in the open`).toEqual([]);
  expect(gaps.slice(0, 5), `${name}: a shore column's water stops short of the ground`).toEqual([]);
}

/**
 * Where a river's water meets its banks, measured across its course: the drawn ground sampled every quarter cell
 * over the checked area (4 cells in from its sides), each crossing of the water's own surface between two samples
 * found by interpolation, kept where it lies within 3 cells of the river's edge and 3 m or more from the course's
 * ends (which stop square), and measured to the course's line: how far past the half width it lies (cells).
 */
function riverWaterline(t: Checked, samples: readonly number[]): { at: string; past: number }[] {
  const own = new Map<number, number>();
  for (const d of t.drawn) if (!d.bank) own.set(d.h, (own.get(d.h) ?? 0) + 1);
  const h = [...own].sort((a, b) => b[1] - a[1])[0]![0] / S;
  const C = 2;
  // The course's line in cells, and its length to each sample.
  const pts: number[][] = [];
  for (let i = 0; i < samples.length; i += 4) pts.push([samples[i]! * C, samples[i + 2]! * C, (samples[i + 3]! * C) / 2]);
  const along = [0];
  for (let i = 1; i < pts.length; i++) along.push(along[i - 1]! + Math.hypot(pts[i]![0]! - pts[i - 1]![0]!, pts[i]![1]! - pts[i - 1]![1]!));
  const total = along[along.length - 1]!;
  const near = (x: number, z: number): { d: number; half: number; s: number } => {
    let best = { d: Infinity, half: 0, s: 0 };
    for (let i = 0; i + 1 < pts.length; i++) {
      const [ax, az, ah] = pts[i]!;
      const [bx, bz, bh] = pts[i + 1]!;
      const dx = bx! - ax!;
      const dz = bz! - az!;
      const u = Math.max(0, Math.min(1, ((x - ax!) * dx + (z - az!) * dz) / (dx * dx + dz * dz)));
      const d = Math.hypot(ax! + dx * u - x, az! + dz * u - z);
      if (d < best.d) best = { d, half: ah! + (bh! - ah!) * u, s: along[i]! + (along[i + 1]! - along[i]!) * u };
    }
    return best;
  };
  const [x0, x1, z0, z1] = [t.bounds[0]! + 4, t.bounds[1]! - 4, t.bounds[2]! + 4, t.bounds[3]! - 4];
  const Q = 4;
  const nx = (x1 - x0) * Q + 1;
  const nz = (z1 - z0) * Q + 1;
  const f = new Float64Array(nx * nz);
  for (let i = 0; i < nx; i++) for (let j = 0; j < nz; j++) f[i * nz + j] = t.ground.heightAt(x0 + i / Q, h, z0 + j / Q) - h;
  const out: { at: string; past: number }[] = [];
  const cross = (i: number, j: number, di: number, dj: number): void => {
    const a = f[i * nz + j]!;
    const b = f[(i + di) * nz + j + dj]!;
    if (!Number.isFinite(a) || !Number.isFinite(b) || a >= 0 === b >= 0) return;
    const u = a / (a - b);
    const x = x0 + (i + di * u) / Q;
    const z = z0 + (j + dj * u) / Q;
    const n = near(x, z);
    if (Math.abs(n.d - n.half) > 3 || n.s < 6 || n.s > total - 6) return;
    out.push({ at: `${x.toFixed(2)},${z.toFixed(2)}`, past: n.d - n.half });
  };
  for (let i = 0; i < nx; i++)
    for (let j = 0; j < nz; j++) {
      if (i + 1 < nx) cross(i, j, 1, 0);
      if (j + 1 < nz) cross(i, j, 0, 1);
    }
  return out;
}

describe('water runs to its banks: the liquid\'s tops carried under the drawn ground', () => {
  it('the town\'s ponds', { timeout: 120_000 }, () => {
    const s = createWorldStore(grid);
    loadAreaCached(townWorld({ footprint: 256 }).grids[0]!, s, 0, 0, 256, 256);
    const a = rings(0, 7, -1, 0, 0, 7);
    expectReached('town ponds', check(s, a.chunks, a.inner), { shores: 100 });
  });

  it('the bench lake\'s bowl dug into the 8 km world and filled to its level', { timeout: 120_000 }, () => {
    const a = rings(9, 12, -1, 0, -2, 1);
    const s = farArea(a.chunks);
    expect(applyEdit({ store: () => s }, canonicalEditCommand(lakeBowlStroke() as never)).cells).toBeGreaterThan(1000);
    expect(fill(s, WATER_LAKE.seed, WATER_LAKE.level, WATER_LAKE.reach)).toBeGreaterThan(1000);
    expectReached('bench lake', check(s, a.chunks, a.inner), { shores: 100 });
  });

  it('the bench river written into the 8 km world\'s flat ground', { timeout: 120_000 }, () => {
    const a = rings(8, 11, -1, 0, -8, -4);
    const s = farArea(a.chunks);
    const spline: SceneVoxelSpline = { sceneId: 'scene-main', entityId: 'river', position: WATER_RIVER.at, worlds: ['far'], spline: { points: WATER_RIVER.points.map((p) => ({ at: [...p] })), width: WATER_RIVER.width, voxels: { kind: 'river', material: BENCH_WATER_ID } } as never };
    const def = splineVoxelDefinition(spline, [])!;
    rewriteInWorld(SPLINE_WRITER, s, emptyWorldRecord(grid), def);
    const t = check(s, a.chunks, a.inner);
    expectReached('bench river', t, { shores: 100 });
    // The waterline follows the course's curve, never the cells' rows: every crossing of the surface by the drawn
    // ground lies within a quarter cell of the line its half width draws (a waterline stepped along the cells wanders
    // half a cell and more either side of it).
    const line = riverWaterline(t, def.samples);
    const past = line.map((p) => p.past).sort((p, q) => p - q);
    console.log(`bench river waterline: ${line.length} crossings, ${past[0]?.toFixed(3)} … ${past[past.length - 1]?.toFixed(3)} cells past the half width (median ${past[past.length >> 1]?.toFixed(3)})`);
    expect(line.length, 'waterline crossings measured').toBeGreaterThan(200);
    expect(line.filter((p) => Math.abs(p.past) > RIVER_WATERLINE_SLACK).slice(0, 5)).toEqual([]);
  });

  it('the world\'s sea at its beach in the west valley', { timeout: 120_000 }, () => {
    // The beach rises through the sea's level (24 m) between x −4000 and −3960 m about z 2660 m.
    const a = rings(-252, -248, 1, 1, 164, 168);
    const s = farArea(a.chunks);
    expect(fill(s, [-4010, BENCH_SEA.level - 1, 2675], BENCH_SEA.level, 24)).toBeGreaterThan(1000);
    expectReached('sea beach', check(s, a.chunks, a.inner), { shores: 50 }, true);
  });

  it('carries the same tops whatever order the chunks derive in, and a chunk\'s 16³ sections carry the chunk\'s', { timeout: 120_000 }, () => {
    const a = rings(9, 12, -1, 0, -2, 1);
    const s = farArea(a.chunks);
    applyEdit({ store: () => s }, canonicalEditCommand(lakeBowlStroke() as never));
    fill(s, WATER_LAKE.seed, WATER_LAKE.level, WATER_LAKE.reach);
    const inner = a.chunks.filter(a.inner);
    const bytes = (c: Chunk): string => {
      const l = deriveFromStore(s, c[0], c[1], c[2], WORLD_RULES).liquid;
      return l == null ? '' : Buffer.from(l.quads).toString('hex') + '/' + Buffer.from(l.vertices).toString('hex');
    };
    const forward = inner.map(bytes);
    const backward = [...inner].reverse().map(bytes).reverse();
    expect(backward).toEqual(forward);
    let banks = 0;
    const sections = sectionGrid(16);
    for (const c of inner) {
      const whole = deriveFromStore(s, c[0], c[1], c[2], WORLD_RULES).liquid;
      const parts: Array<LiquidPart | null | undefined> = [];
      for (let id = 0; id < 8; id++) {
        const [ox, oy, oz] = sectionLocalOrigin(E, 16, id);
        parts.push(deriveSectionFromStore(s, sections, c[0] * 2 + ox / 16, c[1] * 2 + oy / 16, c[2] * 2 + oz / 16, WORLD_RULES).liquid);
      }
      const joined = joinLiquid(parts, (id) => sectionLocalOrigin(E, 16, id));
      const cellsOf = (l: LiquidPart | null | undefined, bank: boolean): string[] => {
        const out: string[] = [];
        for (let k = 0; k < (l?.count ?? 0); k++) {
          const q = liquidQuad(l!, k);
          if (q.bank !== bank) continue;
          for (let x = q.min[0]; x < Math.max(q.max[0], q.min[0] + 1); x += S) for (let z = q.min[2]; z < Math.max(q.max[2], q.min[2] + 1); z += S) out.push(`${q.face}:${x}:${q.min[1]}:${z}:${q.max[1]}:${q.material}`);
        }
        return out.sort();
      };
      expect(cellsOf(joined, true), `chunk ${c.join(',')}: carried tops by section`).toEqual(cellsOf(whole, true));
      banks += cellsOf(whole, true).length;
    }
    expect(banks).toBeGreaterThan(100);
  });
});
