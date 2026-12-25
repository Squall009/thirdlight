/**
 * The liquid's drawn surface on real cells: a river written by the spline
 * writer down a course that falls 4 cells over 16 columns is drawn as one
 * slope (every corner one height whichever top draws it, the heights along
 * the course falling steadily, no step face across it, the same corners
 * from two units that share them); a pool is drawn flat at its level; a
 * fall taller than a join keeps its face.
 */
import { describe, expect, it } from 'vitest';
import { createNeighbourhood, type Neighbourhood } from './assembly';
import { chunkGrid, VOXEL_SIZE_M } from './coords';
import { liquidOfNeighbourhood, liquidQuad, LIQUID_FACE, LIQUID_STEPS_PER_CELL, type LiquidPart } from './derived-liquid';
import { LIQUID_JOIN_STEPS } from './derived-liquid-smooth';
import { createWorldStore } from './palette-store';
import { readValue, recordValue, SHAPE_FULL, valueDensity, valueOf, valueRole, valueShape, VOXEL_ROLE, type VoxelRecord } from './record';
import type { VoxelStoreCandidate } from './store';
import { SPLINE_WRITER, type SplineVoxelDefinition } from './structures/spline-writer';
import { emptyWorldRecord, rewriteInWorld } from './structures/world-writer';

const S = LIQUID_STEPS_PER_CELL;
const C = VOXEL_SIZE_M;
const SOIL = 3;
const WATER = 30;
const rec: VoxelRecord = { material: 0, role: 0, shape: 0, wetness: 0 };

/** A course's height (metres) at x (metres): 3 m up to x 0, falling `fall` metres a metre to 1 m, then level. */
type Course = (x: number) => number;
const falling = (fall: number): Course => (x) => Math.max(1, x <= 0 ? 3 : 3 - fall * x);
/** The gentle course: 2 m (4 cells) over 8 m (16 columns). */
const courseY = falling(0.25);

/** Ground from row −16 up to the course's height across the whole area, so the river cuts its channel into it. */
function groundAlongCourse(courseY: Course): VoxelStoreCandidate {
  const s = createWorldStore(chunkGrid(32));
  for (let x = -16; x <= 40; x++) {
    const h = courseY((x + 0.5) * C) / C;
    for (let z = -20; z <= 20; z++) {
      for (let y = -16; y < Math.ceil(h); y++) {
        readValue(recordValue(SOIL, VOXEL_ROLE.terrain, Math.max(1, Math.round(Math.min(1, h - y) * SHAPE_FULL)), 0), rec);
        s.setVoxel(x, y, z, rec);
      }
    }
  }
  return s;
}

/** A course sampled every quarter metre through points [x, y, z, width] (metres). */
function course(points: number[][]): number[] {
  const out: number[] = [];
  for (let k = 0; k + 1 < points.length; k++) {
    const a = points[k]!;
    const b = points[k + 1]!;
    const steps = Math.max(1, Math.ceil(Math.hypot(b[0]! - a[0]!, b[2]! - a[2]!) / 0.25));
    for (let i = 0; i < steps; i++) {
      const u = i / steps;
      out.push(...a.map((v, j) => v + (b[j]! - v) * u));
    }
  }
  out.push(...points[points.length - 1]!);
  return out;
}

/** The river: 4 m wide, 1 m deep, along z = 0 from x −6 m to 14 m, its course falling as `courseY`. */
function river(courseY: Course = falling(0.25)): VoxelStoreCandidate {
  const s = groundAlongCourse(courseY);
  const pts = [-6, -4, -2, 0, 0.5, 1, 1.5, 2, 2.5, 3, 4, 6, 8, 10, 12, 14].map((x) => [x, courseY(x), 0, 4]);
  const def: SplineVoxelDefinition = { generator: 1, kind: 'river', material: WATER, bed: null, depth: 1, shoulder: null, clear: 0, samples: course(pts), closed: false, bodies: [] };
  rewriteInWorld(SPLINE_WRITER, s, emptyWorldRecord(s.grid), def);
  return s;
}

