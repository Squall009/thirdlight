/**
 * The carved break: what a derive makes of the damaged cells of a material
 * whose edge is not square. Its surface is closed and the same from any
 * unit, a wall's faces stay flat up to it, nothing of a wall hit in the
 * middle floats, its bars leave the concrete only where it broke, and what
 * bodies and rays meet is what is drawn.
 */
import { describe, expect, it } from 'vitest';
import { buildApron } from './apron';
import { jobRadius } from './assembly';
import { BREAK_STEPS, cutCellAt, cutPointStands } from './carved-break';
import { mulberry32 } from '@thirdlight/shared';
import { chunkGrid, sectionGrid, VOXEL_SIZE_M } from './coords';
import type { DamageEdge, DamageLooksSource } from './damage-stages';
import { deriveFromStore, deriveSectionCollisionsWithApron, deriveSectionFromStore, sectionLocalOrigin } from './derive-assembly';
import { cellBit, COLLISION_STEPS_PER_CELL, encodeDerived, type DerivedData } from './derived-data';
import { POSITION_STEPS_PER_CELL, SURFACE_BAR, SURFACE_INSIDE, SURFACE_OWNER_STEPS_PER_CELL, SURFACE_VERTEX_BYTES, surfaceCrackOf, surfaceOwnerOf } from './derived-mesh';
import { walkVoxels, type WalkSource } from './occupancy-walk';
import { createWorldStore, type PaletteStore } from './palette-store';
import { buildPieceTable, type PieceTable } from './piece-table';
import { SHAPE_FULL, VOXEL_ROLE } from './record';
import { WORLD_RULES } from './rule-registry';
import { derivedWalkView } from './walk-sources';
import { walkRay } from './walk-steps';

const EDGE = 32;
const SECTION = 16;
const CONCRETE = 3;
const WOOD = 4;
const STEPS = POSITION_STEPS_PER_CELL;
const LOOKS: DamageLooksSource = { material: CONCRETE, looks: [{ material: 40, from: 11 }, { material: 41, from: 6 }] };
const table = (edge: DamageEdge, more: readonly DamageLooksSource[] = []): PieceTable => {
  const r = buildPieceTable([], WORLD_RULES, 7, [{ ...LOOKS, edge }, ...more]);
  expect(r.problems).toEqual([]);
  return r.table;
};

const LO = 6;
const HI = 26;
/** The wall's row through z: beside the seam of the chunk's sections. */
const Z = 15;
type Shape = (x: number, y: number, z: number) => number;
const put = (s: PaletteStore, x: number, y: number, z: number, shape: number, material = CONCRETE): void => {
  s.setVoxel(x, y, z, shape === 0 ? { material: 0, role: 0, shape: 0, wetness: 0 } : { material, role: VOXEL_ROLE.wall, shape, wetness: 0 });
};
/** A wall one cell thick at {@link Z} (or as deep as `deep` cells), at the integrity `shape` gives. */
function wall(shape: Shape, deep = 1, material: (x: number, y: number) => number = () => CONCRETE): PaletteStore {
  const s = createWorldStore(chunkGrid(EDGE));
  for (let x = LO; x < HI; x++) for (let y = LO; y < HI; y++) for (let z = Z; z < Z + deep; z++) put(s, x, y, z, shape(x, y, z), material(x, y));
  return s;
}
/** Integrity round a hit at (cx, cy) of the wall: gone within `r` cells, then nearly gone, shattered, broken and cracked. */
const hit = (cx: number, cy: number, r: number, seed = 1): Shape => {
  const roll = mulberry32(seed);
  const jitter = Array.from({ length: EDGE * EDGE }, roll);
  return (x, y) => {
    const d = Math.hypot(x + 0.5 - cx, y + 0.5 - cy) - r + 0.6 * (jitter[(x & 31) * EDGE + (y & 31)]! - 0.5);
    return d < 0 ? 0 : d < 0.6 ? 2 : d < 1.4 ? 5 : d < 2.4 ? 9 : d < 3.6 ? 13 : SHAPE_FULL;
  };
};

