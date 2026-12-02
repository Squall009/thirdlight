/**
 * The terrain mesher draws natural ground soft (terrain-mesher.ts, terrain-soft.ts), on the 8 km world's own cells
 * (far-world.ts, the realistic generator the pictures' town stands in): the rolling hills east of the town, the
 * cave the lighting bench digs into the massif's foot and the lake bowl the bench water digs into the flat ground,
 * each dug by its own stroke as the benches send it. Construction keeps its edges (its surface is base-surface.ts's).
 */
import { describe, expect, it } from 'vitest';
import {
  applyEdit,
  canonicalEditCommand,
  chunkGrid,
  createDenseChunk,
  createWorldStore,
  deriveFromStore,
  isFillRole,
  POSITION_STEPS_PER_CELL,
  shapeDensity,
  SURFACE_ISO,
  SURFACE_VERTEX_BYTES,
  TERRAIN_RULES,
  valueMaterial,
  valueRole,
  valueShape,
  valueWetness,
  type PaletteStore,
  type SurfaceBuffer,
  type VoxelRecord,
} from '@thirdlight/voxel';
import { lakeBowlStroke } from './bench-water';
import { farWorldChunks } from './far-world';
import { CAVE as CAVE_DIG, caveStroke } from './lighting-cameras';

const grid = chunkGrid(32);
const E = grid.edge;
type Chunk = readonly [number, number, number];

function box(x0: number, x1: number, y0: number, y1: number, z0: number, z1: number): Chunk[] {
  const out: Chunk[] = [];
  for (let x = x0; x <= x1; x++) for (let y = y0; y <= y1; y++) for (let z = z0; z <= z1; z++) out.push([x, y, z]);
  return out;
}

/** The generated world's chunks of `chunks` and one round them (the derive's apron), with `stroke` dug as the bench digs it. */
function area(chunks: readonly Chunk[], stroke: Record<string, unknown> | null): PaletteStore {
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
  if (stroke !== null) expect(applyEdit({ store: () => s }, canonicalEditCommand(stroke as never)).cells).toBeGreaterThan(1000);
  return s;
}

/** A surface's vertices in world cells (a chunk's positions count from a cell below it) and their unit normals. */
function vertices(g: SurfaceBuffer, [cx, cy, cz]: Chunk): Array<{ p: [number, number, number]; key: string; n: [number, number, number] }> {
  const d = new DataView(g.vertices.buffer, g.vertices.byteOffset, g.vertices.byteLength);
  const out: Array<{ p: [number, number, number]; key: string; n: [number, number, number] }> = [];
  for (let v = 0; v < g.vertexCount; v++) {
    const o = v * SURFACE_VERTEX_BYTES;
    const q = [d.getUint16(o, true), d.getUint16(o + 2, true), d.getUint16(o + 4, true)];
    // World position steps: exact integers, so a vertex two chunks share has one key.
    const w = [q[0]! + (cx * E - 1) * POSITION_STEPS_PER_CELL, q[1]! + (cy * E - 1) * POSITION_STEPS_PER_CELL, q[2]! + (cz * E - 1) * POSITION_STEPS_PER_CELL];
    const n = [d.getInt8(o + 8), d.getInt8(o + 9), d.getInt8(o + 10)];
    const len = Math.hypot(n[0]!, n[1]!, n[2]!) || 1;
    out.push({ p: w.map((s) => s / POSITION_STEPS_PER_CELL) as [number, number, number], key: w.join(','), n: n.map((c) => c / len) as [number, number, number] });
  }
  return out;
}

const angle = (a: readonly number[], b: readonly number[]): number => (Math.acos(Math.max(-1, Math.min(1, a[0]! * b[0]! + a[1]! * b[1]! + a[2]! * b[2]!))) * 180) / Math.PI;

interface Ground {
  /** Per chunk: its ground's vertices. */
  readonly chunks: Array<{ chunk: Chunk; g: SurfaceBuffer; v: ReturnType<typeof vertices> }>;
  /** Vertices in all, and positions held by more than one vertex of one chunk (a split crease). */
  readonly vertices: number;
  readonly split: number;
  /** Positions on a face between two chunks of the area, held by both chunks' grounds. */
  readonly shared: number;
  /** The most the normals at one position turn (degrees), within a chunk or between two. */
  readonly worstAtPosition: number;
  /** The angle between the normals at a triangle edge's two ends (degrees), every edge: its 99th percentile. */
  readonly edgeP99: number;
}