/** The neighbourhood of a unit `edge` cells an edge with its corner at `o` (cells), read from the store. */
function unit(s: { voxelAt(x: number, y: number, z: number, out: VoxelRecord): VoxelRecord }, o: readonly [number, number, number], edge: number): Neighbourhood {
  const P = 3;
  const n = createNeighbourhood(edge, P);
  for (let x = -P; x < edge + P; x++) for (let z = -P; z < edge + P; z++) for (let y = -P; y < edge + P; y++) {
    const v = valueOf(s.voxelAt(o[0] + x, o[1] + y, o[2] + z, rec));
    const i = ((x + P) * n.side + (z + P)) * n.side + (y + P);
    n.values[i] = v;
    n.shapes[i] = valueDensity(v);
  }
  return n;
}

/** Every drawn height (steps, world rows × steps) of the tops' corners, by world corner "x,z": a list, one a top drawing it. */
function topCorners(part: LiquidPart, o: readonly [number, number, number], withBank = false): Map<string, number[]> {
  const out = new Map<string, number[]>();
  for (let k = 0; k < part.count; k++) {
    const q = liquidQuad(part, k);
    if (q.face !== LIQUID_FACE.py || (q.bank && !withBank)) continue;
    const x0 = q.min[0] / S;
    const x1 = q.max[0] / S;
    const z0 = q.min[2] / S;
    const z1 = q.max[2] / S;
    // Corners (x0, z0), (x1, z0), (x1, z1), (x0, z1); a merged top has one rise everywhere (0), so any corner inside is its height.
    const r = q.vertices.map((v) => v.rise);
    for (let x = x0; x <= x1; x++) for (let z = z0; z <= z1; z++) {
      const tx = (x - x0) / Math.max(1, x1 - x0);
      const tz = (z - z0) / Math.max(1, z1 - z0);
      const rise = (r[0]! * (1 - tx) + r[1]! * tx) * (1 - tz) + (r[3]! * (1 - tx) + r[2]! * tx) * tz;
      const key = `${x + o[0]},${z + o[2]}`;
      const list = out.get(key) ?? [];
      list.push(q.min[1] + o[1] * S + rise);
      out.set(key, list);
    }
  }
  return out;
}

/** A column's liquid top in the cells (world steps), or null. */
function cellTop(s: VoxelStoreCandidate, x: number, z: number): number | null {
  for (let y = 16; y >= -16; y--) {
    const v = valueOf(s.voxelAt(x, y, z, rec));
    if (valueRole(v) === VOXEL_ROLE.liquid && valueShape(v) > 0) return y * S + valueShape(v);
  }
  return null;
}