interface Mesh {
  readonly at: number[][];
  readonly normal: number[][];
  readonly crack: number[];
  readonly owner: (number[] | null)[];
  readonly triangles: number[][];
}
/** The base surfaces of units, each moved to its first cell, in position steps. */
function meshOf(units: readonly { readonly d: DerivedData; readonly o: readonly number[] }[]): Mesh {
  const m: Mesh = { at: [], normal: [], crack: [], owner: [], triangles: [] };
  for (const { d, o } of units) {
    const { vertices, vertexCount, indices } = d.base;
    const view = new DataView(vertices.buffer, vertices.byteOffset, vertices.byteLength);
    const first = m.at.length;
    for (let v = 0; v < vertexCount; v++) {
      const p = v * SURFACE_VERTEX_BYTES;
      const at = [0, 1, 2].map((a) => view.getUint16(p + a * 2, true) + (o[a]! - 1) * STEPS);
      const owner = surfaceOwnerOf(view, p);
      m.at.push(at);
      m.normal.push([8, 9, 10].map((a) => view.getInt8(p + a)));
      m.crack.push(surfaceCrackOf(view, p));
      m.owner.push(owner === null ? null : owner.map((q, a) => Math.floor(at[a]! / STEPS + q / SURFACE_OWNER_STEPS_PER_CELL)));
    }
    for (let i = 0; i < indices.length; i += 3) m.triangles.push([first + indices[i]!, first + indices[i + 1]!, first + indices[i + 2]!]);
  }
  return m;
}
const whole = (s: PaletteStore, t: PieceTable | null): DerivedData => deriveFromStore(s, 0, 0, 0, WORLD_RULES, undefined, t);
const meshWhole = (s: PaletteStore, t: PieceTable | null): Mesh => meshOf([{ d: whole(s, t), o: [0, 0, 0] }]);
function sections(s: PaletteStore, t: PieceTable | null): { d: DerivedData; o: number[] }[] {
  const out: { d: DerivedData; o: number[] }[] = [];
  for (let k = 0; k < 8; k++) {
    const at = [k & 1, (k >> 1) & 1, k >> 2];
    out.push({ d: deriveSectionFromStore(s, sectionGrid(SECTION), at[0]!, at[1]!, at[2]!, WORLD_RULES, t), o: at.map((v) => v * SECTION) });
  }
  return out;
}
/** Whether the line from `a` to `b` passes through triangle `t`. */
function crosses(a: readonly number[], b: readonly number[], t: readonly number[][]): boolean {
  const minus = (p: readonly number[], q: readonly number[]): number[] => [p[0]! - q[0]!, p[1]! - q[1]!, p[2]! - q[2]!];
  const dot = (p: readonly number[], q: readonly number[]): number => p[0]! * q[0]! + p[1]! * q[1]! + p[2]! * q[2]!;
  const cross = (p: readonly number[], q: readonly number[]): number[] => [p[1]! * q[2]! - p[2]! * q[1]!, p[2]! * q[0]! - p[0]! * q[2]!, p[0]! * q[1]! - p[1]! * q[0]!];
  const way = minus(b, a), u = minus(t[1]!, t[0]!), v = minus(t[2]!, t[0]!), from = minus(a, t[0]!);
  const h = cross(way, v), det = dot(u, h);
  if (det === 0) return false;
  const f = dot(from, h) / det, k = cross(from, u), g = dot(way, k) / det, at = dot(v, k) / det;
  return f >= 0 && g >= 0 && f + g <= 1 && at >= 0 && at <= 1;
}
/** Which of a chunk's points (quarter cells, x then z then y) stand: 1, else 0. */
function pointsOf(d: DerivedData): Uint8Array {
  const N = EDGE * BREAK_STEPS;
  const out = new Uint8Array(N ** 3);
  const { cut, mask } = d.occupancy;
  for (let i = 0; i < EDGE ** 3; i++) {
    if (!cellBit(mask, i)) continue;
    const at = [Math.floor(i / (EDGE * EDGE)), Math.floor(i / EDGE) % EDGE, i % EDGE] as const;
    const k = cut === undefined ? -1 : cutCellAt(cut, i);
    for (let x = 0; x < 4; x++) for (let z = 0; z < 4; z++) for (let y = 0; y < 4; y++) if (k < 0 || cutPointStands(cut!, k, x, y, z)) out[((at[0] * 4 + x) * N + at[1] * 4 + z) * N + at[2] * 4 + y] = 1;
  }
  return out;
}
/** Edges a triangle runs along that none runs back along, the bars left out (they stand in the surface). */
function openEdges(m: Mesh): number {
  const runs = new Map<string, number>();
  for (const t of m.triangles) {
    if (m.crack[t[0]!] === SURFACE_BAR) continue;
    for (let k = 0; k < 3; k++) {
      const a = m.at[t[k]!]!.join(), b = m.at[t[(k + 1) % 3]!]!.join();
      if (a !== b) runs.set(a < b ? `${a}|${b}` : `${b}|${a}`, (runs.get(a < b ? `${a}|${b}` : `${b}|${a}`) ?? 0) + (a < b ? 1 : -1));
    }
  }
  return [...runs.values()].filter((n) => n !== 0).length;
}
/** The break's own triangles, each as one string of its corners, normals and cells. */
const breakOf = (m: Mesh): string[] => m.triangles.filter((t) => m.crack[t[0]!]! >= SURFACE_INSIDE).map((t) => t.map((v) => `${m.at[v]!.join()};${m.normal[v]!.join()};${m.crack[v]};${m.owner[v]?.join()}`).join('|')).sort();
const marks = (m: Mesh, crack: number): number[] => m.crack.flatMap((c, v) => (c === crack ? [v] : []));