function ground(s: PaletteStore, chunks: readonly Chunk[]): Ground {
  const out: Ground['chunks'] = [];
  const at = new Map<string, Array<[number, number, number]>>();
  const owners = new Map<string, Set<string>>();
  let split = 0;
  const edges: number[] = [];
  for (const chunk of chunks) {
    const g = deriveFromStore(s, chunk[0], chunk[1], chunk[2], TERRAIN_RULES).ground;
    const v = vertices(g, chunk);
    out.push({ chunk, g, v });
    const own = new Set<string>();
    for (const x of v) {
      if (own.has(x.key)) split++;
      own.add(x.key);
      at.set(x.key, [...(at.get(x.key) ?? []), x.n]);
      owners.set(x.key, (owners.get(x.key) ?? new Set()).add(chunk.join(',')));
    }
    for (let t = 0; t < g.indices.length; t += 3) for (let k = 0; k < 3; k++) edges.push(angle(v[g.indices[t + k]!]!.n, v[g.indices[t + ((k + 1) % 3)]!]!.n));
  }
  let worst = 0;
  let shared = 0;
  for (const [key, ns] of at) {
    if (owners.get(key)!.size > 1) shared++;
    for (const a of ns) for (const b of ns) worst = Math.max(worst, angle(a, b));
  }
  edges.sort((a, b) => a - b);
  return { chunks: out, vertices: [...at.values()].reduce((n, a) => n + a.length, 0), split, shared, worstAtPosition: worst, edgeP99: edges[Math.floor(edges.length * 0.99)] ?? 0 };
}

const HILLS = box(24, 26, 0, 1, -10, -8);
const CAVE = box(-27, -24, 6, 8, 33, 36);
const LAKE = box(9, 12, -1, 0, -1, 0);
const areas = new Map<string, Ground>();
const of = (name: 'hills' | 'cave' | 'lake'): Ground => {
  let g = areas.get(name);
  if (g === undefined) {
    const [chunks, stroke] = name === 'hills' ? [HILLS, null] : name === 'cave' ? [CAVE, caveStroke() as unknown as Record<string, unknown>] : [LAKE, lakeBowlStroke()];
    areas.set(name, (g = ground(area(chunks, stroke), chunks)));
  }
  return g;
};

/** The most a dug ground's normals may turn along a hundredth of its triangle edges (degrees). */
const DUG_EDGE_P99_DEG = 35;

/** The farthest a drawn vertex may lie from the cells' trilinear surface (cells): within its own dual cube's reach. */
const MAX_OFF_CELLS = 0.75;

/** snorm8's rounding: two normals of one position made from equal bits agree exactly; this allows the bytes' step. */
const SAME_NORMAL_DEG = 1;

