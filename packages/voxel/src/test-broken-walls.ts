/** Test support: walls with holes of a material that breaks, and what a derive draws and leaves of them. */
import { mulberry32 } from '@thirdlight/shared';
import { BREAK_STEPS, cutCellAt, cutPointStands } from './carved-break';
import { chunkGrid, sectionGrid } from './coords';
import type { DamageEdge, DamageLooksSource } from './damage-stages';
import { deriveFromStore, deriveSectionFromStore } from './derive-assembly';
import { cellBit, type DerivedData } from './derived-data';
import { POSITION_STEPS_PER_CELL, SURFACE_BAR, SURFACE_INSIDE, SURFACE_OWNER_STEPS_PER_CELL, SURFACE_VERTEX_BYTES, surfaceCrackOf, surfaceOwnerOf } from './derived-mesh';
import { createWorldStore, type PaletteStore } from './palette-store';
import { buildPieceTable, type PieceTable } from './piece-table';
import { SHAPE_FULL, VOXEL_ROLE } from './record';
import { WORLD_RULES } from './rule-registry';

export const EDGE = 32;
export const SECTION = 16;
export const CONCRETE = 3;
export const WOOD = 4;
export const STEPS = POSITION_STEPS_PER_CELL;
export const LOOKS: DamageLooksSource = { material: CONCRETE, looks: [{ material: 40, from: 11 }, { material: 41, from: 6 }] };
/** A table whose {@link CONCRETE} breaks with this edge. */
export const table = (edge: DamageEdge, more: readonly DamageLooksSource[] = []): PieceTable => {
  const r = buildPieceTable([], WORLD_RULES, 7, [{ ...LOOKS, edge }, ...more]);
  if (r.problems.length > 0) throw new Error(r.problems.join('; '));
  return r.table;
};

/** The wall runs from here to here, along x and y. */
export const LO = 6;
export const HI = 26;
/** The wall's row through z: beside the seam of the chunk's sections. */
export const Z = 15;
export type Shape = (x: number, y: number, z: number) => number;
export const put = (s: PaletteStore, x: number, y: number, z: number, shape: number, material = CONCRETE): void => {
  s.setVoxel(x, y, z, shape === 0 ? { material: 0, role: 0, shape: 0, wetness: 0 } : { material, role: VOXEL_ROLE.wall, shape, wetness: 0 });
};
/** A wall one cell thick at {@link Z} (or as deep as `deep` cells), at the integrity `shape` gives. */
export function wall(shape: Shape, deep = 1, material: (x: number, y: number) => number = () => CONCRETE): PaletteStore {
  const s = createWorldStore(chunkGrid(EDGE));
  for (let x = LO; x < HI; x++) for (let y = LO; y < HI; y++) for (let z = Z; z < Z + deep; z++) put(s, x, y, z, shape(x, y, z), material(x, y));
  return s;
}
/** Integrity round a hit at (cx, cy) of the wall: gone within `r` cells, then nearly gone, shattered, broken and cracked. */
export const hit = (cx: number, cy: number, r: number, seed = 1): Shape => {
  const roll = mulberry32(seed);
  const jitter = Array.from({ length: EDGE * EDGE }, roll);
  return (x, y) => {
    const d = Math.hypot(x + 0.5 - cx, y + 0.5 - cy) - r + 0.6 * (jitter[(x & 31) * EDGE + (y & 31)]! - 0.5);
    return d < 0 ? 0 : d < 0.6 ? 2 : d < 1.4 ? 5 : d < 2.4 ? 9 : d < 3.6 ? 13 : SHAPE_FULL;
  };
};

export interface Mesh {
  readonly at: number[][];
  readonly normal: number[][];
  readonly crack: number[];
  readonly owner: (number[] | null)[];
  readonly triangles: number[][];
}
/** The base surfaces of units, each moved to its first cell, in position steps. */
export function meshOf(units: readonly { readonly d: DerivedData; readonly o: readonly number[] }[]): Mesh {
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
export const whole = (s: PaletteStore, t: PieceTable | null): DerivedData => deriveFromStore(s, 0, 0, 0, WORLD_RULES, undefined, t);
export const meshWhole = (s: PaletteStore, t: PieceTable | null): Mesh => meshOf([{ d: whole(s, t), o: [0, 0, 0] }]);
/** What its sections derive to, each with its first cell. */
export function sections(s: PaletteStore, t: PieceTable | null): { d: DerivedData; o: number[] }[] {
  const out: { d: DerivedData; o: number[] }[] = [];
  for (let k = 0; k < 8; k++) {
    const at = [k & 1, (k >> 1) & 1, k >> 2];
    out.push({ d: deriveSectionFromStore(s, sectionGrid(SECTION), at[0]!, at[1]!, at[2]!, WORLD_RULES, t), o: at.map((v) => v * SECTION) });
  }
  return out;
}
/** Whether the line from `a` to `b` passes through triangle `t`. */
export function crosses(a: readonly number[], b: readonly number[], t: readonly number[][]): boolean {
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
export function pointsOf(d: DerivedData): Uint8Array {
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
export function openEdges(m: Mesh): number {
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
/** The break's own triangles (the ones that name their cell), each as one string of its corners, normals and cells. */
export const breakOf = (m: Mesh): string[] => m.triangles.filter((t) => m.owner[t[0]!] !== null).map((t) => t.map((v) => `${m.at[v]!.join()};${m.normal[v]!.join()};${m.crack[v]};${m.owner[v]?.join()}`).join('|')).sort();
/** The vertices with this crack byte. */
export const marks = (m: Mesh, crack: number): number[] => m.crack.flatMap((c, v) => (c === crack ? [v] : []));