describe('the surface of a carved break', () => {
  it('is closed with the walls round it, and the same from a chunk\'s sections as from the whole chunk', () => {
    const roll = mulberry32(5);
    const mass: Shape = (x, y, z) => (Math.hypot(x - 16, y - 15, z - Z) < 3 ? 0 : roll() < 0.4 ? 1 + Math.floor(roll() * 13) : SHAPE_FULL);
    const worlds: [string, PaletteStore][] = [
      ['a hole in a wall', wall(hit(15.6, 16.3, 2.2))],
      ['a wall of two materials', wall(hit(16, 16, 1.5, 2), 1, (x, y) => (x === 13 || y === 19 ? WOOD : CONCRETE))],
      ['a mass', wall(mass, 4)],
      ['single cells', wall((x, y) => ((x * 7 + y * 3) % 11 === 0 ? 1 + ((x + y) % 14) : SHAPE_FULL))],
    ];
    const t = table('rebar');
    for (const [name, s] of worlds) {
      const one = meshWhole(s, t);
      const many = meshOf(sections(s, t));
      expect(marks(one, SURFACE_INSIDE).length, name).toBeGreaterThan(0);
      expect([openEdges(one), openEdges(many)], name).toEqual([0, 0]);
      expect(breakOf(many), name).toEqual(breakOf(one));
    }
  });

  it('leaves a wall\'s faces flat and in place up to it, and stays within the wall', () => {
    const m = meshWhole(wall(hit(16, 16, 2)), table('ragged'));
    expect(m.at.every(([, , z]) => z! >= Z * STEPS && z! <= (Z + 1) * STEPS)).toBe(true);
    const flat = m.triangles.filter((t) => m.crack[t[0]!]! < SURFACE_INSIDE && Math.abs(m.normal[t[0]!]![2]!) === 127);
    expect(flat.length).toBeGreaterThan(0);
    for (const t of flat) for (const v of t) expect(m.at[v]![2]).toBe(m.normal[v]![2]! > 0 ? (Z + 1) * STEPS : Z * STEPS);
    // Its own faces turn every way, and carry a normal each.
    const ways = new Set(marks(m, SURFACE_INSIDE).map((v) => m.normal[v]!.join()));
    expect(ways.size).toBeGreaterThan(50);
  });

  it('names on every broken face and bar the cell it belongs to, and cuts nothing further from a damaged cell than one', () => {
    const s = wall(hit(16, 16, 1.5));
    const m = meshWhole(s, table('rebar'));
    const v = { material: 0, role: 0, shape: 0, wetness: 0 };
    const shapeAt = (x: number, y: number, z: number): number => {
      s.voxelAt(x, y, z, v);
      return v.shape;
    };
    for (const k of [...marks(m, SURFACE_INSIDE), ...marks(m, SURFACE_BAR)]) {
      const [x, y, z] = m.owner[k] as [number, number, number];
      expect(shapeAt(x, y, z)).toBeGreaterThan(0);
      let hurt = false;
      for (let a = -1; a <= 1; a++) for (let b = -1; b <= 1; b++) hurt ||= shapeAt(x + a, y + b, z) > 0 && shapeAt(x + a, y + b, z) <= 11;
      expect(hurt).toBe(true);
    }
  });

  it('hangs what it leaves of a wall on the wall: no crumb of it is left in the air', () => {
    const N = EDGE * BREAK_STEPS;
    const beside = [N * N, -N * N, N, -N, 1, -1];
    let walls = 0, blocks = 0;
    for (let seed = 1; seed <= 16; seed++) {
      // Four holes a wall, their rings running into each other.
      const roll = mulberry32(seed);
      const hits = [0, 1, 2, 3].map((k) => hit(LO + 2 + roll() * 16, LO + 2 + roll() * 16, 0.3 + roll() * 2.2, seed * 4 + k));
      const stands = pointsOf(whole(wall((x, y, z) => Math.min(...hits.map((h) => h(x, y, z))), 1 + (seed % 2)), table('ragged')));
      for (let from = 0; from < stands.length; from++) {
        if (stands[from] !== 1) continue;
        const piece = [from];
        stands[from] = 0;
        for (let k = 0; k < piece.length; k++) for (const by of beside) if (stands[piece[k]! + by] === 1) {
          stands[piece[k]! + by] = 0;
          piece.push(piece[k]! + by);
        }
        if (piece.length > 10_000) walls++;
        else if (piece.length > 27) blocks++;
        else expect(piece, `wall ${seed}`).toEqual([]);
      }
    }
    // What two holes cut off between them may hang, if it is a block.
    expect(walls).toBe(16);
    expect(blocks).toBeLessThan(4);
  });

  it('is no part of a wall with a square edge, nor of one that is only cracked', () => {
    const s = wall(hit(16, 16, 2));
    const square = whole(s, table('square'));
    const m = meshOf([{ d: square, o: [0, 0, 0] }]);
    expect([marks(m, SURFACE_INSIDE).length, marks(m, SURFACE_BAR).length, square.occupancy.cut]).toEqual([0, 0, undefined]);
    // Cracked and whole cells alone: the same bytes whatever the edge says.
    const cracked = wall((x, y) => ((x + y) % 3 === 0 ? 12 : SHAPE_FULL));
    expect(encodeDerived(whole(cracked, table('rebar')))).toEqual(encodeDerived(whole(cracked, table('square'))));
  });
});