describe('natural ground drawn soft', () => {
  it('has no crease vertex over the hills, the cave and the lake\'s banks: one vertex a position, its normal turning with the ground', { timeout: 120_000 }, () => {
    for (const name of ['hills', 'cave', 'lake'] as const) {
      const g = of(name);
      console.log(`soft ground ${name}: ${g.vertices} vertices, ${g.split} split, ${g.shared} shared across chunk faces, worst at a position ${g.worstAtPosition.toFixed(1)}°, triangle edge p99 ${g.edgeP99.toFixed(1)}°`);
      expect(g.vertices, name).toBeGreaterThan(5000);
      expect(g.split, `${name}: positions held by two vertices of one chunk (a split crease)`).toBe(0);
    }
    // The hills are a heightfield of gentle slopes: their normals turn by at most a few degrees from vertex to vertex.
    // The dug ground turns with its round shapes (a 3 m tube's wall about 10° a vertex), never by a crease's jump
    // (split, its copies' faces turned 45° or more from their neighbours' in a hundredth of its edges; a lattice vertex at a dig's rim, whose normal reads its own four columns, turns up to about 30° from the soft fit's beside it).
    expect(of('hills').edgeP99).toBeLessThan(3);
    for (const name of ['cave', 'lake'] as const) expect(of(name).edgeP99, name).toBeLessThan(DUG_EDGE_P99_DEG);
  });

  it('draws the dug tube\'s steep lower walls without a comb: no ridge across the tube along its length', { timeout: 120_000 }, () => {
    // The tube is a sweep of balls along its axis: its wall's normal points away from the axis, turning along it only by
    // the balls' shallow scallops (well under 0.25). The column lattice on a steep wall (its columns stepping unevenly)
    // drew ridges a cell apart across the wall, its normals tipping 0.3 to 0.7 along the axis.
    const foot = [CAVE_DIG.foot[0] * 2, CAVE_DIG.axisY * 2, CAVE_DIG.foot[2] * 2];
    const into = [CAVE_DIG.into[0], 0, CAVE_DIG.into[1]];
    let wall = 0;
    let ridged = 0;
    for (const { v } of of('cave').chunks) for (const { p, n } of v) {
      const q = [p[0] - foot[0]!, p[1] - foot[1]!, p[2] - foot[2]!];
      const along = q[0]! * into[0]! + q[2]! * into[2]!;
      const r = [q[0]! - along * into[0]!, q[1]!, q[2]! - along * into[2]!];
      const radius = Math.hypot(r[0]!, r[1]!, r[2]!);
      // The wall well inside the hill, away from the mouth and the far end (cells along the axis), 15° to 75° below
      // the axis's level on either side.
      if (along < 6 || along > 44 || radius < 9 || radius > 14) continue;
      const below = (Math.asin(-r[1]! / radius) * 180) / Math.PI;
      if (below < 15 || below > 75) continue;
      wall++;
      if (Math.abs(n[0] * into[0]! + n[2] * into[2]!) > 0.25) ridged++;
    }
    expect(wall).toBeGreaterThan(500);
    expect(ridged, `of ${wall} lower-wall vertices`).toBe(0);
  });

  it('keeps normals continuous across chunk faces: a vertex two chunks share has one normal in both', { timeout: 120_000 }, () => {
    for (const name of ['hills', 'cave', 'lake'] as const) {
      const g = of(name);
      expect(g.shared, `${name}: vertices on the faces between the area's chunks`).toBeGreaterThan(200);
      expect(g.worstAtPosition, name).toBeLessThanOrEqual(SAME_NORMAL_DEG);
    }
  });

  it('closes the seams between chunks: no edge inside the area is one triangle\'s (no crack)', { timeout: 120_000 }, () => {
    for (const name of ['cave', 'lake'] as const) {
      const g = of(name);
      const lo = [Infinity, Infinity, Infinity];
      const hi = [-Infinity, -Infinity, -Infinity];
      for (const { chunk } of g.chunks) for (let a = 0; a < 3; a++) {
        lo[a] = Math.min(lo[a]!, chunk[a]! * E);
        hi[a] = Math.max(hi[a]!, (chunk[a]! + 1) * E);
      }
      const uses = new Map<string, number>();
      const inner = new Set<string>();
      for (const { g: surf, v } of g.chunks) for (let t = 0; t < surf.indices.length; t += 3) for (let k = 0; k < 3; k++) {
        const a = v[surf.indices[t + k]!]!;
        const b = v[surf.indices[t + ((k + 1) % 3)]!]!;
        const key = a.key < b.key ? `${a.key}|${b.key}` : `${b.key}|${a.key}`;
        uses.set(key, (uses.get(key) ?? 0) + 1);
        // An edge a cell or more inside the area's box: its triangles on both sides are the area's.
        if ([a.p, b.p].every((p) => p.every((c, i) => c > lo[i]! + 1 && c < hi[i]! - 1))) inner.add(key);
      }
      expect(inner.size, name).toBeGreaterThan(10_000);
      // A crack leaves an edge one triangle's; two sheets of a dig touching along a line of cells share it four times.
      const open = [...inner].filter((k) => uses.get(k)! % 2 === 1);
      expect(open.slice(0, 5), `${name}: inner edges of an odd count of triangles`).toEqual([]);
    }
  });

  it('lies near the cells\' own surface (the fill\'s half, trilinear) where the walk and the cells read the ground', { timeout: 120_000 }, () => {
    for (const name of ['cave', 'lake'] as const) {
      const g = of(name);
      const s = area(name === 'cave' ? CAVE : LAKE, name === 'cave' ? (caveStroke() as unknown as Record<string, unknown>) : lakeBowlStroke());
      const r: VoxelRecord = { material: 0, role: 0, shape: 0, wetness: 0 };
      // A sample is a cell's centre; the fill's density where its role is a fill, else nothing.
      const dens = (x: number, y: number, z: number): number => (s.voxelAt(x, y, z, r), isFillRole(r.role) ? shapeDensity(r.shape) : 0);
      let worst = 0;
      for (const { v } of g.chunks) for (const { p } of v) {
        const b = p.map((c) => Math.floor(c - 0.5));
        const f = p.map((c, i) => c - 0.5 - b[i]!);
        let val = 0, gx = 0, gy = 0, gz = 0;
        for (let c = 0; c < 8; c++) {
          const d = dens(b[0]! + (c & 1), b[1]! + ((c >> 1) & 1), b[2]! + ((c >> 2) & 1));
          const wx = c & 1 ? f[0]! : 1 - f[0]!, wy = (c >> 1) & 1 ? f[1]! : 1 - f[1]!, wz = (c >> 2) & 1 ? f[2]! : 1 - f[2]!;
          val += wx * wy * wz * d;
          gx += (c & 1 ? 1 : -1) * wy * wz * d;
          gy += ((c >> 1) & 1 ? 1 : -1) * wx * wz * d;
          gz += ((c >> 2) & 1 ? 1 : -1) * wx * wy * d;
        }
        const grad = Math.hypot(gx, gy, gz);
        if (grad > 1) worst = Math.max(worst, Math.abs(val - (SURFACE_ISO - 0.5)) / grad);
      }
      console.log(`soft ground ${name}: the drawn ground lies at most ${(worst * 0.5).toFixed(3)} m off the cells' trilinear surface`);
      // Each vertex stays inside its dual cube, which the cells' surface crosses; today's worst (a dug rim) is 0.56 cell
      // under either mesher, the gradient's own estimate there being coarse.
      expect(worst, name).toBeLessThan(MAX_OFF_CELLS);
    }
  });

  it('keeps construction creased: a house wall\'s outer corner stays sharp (its faces\' normals a right angle apart at one place)', () => {
    // A 6 × 6 cell house of walls two cells high on a flat terrain floor, beside a dug step of ground (soft).
    const s = createWorldStore(grid);
    const terrainCell = { material: 1, role: 1, shape: 15, wetness: 0 };
    const wallCell = { material: 2, role: 3, shape: 15, wetness: 0 };
    for (let x = 0; x < 32; x++) for (let z = 0; z < 32; z++) for (let y = 0; y < 8; y++) s.setVoxel(x, y, z, terrainCell);
    for (let x = 10; x < 16; x++) for (let z = 10; z < 16; z++) for (let y = 8; y < 10; y++) if (x === 10 || x === 15 || z === 10 || z === 15) s.setVoxel(x, y, z, wallCell);
    const d = deriveFromStore(s, 0, 0, 0, TERRAIN_RULES);
    const base = vertices(d.base, [0, 0, 0]);
    const at = new Map<string, Array<[number, number, number]>>();
    for (const x of base) at.set(x.key, [...(at.get(x.key) ?? []), x.n]);
    // The wall's outer vertical corner at (10, *, 10): an x face and a z face meet there.
    let corners = 0;
    for (const [key, ns] of at) {
      const [px, , pz] = key.split(',').map((c) => Number(c) / POSITION_STEPS_PER_CELL);
      if (Math.abs(px! - 10) > 1e-6 || Math.abs(pz! - 10) > 1e-6) continue;
      let turn = 0;
      for (const a of ns) for (const b of ns) turn = Math.max(turn, angle(a, b));
      if (turn > 80) corners++;
    }
    expect(corners, 'positions on the wall\'s corner whose faces turn a right angle').toBeGreaterThan(0);
    // The terrain under and round it is soft: no position of its ground holds two vertices.
    const g = vertices(d.ground, [0, 0, 0]);
    expect(new Set(g.map((x) => x.key)).size).toBe(g.length);
  });
});