describe('the liquid surface drawn as a slope', () => {
  it('draws a river falling 4 cells over 16 columns as one slope: no step at any corner, no step face, falling steadily', () => {
    const s = river();
    const o = [-8, -8, -16] as const;
    const part = liquidOfNeighbourhood(unit(s, o, 32))!;
    expect(part).not.toBeNull();
    // The cells hold the surface in steps column by column: along the centre line neighbours differ by whole steps.
    const tops: number[] = [];
    for (let x = -4; x <= 20; x++) tops.push(cellTop(s, x, 0)!);
    const cellSteps = tops.slice(1).filter((t, i) => t !== tops[i]).length;
    expect(cellSteps).toBeGreaterThanOrEqual(12);
    expect(tops[0]! - tops[tops.length - 1]!).toBeGreaterThanOrEqual(4 * S - 2);

    const corners = topCorners(part, o);
    // Every corner on the river's middle (z −2 … 2 cells) is one height whichever top draws it: no terrace edge.
    let shared = 0;
    for (let x = -6; x <= 22; x++) for (let z = -2; z <= 2; z++) {
      const hs = corners.get(`${x},${z}`);
      expect(hs, `corner ${x},${z}`).toBeDefined();
      expect(Math.max(...hs!) - Math.min(...hs!), `corner ${x},${z}: ${hs!.join(' ')}`).toBe(0);
      if (hs!.length > 1) shared++;
    }
    expect(shared).toBeGreaterThan(100);
    // Along the course the drawn height falls steadily: never rises, no fall between neighbouring corners past
    // 0.4 of a cell (the course falls a quarter of a cell a column), and 4 cells in all.
    const line = Array.from({ length: 29 }, (_, i) => corners.get(`${i - 6},0`)![0]!);
    let most = 0;
    for (let i = 1; i < line.length; i++) {
      expect(line[i]!, `corner ${i - 6}`).toBeLessThanOrEqual(line[i - 1]!);
      most = Math.max(most, line[i - 1]! - line[i]!);
    }
    expect(most).toBeLessThanOrEqual(0.4 * S);
    expect(line[0]! - line[line.length - 1]!).toBeGreaterThanOrEqual(4 * S - 2);
    // No face of the liquid stands across the course in the river's middle (a step between terraces).
    let across = 0;
    for (let k = 0; k < part.count; k++) {
      const q = liquidQuad(part, k);
      const z = q.min[2] / S + o[2];
      if ((q.face === LIQUID_FACE.px || q.face === LIQUID_FACE.nx) && z >= -2 && z < 2) across++;
    }
    expect(across).toBe(0);
    // The waterline: each corner lies between the lowest and highest top of the liquid columns meeting there.
    for (const [key, hs] of corners) {
      const [x, z] = key.split(',').map(Number) as [number, number];
      const round = [cellTop(s, x - 1, z - 1), cellTop(s, x, z - 1), cellTop(s, x - 1, z), cellTop(s, x, z)].filter((t): t is number => t !== null);
      if (round.length === 0) continue;
      const near = round.filter((t) => Math.abs(t - hs[0]!) <= LIQUID_JOIN_STEPS);
      expect(Math.min(...hs), `corner ${key}`).toBeGreaterThanOrEqual(Math.min(...near) - 1);
      expect(Math.max(...hs), `corner ${key}`).toBeLessThanOrEqual(Math.max(...near) + 1);
    }
  });

  it('draws a steep river (0.8 m a metre, a fall cut into a slope) as one slope too', () => {
    const s = river(falling(0.8));
    const o = [-8, -8, -16] as const;
    const corners = topCorners(liquidOfNeighbourhood(unit(s, o, 32))!, o);
    const line: number[] = [];
    for (let x = -6; x <= 22; x++) {
      const hs = corners.get(`${x},0`)!;
      expect(Math.max(...hs) - Math.min(...hs), `corner ${x},0: ${hs.join(' ')}`).toBe(0);
      line.push(hs[0]!);
    }
    for (let i = 1; i < line.length; i++) expect(line[i]!).toBeLessThanOrEqual(line[i - 1]!);
    expect(line[0]! - line[line.length - 1]!).toBeGreaterThanOrEqual(4 * S - 2);
  });

  it('draws the corners two units share alike', () => {
    const s = river();
    const a = topCorners(liquidOfNeighbourhood(unit(s, [-8, -8, -8], 16))!, [-8, -8, -8]);
    const b = topCorners(liquidOfNeighbourhood(unit(s, [8, -8, -8], 16))!, [8, -8, -8]);
    let seam = 0;
    for (let z = -4; z <= 4; z++) {
      const ha = a.get(`8,${z}`);
      const hb = b.get(`8,${z}`);
      if (ha === undefined || hb === undefined) continue;
      expect(new Set([...ha, ...hb]).size, `corner 8,${z}`).toBe(1);
      seam++;
    }
    expect(seam).toBeGreaterThanOrEqual(5);
  });

  it('draws the corners of a surface that runs down past a unit\'s floor alike from the unit over it and the one under it', () => {
    for (const fall of [0.25, 0.8]) {
      const s = river(falling(fall));
      // The surface falls from row 6 to row 2: the floor between the two units lies at row 4.
      const over = topCorners(liquidOfNeighbourhood(unit(s, [-8, 4, -8], 16))!, [-8, 4, -8]);
      const under = topCorners(liquidOfNeighbourhood(unit(s, [-8, -12, -8], 16))!, [-8, -12, -8]);
      let shared = 0;
      for (const [key, ha] of over) {
        const hb = under.get(key);
        if (hb === undefined || Math.abs(Number(key.split(',')[1])) > 2) continue;
        expect(new Set([...ha, ...hb]).size, `${fall} m a metre, corner ${key}: ${ha.join(' ')} from over, ${hb.join(' ')} from under`).toBe(1);
        shared++;
      }
      expect(shared, `${fall} m a metre`).toBeGreaterThanOrEqual(5);
    }
  });

  it('draws a pool flat at its level over an uneven bed, with no rise', () => {
    const E = 16;
    const s = createWorldStore(chunkGrid(32));
    // Stone to row 2, dug to an uneven bed inside x, z 3 … 12; water to 6.4 cells (fill 6 of row 6).
    const level = 6 * S + 6;
    for (let x = -3; x < E + 3; x++) for (let z = -3; z < E + 3; z++) {
      const inside = x >= 3 && x <= 12 && z >= 3 && z <= 12;
      const bed = inside ? 2 + ((x * 7 + z * 3) % 3) : 8;
      for (let y = -3; y < E + 3; y++) {
        if (y < bed) s.setVoxel(x, y, z, { material: SOIL, role: VOXEL_ROLE.terrain, shape: SHAPE_FULL, wetness: 0 });
        else if (inside && y * S < level) s.setVoxel(x, y, z, { material: WATER, role: VOXEL_ROLE.liquid, shape: Math.min(SHAPE_FULL, level - y * S), wetness: 0 });
      }
    }
    const part = liquidOfNeighbourhood(unit(s, [0, 0, 0], E))!;
    const corners = topCorners(part, [0, 0, 0]);
    let n = 0;
    for (const hs of corners.values()) for (const h of hs) {
      expect(h).toBe(level);
      n++;
    }
    expect(n).toBeGreaterThan(0);
    // No vertex of any face moves off its corner and no seam strip is drawn: the surface is the cells' own.
    for (let k = 0; k < part.count; k++) {
      const q = liquidQuad(part, k);
      expect(q.vertices.every((v) => v.rise === 0)).toBe(true);
      expect(q.join).toBe(false);
    }
  });

  it('keeps the face of a fall taller than a join', () => {
    const E = 16;
    const s = createWorldStore(chunkGrid(32));
    // A shelf of water at row 8 (full, its top at row 9) beside a basin whose water stands at row 4 (fill 10).
    for (let x = -3; x < E + 3; x++) for (let z = -3; z < E + 3; z++) {
      const shelf = x < 8;
      const bed = shelf ? 8 : 3;
      for (let y = -3; y < E + 3; y++) {
        if (y < bed) s.setVoxel(x, y, z, { material: SOIL, role: VOXEL_ROLE.terrain, shape: SHAPE_FULL, wetness: 0 });
        else if (shelf && y === 8) s.setVoxel(x, y, z, { material: WATER, role: VOXEL_ROLE.liquid, shape: SHAPE_FULL, wetness: 0 });
        else if (!shelf && y <= 4) s.setVoxel(x, y, z, { material: WATER, role: VOXEL_ROLE.liquid, shape: y === 4 ? 10 : SHAPE_FULL, wetness: 0 });
      }
    }
    const part = liquidOfNeighbourhood(unit(s, [0, 0, 0], E))!;
    let falls = 0;
    for (let k = 0; k < part.count; k++) {
      const q = liquidQuad(part, k);
      if (q.face === LIQUID_FACE.px && q.min[0] === 8 * S) falls++;
    }
    expect(falls).toBe(E);
    // Both surfaces stay flat at their own levels.
    for (const hs of topCorners(part, [0, 0, 0]).values()) for (const h of hs) expect([9 * S, 4 * S + 10]).toContain(h);
  });
});