describe('the steel bars in a break', () => {
  it('stand in the break of a wall that has them, their free ends out in the open', () => {
    const s = wall(hit(16, 16, 2.5));
    expect(marks(meshWhole(s, table('ragged')), SURFACE_BAR)).toEqual([]);
    const m = meshWhole(s, table('rebar'));
    const bars = marks(m, SURFACE_BAR);
    // Nine corners a bar: three rings of three.
    expect(bars.length % 9).toBe(0);
    expect(bars.length).toBeGreaterThan(9 * 20);
    // Each begins inside its own cell and reaches no further than the cells beside it.
    for (let k = 0; k < bars.length; k += 9) {
      const cell = m.owner[bars[k]!]!;
      for (let q = 0; q < 9; q++) {
        expect(m.owner[bars[k + q]!]).toEqual(cell);
        for (let a = 0; a < 3; a++) {
          const off = m.at[bars[k + q]!]![a]! / STEPS - cell[a]!;
          if (q < 3) expect(off > 0 && off < 1).toBe(true);
          else expect(off > -1.1 && off < 2.1).toBe(true);
        }
      }
    }
  });

  it('are held inside the concrete as it is drawn, and come out of it', () => {
    let bars = 0, held = 0, out = 0;
    for (const seed of [1, 2, 3]) {
      const m = meshWhole(wall(hit(15 + seed * 0.4, 16, 1.6 + seed * 0.4, seed)), table('rebar'));
      const walls = m.triangles.filter((t) => m.crack[t[0]!] !== SURFACE_BAR).map((t) => t.map((i) => m.at[i]!));
      // Inside the closed surface a line to anywhere outside passes an odd number of its triangles.
      const inside = (p: readonly number[]): boolean => walls.filter((t) => crosses(p, [p[0]! + 60 * STEPS, p[1]! + 0.71 * STEPS, p[2]! + 0.37 * STEPS], t)).length % 2 === 1;
      const ends = marks(m, SURFACE_BAR);
      const ring = (k: number): number[] => [0, 1, 2].map((a) => (m.at[ends[k]!]![a]! + m.at[ends[k + 1]!]![a]! + m.at[ends[k + 2]!]![a]!) / 3);
      for (let k = 0; k < ends.length; k += 9) {
        bars++;
        if (inside(ring(k))) held++;
        if (!inside(ring(k + 3)) || !inside(ring(k + 6))) out++;
      }
    }
    expect(bars).toBeGreaterThan(80);
    expect(held).toBe(bars);
    expect(out).toBeGreaterThan(bars * 0.8);
  });

  it('leave no whole cell by the wall\'s own end, and a damaged one there do', () => {
    // The wall ends at HI in x; a cell broken two before its end lets the break run on into the last one.
    const beyond = (hurt: number): number => {
      const m = meshWhole(wall((x, y) => (x === hurt && y > LO + 3 && y < HI - 4 ? 3 : SHAPE_FULL)), table('rebar'));
      return marks(m, SURFACE_BAR).filter((v) => m.at[v]![0]! > HI * STEPS + STEPS / 16).length;
    };
    expect(beyond(HI - 2)).toBe(0);
    expect(beyond(HI - 1)).toBeGreaterThan(0);
  });
});

describe('the ground beside a break', () => {
  it('closes onto what stands of a wall, and lies flat where a break left next to nothing of it', () => {
    // Ground up to LO, the wall on a slab in it, its foot nearly gone in the middle.
    const s = wall((x, y) => (y < LO + 2 && x > 12 && x < 20 ? 2 : SHAPE_FULL));
    for (let x = 0; x < EDGE; x++) for (let z = 0; z < EDGE; z++) for (let y = 0; y < LO; y++) s.setVoxel(x, y, z, { material: 8, role: VOXEL_ROLE.terrain, shape: SHAPE_FULL, wetness: 0 });
    for (let x = LO; x < HI; x++) for (let z = 4; z <= Z; z++) s.setVoxel(x, LO - 1, z, { material: CONCRETE, role: VOXEL_ROLE.floor, shape: SHAPE_FULL, wetness: 0 });
    /** How high the ground stands (cells over LO) in front of the wall's columns from `x0` to `x1`. */
    const rise = (edge: DamageEdge, x0: number, x1: number): number => {
      const { vertices, vertexCount } = whole(s, table(edge)).ground;
      const view = new DataView(vertices.buffer, vertices.byteOffset, vertices.byteLength);
      let top = -Infinity;
      for (let v = 0; v < vertexCount; v++) {
        const at = [0, 1, 2].map((a) => view.getUint16(v * SURFACE_VERTEX_BYTES + a * 2, true) / STEPS - 1);
        if (at[0]! >= x0 && at[0]! <= x1 && at[2]! >= Z + 1 && at[2]! <= Z + 2) top = Math.max(top, at[1]! - LO);
      }
      return top;
    };
    expect(rise('square', 15, 17)).toBeGreaterThan(0.2);
    expect(rise('ragged', 15, 17)).toBeLessThan(0.1);
    expect(rise('ragged', 23, 25)).toBe(rise('square', 23, 25));
  });
});

describe('what a break leaves of a cell', () => {
  const s = wall(hit(15.8, 16.1, 2.1), 2);
  const d = whole(s, table('rebar'));
  const cut = d.occupancy.cut!;
  const source: WalkSource = { maxLevel: 0, blockShift: () => 5, block: (_level, x, y, z) => (x === 0 && y === 0 && z === 0 ? derivedWalkView(d, 'solid') : null) };
  const points = pointsOf(d);
  /** Whether a point (quarter cells) of the chunk stands. */
  const stands = (x: number, y: number, z: number): boolean => points[(x * EDGE * BREAK_STEPS + z) * EDGE * BREAK_STEPS + y] === 1;

  it('is listed by cell, each of them a body to all that asks no more', () => {
    expect([...cut.cells]).toEqual([...cut.cells].sort((a, b) => a - b));
    expect(new Set(cut.cells).size).toBe(cut.cells.length);
    expect(cut.points.length).toBe(cut.cells.length * 2);
    for (const i of cut.cells) expect(cellBit(d.occupancy.mask, i)).toBe(true);
    expect(cutCellAt(cut, (LO * EDGE + Z) * EDGE + LO)).toBe(-1);
  });

  it('lets a ray through where the wall is open, and stops it where it stands, at that part\'s own face', () => {
    const small = VOXEL_SIZE_M / BREAK_STEPS;
    let through = 0, inside = 0;
    for (let x = LO * 4; x < HI * 4; x++) for (let y = LO * 4; y < HI * 4; y++) {
      // From both sides of the wall, along the row of points.
      for (const way of [1, -1]) {
        const from = way > 0 ? Z * 4 - 6 : (Z + 2) * 4 + 6;
        const r = walkRay([(x + 0.5) * small, (y + 0.5) * small, (from + 0.5) * small], [0, 0, way])!;
        const { hit: met } = walkVoxels(source, r, 20);
        let q = from;
        while (q >= 0 && q < EDGE * 4 && !stands(x, y, q)) q += way;
        if (q < 0 || q >= EDGE * 4) {
          expect(met).toBeNull();
          through++;
          continue;
        }
        expect(met!.cell).toEqual([x >> 2, y >> 2, q >> 2]);
        expect(met!.normal.map((v) => v + 0)).toEqual([0, 0, -way]);
        expect(met!.t).toBeCloseTo((Math.abs(q - from) - 0.5) * small, 6);
        if ((q & 3) !== (way > 0 ? 0 : 3)) inside++;
      }
    }
    // Rays pass the hole, and some stop deep in a cell.
    expect(through).toBeGreaterThan(200);
    expect(inside).toBeGreaterThan(200);
  });

  it('meets a slanted ray at the first of its parts that stands, or where it starts in one', () => {
    const roll = mulberry32(9);
    const small = VOXEL_SIZE_M / BREAK_STEPS;
    let met = 0;
    for (let k = 0; k < 400; k++) {
      const o = [(12 + roll() * 8) * VOXEL_SIZE_M, (12 + roll() * 8) * VOXEL_SIZE_M, (Z - 1.5 - roll()) * VOXEL_SIZE_M];
      const r = walkRay(o, [roll() - 0.5, roll() - 0.5, 1])!;
      const { hit } = walkVoxels(source, r, 20);
      // The reference: small steps along the ray.
      let t = 0;
      const at = (q: number): number[] => r.dir.map((v, a) => Math.floor((r.origin[a]! + v * q) / small));
      while (t < 4 && !stands(...(at(t) as [number, number, number]))) t += 0.0005;
      if (t >= 4) expect(hit).toBeNull();
      else {
        met++;
        expect(Math.abs(hit!.t - t)).toBeLessThan(0.002);
      }
    }
    expect(met).toBeGreaterThan(50);
    const [i] = cut.cells;
    const cell = [Math.floor(i! / (EDGE * EDGE)), i! % EDGE, Math.floor(i! / EDGE) % EDGE];
    const p = Array.from({ length: 64 }, (_, m) => [m >> 4, m & 3, (m >> 2) & 3]).find(([x, y, z]) => stands(cell[0]! * 4 + x!, cell[1]! * 4 + y!, cell[2]! * 4 + z!))!;
    const start = walkVoxels(source, walkRay(p.map((v, a) => (cell[a]! * 4 + v + 0.5) * small), [1, 0, 0])!, 20).hit!;
    expect([start.t, ...start.normal]).toEqual([0, 0, 0, 0]);
  });

  it('collides in its eighths at least half of which stand, and the same worked out for a body alone', () => {
    const S = COLLISION_STEPS_PER_CELL;
    const covered = new Set<number>();
    const { boxes } = d.collision;
    for (let o = 0; o < boxes.length; o += 6) {
      const b = Array.from(boxes.subarray(o, o + 6), (v) => (v * 2) / S);
      for (let x = b[0]!; x < b[3]!; x++) for (let y = b[1]!; y < b[4]!; y++) for (let z = b[2]!; z < b[5]!; z++) {
        const at = (x * 64 + z) * 64 + y;
        expect(Number.isInteger(at) && !covered.has(at), 'boxes lie on eighths and none over another').toBe(true);
        covered.add(at);
      }
    }
    for (let x = LO * 2; x < HI * 2; x++) for (let y = LO * 2; y < HI * 2; y++) for (let z = Z * 2; z < (Z + 2) * 2; z++) {
      let n = 0;
      for (let k = 0; k < 8; k++) if (stands(x * 2 + (k & 1), y * 2 + ((k >> 1) & 1), z * 2 + (k >> 2))) n++;
      expect(covered.has((x * 64 + z) * 64 + y), `eighth ${x}, ${y}, ${z}: ${n} of 8 points`).toBe(n >= 4);
    }
    const grid = chunkGrid(EDGE);
    const t = table('rebar');
    const alone = deriveSectionCollisionsWithApron(grid, WORLD_RULES, buildApron(s, 0, 0, 0, jobRadius(WORLD_RULES)), (out) => s.exportChunk(0, 0, 0, out), SECTION, [0, 1, 2, 3, 4, 5, 6, 7], { table: t, chunk: [0, 0, 0] });
    const full = sections(s, t);
    for (const c of alone) {
      const at = sectionLocalOrigin(EDGE, SECTION, c.id);
      expect(c.collision!.collision, `section ${c.id}`).toEqual(full.find((q) => q.o.every((v, a) => v === at[a]))!.d.collision);
    }
  });
});
