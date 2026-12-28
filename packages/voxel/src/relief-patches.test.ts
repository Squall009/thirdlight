/**
 * Relief patches: a draw may take a chunk's bodies as patches in place of
 * their triangles, so the patches cover exactly the same faces; and a face
 * moves its edges and corners by what its patch says of them alone, so
 * every face at an edge or a corner, in one section or on either side of a
 * section or chunk face, says the same of it, or the carved surface tears.
 */
import { describe, expect, it } from 'vitest';
import { mulberry32 } from '@thirdlight/shared';
import { buildApron } from './apron';
import { jobRadius } from './assembly';
import { joinSectionsForDraw, type JoinedDraw } from './chunk-join';
import { chunkGrid } from './coords';
import type { DamageLooksSource } from './damage-stages';
import { deriveSectionsWithApron } from './derive-assembly';
import { encodeDerived } from './derived-data';
import { POSITION_STEPS_PER_CELL, SURFACE_VERTEX_BYTES } from './derived-mesh';
import { shaderGridSide } from './derived-shader';
import { createWorldStore, type PaletteStore } from './palette-store';
import type { PieceKitSource, PieceTable } from './piece-table';
import { SHAPE_FULL, voxel, VOXEL_ROLE } from './record';
import { RELIEF_CORNER, RELIEF_EDGE, RELIEF_PATCH_BITS as BITS, RELIEF_PATCH_WORDS } from './relief-patches';
import { WORLD_RULES } from './rule-registry';
import { worldPieceTable } from './world-streamer';

const grid = chunkGrid(32);
const BRICK = 3;
const STONE = 4;
const TILE = 5;
const EARTH = 1;
/** Trim on the standing corners of brick, none on stone. */
const KITS: PieceKitSource[] = [{ voxelKitId: 'brick', materials: [BRICK], slots: { 'edge-out-vertical': { meshes: [{ weight: 1 }] } } }];
/** Brick breaks along ragged chunks, stone in whole cells that wear a look of their own. */
const LOOKS: DamageLooksSource[] = [
  { material: BRICK, looks: [{ material: 40, from: 11 }, { material: 41, from: 6 }] },
  { material: STONE, looks: [{ material: 42, from: 11 }], edge: 'square' },
];

const set = (s: PaletteStore, x: number, y: number, z: number, material: number, role: number, shape = SHAPE_FULL): void => s.setVoxel(x, y, z, { material, role, shape, wetness: 0 });

/** Ground 4 cells deep over chunks 0 and 1 (x), and what `build` puts on it. */
function world(build: (s: PaletteStore) => void): PaletteStore {
  const s = createWorldStore(grid);
  for (let x = 0; x < 64; x++) for (let z = 0; z < 32; z++) for (let y = 0; y < 4; y++) set(s, x, y, z, EARTH, VOXEL_ROLE.terrain);
  build(s);
  return s;
}

/** A brick house over the chunks' border: an L of walls with a doorway, a stone floor inside, a gable roof over one wing. */
function house(s: PaletteStore): void {
  const wall = (x: number, z: number): boolean => {
    const main = x >= 20 && x <= 40 && z >= 8 && z <= 16;
    const wing = x >= 20 && x <= 28 && z >= 8 && z <= 26;
    if (!main && !wing) return false;
    const inMain = x > 20 && x < 40 && z > 8 && z < 16;
    const inWing = x > 20 && x < 28 && z > 8 && z < 26;
    return !inMain && !inWing;
  };
  for (let x = 20; x <= 40; x++) for (let z = 8; z <= 26; z++) {
    const inside = (x >= 20 && x <= 40 && z <= 16) || (x >= 20 && x <= 28);
    for (let y = 4; y < 12; y++) if (wall(x, z) && !(z === 8 && x >= 30 && x <= 31 && y < 8)) set(s, x, y, z, x < 34 ? BRICK : STONE, VOXEL_ROLE.wall);
    if (inside && !wall(x, z)) set(s, x, 4, z, STONE, VOXEL_ROLE.floor);
  }
  for (let z = 7; z <= 17; z++) for (let x = 19; x <= 41; x++) set(s, x, 12 + Math.min(z - 7, 17 - z), z, TILE, VOXEL_ROLE.roof);
}

/** Loose cells of every kind a body can meet, some of them bodies touching only along an edge or at a corner. */
function rubble(s: PaletteStore): void {
  const rnd = mulberry32(11);
  for (let x = 8; x < 56; x++) for (let z = 4; z < 28; z++) for (let y = 4; y < 20; y++) {
    const r = rnd();
    if (r < 0.42) set(s, x, y, z, 2 + Math.floor(rnd() * 3), rnd() < 0.5 ? VOXEL_ROLE.wall : VOXEL_ROLE.floor);
    else if (r < 0.45) set(s, x, y, z, EARTH, VOXEL_ROLE.terrain, 1 + Math.floor(rnd() * SHAPE_FULL));
    else if (r < 0.46) set(s, x, y, z, 7, VOXEL_ROLE.liquid, 8);
    else if (r < 0.47) set(s, x, y, z, TILE, VOXEL_ROLE.roof);
    else if (r < 0.48) set(s, x, y, z, BRICK, VOXEL_ROLE.pillar);
  }
}

/** The house after hits at two of its corners, in a wall and by its doorway, holes with broken cells round them; and heaps of earth against its walls. */
function broken(s: PaletteStore): void {
  house(s);
  const rnd = mulberry32(5);
  const v = voxel();
  for (const hit of [[20, 7, 8], [40, 6, 8], [20, 9, 20], [33, 8, 8], [27, 12, 26]] as const) for (let x = 14; x < 46; x++) for (let y = 4; y < 16; y++) for (let z = 4; z < 30; z++) {
    s.voxelAt(x, y, z, v);
    const far = Math.hypot(x - hit[0], y - hit[1], z - hit[2]) + 0.6 * rnd();
    if (v.material === 0 || v.role === VOXEL_ROLE.terrain || far > 4) continue;
    if (far < 1.4) s.setVoxel(x, y, z, voxel());
    else set(s, x, y, z, v.material, v.role, Math.min(v.shape, Math.max(1, Math.round(far * 4))));
  }
  for (let x = 14; x < 46; x++) for (let z = 4; z < 30; z++) for (let y = 4, top = 3 + Math.floor(rnd() * 4); y < top; y++) {
    s.voxelAt(x, y, z, v);
    if (v.material === 0) set(s, x, y, z, EARTH, VOXEL_ROLE.terrain, y === top - 1 ? 1 + Math.floor(rnd() * SHAPE_FULL) : SHAPE_FULL);
  }
}

function drawn(s: PaletteStore, cx: number, edge: 8 | 16 | 32, table: PieceTable | null, relief = true): JoinedDraw {
  const ids = Array.from({ length: (grid.edge / edge) ** 3 }, (_, i) => i);
  const parts = deriveSectionsWithApron(grid, WORLD_RULES, buildApron(s, cx, 0, 0, jobRadius(WORLD_RULES)), (out) => s.exportChunk(cx, 0, 0, out), edge, ids, 0, { table, chunk: [cx, 0, 0] }, relief);
  return joinSectionsForDraw(grid.edge, edge, parts.map((p) => p.assembly), new Uint16Array(shaderGridSide(grid.edge) ** 3));
}

interface Face {
  /** World cells, the way it looks, its in-plane axes. */
  readonly at: readonly [number, number, number];
  readonly axis: number;
  readonly up: boolean;
  readonly u: number;
  readonly v: number;
  readonly still: boolean;
  /** Low u, high u, low v, high v. */
  readonly edges: readonly number[];
  /** What each corner does: low, high u, high v, both. */
  readonly corners: readonly number[];
}

function facesOf(d: JoinedDraw, cx: number): Face[] {
  const out: Face[] = [];
  const p = d.relief!.patches;
  for (let i = 0; i < p.length; i += RELIEF_PATCH_WORDS) {
    const a = p[i]!;
    const b = p[i + 1]!;
    const cell = (1 << BITS.cell) - 1;
    const dir = (a >>> BITS.direction) & 7;
    const axis = dir >> 1;
    const up = (dir & 1) === 1;
    out.push({
      at: [(a & cell) + cx * grid.edge, (a >>> BITS.cell) & cell, (a >>> (2 * BITS.cell)) & cell],
      axis,
      up,
      u: (axis + (up ? 1 : 2)) % 3,
      v: (axis + (up ? 2 : 1)) % 3,
      still: ((a >>> BITS.still) & 1) === 1,
      edges: [0, 1, 2, 3].map((k) => (b >>> (k * BITS.edge)) & 7),
      corners: [0, 1, 2, 3].map((k) => (b >>> (BITS.corners + k * BITS.corner)) & 7),
    });
  }
  return out;
}

/** The lattice point at a face's corner (bit 0: its u end, bit 1: its v end). */
function cornerOf(f: Face, k: number): [number, number, number] {
  const p: [number, number, number] = [...f.at];
  if (f.up) p[f.axis]!++;
  p[f.u]! += k & 1;
  p[f.v]! += k >> 1;
  return p;
}

/** What a face says of its corner `k`: that it is free, that it stays, or which way the surface looks there along x, y and z. */
function cornerSays(f: Face, k: number): string {
  const code = f.corners[k]!;
  if (code === RELIEF_CORNER.free) return 'free';
  if (code === RELIEF_CORNER.stays) return 'stays';
  const looks = ['', '', ''];
  looks[f.axis] = f.up ? '+' : '-';
  looks[f.u] = ((code - RELIEF_CORNER.carved) & 1) === 1 ? '+' : '-';
  looks[f.v] = ((code - RELIEF_CORNER.carved) & 2) === 2 ? '+' : '-';
  return looks.join('');
}

/** The two ends of a face's edge (low u, high u, low v, high v), as corner numbers. */
const ENDS = [[0, 2], [1, 3], [0, 1], [2, 3]] as const;

/** Every lattice edge of the faces, and what each face at it says of it. */
function edgesOf(faces: readonly Face[]): Map<string, { readonly f: Face; readonly code: number; readonly across: number }[]> {
  const out = new Map<string, { f: Face; code: number; across: number }[]>();
  for (const f of faces) f.edges.forEach((code, k) => {
    const key = ENDS[k]!.map((c) => cornerOf(f, c).join(',')).sort().join(' ');
    const at = out.get(key);
    const says = { f, code, across: k < 2 ? f.u : f.v };
    if (at === undefined) out.set(key, [says]);
    else at.push(says);
  });
  return out;
}

/** What is wrong with the faces' agreement at their edges and corners (none: nothing). */
function disagreements(faces: readonly Face[]): string[] {
  const bad: string[] = [];
  for (const [key, says] of edgesOf(faces)) {
    const codes = says.map((s) => s.code);
    if (codes.includes(RELIEF_EDGE.stays)) {
      if (codes.some((c) => c !== RELIEF_EDGE.stays)) bad.push(`${key}: stays for one face, ${codes.join('/')}`);
      continue;
    }
    if (says.length !== 2) {
      bad.push(`${key}: ${codes.join('/')} for ${says.length} faces`);
      continue;
    }
    const [a, b] = [says[0]!, says[1]!];
    const plane = a.f.axis === b.f.axis;
    if (plane !== (a.code === RELIEF_EDGE.flat) || plane !== (b.code === RELIEF_EDGE.flat)) bad.push(`${key}: ${codes.join('/')} on faces ${plane ? 'of one plane' : 'at an angle'}`);
    else if (!plane) {
      if ((a.code === RELIEF_EDGE.piece) !== (b.code === RELIEF_EDGE.piece)) bad.push(`${key}: a piece for one face alone`);
      // Each names the way the other looks.
      else if (a.code !== RELIEF_EDGE.piece && (a.code !== (b.f.up ? RELIEF_EDGE.creaseUp : RELIEF_EDGE.creaseDown) || b.code !== (a.f.up ? RELIEF_EDGE.creaseUp : RELIEF_EDGE.creaseDown))) bad.push(`${key}: ${codes.join('/')} for the wrong side`);
    }
  }
  const corners = new Map<string, string>();
  for (const f of faces) f.corners.forEach((_, k) => {
    const key = cornerOf(f, k).join(',');
    const says = cornerSays(f, k);
    if (corners.has(key) && corners.get(key) !== says) bad.push(`corner ${key}: ${corners.get(key)} and ${says}`);
    corners.set(key, says);
  });
  return bad;
}

const WORLDS = { house, rubble, broken };
const TABLES = [null, worldPieceTable(KITS, 7), worldPieceTable(KITS, 7, LOOKS)];

describe('relief patches', () => {
  for (const [name, build] of Object.entries(WORLDS)) {
    it(`cover the faces the bodies' triangles draw, once each (${name})`, () => {
      const s = world(build);
      for (const table of TABLES) for (const cx of [0, 1]) {
        const d = drawn(s, cx, 16, table);
        const view = new DataView(d.base.vertices.buffer, d.base.vertices.byteOffset);
        const point = (i: number): number[] => [0, 1, 2].map((a) => view.getUint16(d.base.indices[i]! * SURFACE_VERTEX_BYTES + 2 * a, true) / POSITION_STEPS_PER_CELL - 1);
        // By direction, plane and cell: how much of the cell's face the triangles cover (their area, by the cell they lie over).
        const area = new Map<string, number>();
        const from = d.base.indices.length - d.relief!.bodyIndices;
        for (let i = from; i < d.base.indices.length; i += 3) {
          const [a, b, c] = [point(i), point(i + 1), point(i + 2)] as [number[], number[], number[]];
          const e1 = b.map((q, k) => q - a[k]!);
          const e2 = c.map((q, k) => q - a[k]!);
          const n = [e1[1]! * e2[2]! - e1[2]! * e2[1]!, e1[2]! * e2[0]! - e1[0]! * e2[2]!, e1[0]! * e2[1]! - e1[1]! * e2[0]!];
          const axis = n.findIndex((q) => q !== 0);
          expect(n.filter((q) => q !== 0)).toHaveLength(1);
          const key = `${axis}${n[axis]! > 0 ? '+' : '-'} ${a[axis]}`;
          area.set(key, (area.get(key) ?? 0) + Math.abs(n[axis]!) / 2);
        }
        const faces = facesOf(d, 0);
        expect(new Set(faces.map((f) => `${f.at.join()} ${f.axis}${f.up}`)).size).toBe(faces.length);
        const cells = new Map<string, number>();
        for (const f of faces) {
          const key = `${f.axis}${f.up ? '+' : '-'} ${f.at[f.axis]! + (f.up ? 1 : 0)}`;
          cells.set(key, (cells.get(key) ?? 0) + 1);
        }
        expect(faces.length).toBeGreaterThan(200);
        expect([...cells].sort()).toEqual([...area].sort());
      }
    });

    it(`say the same of an edge or a corner on every face at it, across sections and chunks (${name})`, () => {
      const s = world(build);
      for (const table of TABLES) {
        const faces = [0, 1].flatMap((cx) => facesOf(drawn(s, cx, 16, table), cx));
        expect(disagreements(faces)).toEqual([]);
        // The sections' size changes nothing of what is said.
        const key = (f: Face): string => JSON.stringify(f);
        expect([0, 1].flatMap((cx) => facesOf(drawn(s, cx, 32, table), cx)).map(key).sort()).toEqual(faces.map(key).sort());
      }
    });
  }

  it('carve a corner three ways where the surface there looks along x, y and z, one way along each', () => {
    // Every pattern of bodies round a point, apart from one another in one chunk's air.
    const patterns = Array.from({ length: 254 }, (_, i) => i + 1);
    const middle = (p: number): [number, number, number] => [2 + 4 * (p % 8), 6 + 4 * (Math.floor(p / 8) % 6), 2 + 4 * Math.floor(p / 48)];
    const s = world((w) => {
      for (const p of patterns) for (let o = 0; o < 8; o++) if ((p >> o) & 1) {
        const [x, y, z] = middle(p);
        set(w, x - 1 + (o & 1), y - 1 + ((o >> 1) & 1), z - 1 + (o >> 2), BRICK, VOXEL_ROLE.wall);
      }
    });
    const says = new Map<string, string>();
    for (const f of facesOf(drawn(s, 0, 16, null), 0)) for (let k = 0; k < 4; k++) says.set(cornerOf(f, k).join(), cornerSays(f, k));
    /** Whether the bodies of `p` go on away from every way of `out` (bit k: + along axis k): each has one behind it along each axis. */
    const slopes = (p: number, out: number): boolean => Array.from({ length: 8 }, (_, o) => o).every((o) => ((p >> o) & 1) === 0 || [1, 2, 4].every((bit) => ((o ^ out) & bit) !== 0 || ((p >> (o ^ bit)) & 1) === 1));
    const counts = { carved: 0, free: 0, stays: 0 };
    for (const p of patterns) {
      const got = says.get(middle(p).join());
      // Along an axis the two halves are alike along, the surface looks neither way: any one slope is as good as the other.
      const ways = Array.from({ length: 8 }, (_, out) => out).filter((out) => slopes(p, out));
      if (ways.length === 1) {
        expect(got, `bodies ${p.toString(2)}`).toBe([1, 2, 4].map((bit) => ((ways[0]! & bit) !== 0 ? '+' : '-')).join(''));
        counts.carved++;
      } else {
        expect(got, `bodies ${p.toString(2)}`).toBe(ways.length > 1 ? 'free' : 'stays');
        counts[ways.length > 1 ? 'free' : 'stays']++;
      }
    }
    // A cell alone or missing (8 + 8), three or five in an angle (24 + 24), four round one (8); a line of two or of six, a plane.
    expect(counts).toEqual({ carved: 72, free: 30, stays: 152 });
  });

  it('let a corner without a way of its own move only where the surface runs straight through it', () => {
    const faces = [0, 1].flatMap((cx) => facesOf(drawn(world(house), cx, 16, worldPieceTable(KITS, 7)), cx));
    // By lattice point: the free ones' edges that turn.
    const turns = new Map<string, Set<string>>();
    for (const f of faces) f.edges.forEach((code, k) => {
      for (const c of ENDS[k]!) {
        if (f.corners[c] !== RELIEF_CORNER.free) continue;
        const key = cornerOf(f, c).join();
        const at = turns.get(key) ?? new Set<string>();
        turns.set(key, at);
        expect(code, `an edge that stays at the free corner ${key}`).not.toBe(RELIEF_EDGE.stays);
        if (code !== RELIEF_EDGE.flat) at.add(`${code === RELIEF_EDGE.piece ? 'piece' : 'bare'} ${3 - f.axis - (k < 2 ? f.u : f.v)}`);
      }
    });
    // One plane (nothing turns), or one line that carries trim on both halves or on neither.
    for (const [key, at] of turns) expect(at.size, `${key}: ${[...at].join(', ')}`).toBeLessThanOrEqual(1);
    expect([...turns.values()].some((at) => at.has('piece 1'))).toBe(true);
    expect([...turns.values()].some((at) => at.has('bare 1'))).toBe(true);
  });

  it('keep still what a roof lies on, and the edges trim stands on apart', () => {
    const faces = [0, 1].flatMap((cx) => facesOf(drawn(world(house), cx, 16, worldPieceTable(KITS, 7)), cx));
    const top = faces.filter((f) => f.axis === 1 && f.up && f.at[1] === 11 && f.at[2] === 8);
    expect(top.length + faces.filter((f) => f.at[1] === 11 && f.at[2] === 8 && f.axis === 2).length).toBeGreaterThan(10);
    for (const f of faces) if (f.still) expect(f.edges).toEqual([3, 3, 3, 3]);
    // The front's brick corner (x 20) wears trim up its middle, its stone one (x 40) is bare.
    const corner = (x: number, u: number): number => {
      const f = faces.find((q) => q.axis === 2 && !q.up && q.at[0] === x && q.at[1] === 7 && q.at[2] === 8)!;
      return f.edges[(f.u === 0 ? 0 : 2) + u]!;
    };
    expect(corner(20, 0)).toBe(RELIEF_EDGE.piece);
    expect(corner(40, 1)).toBe(RELIEF_EDGE.creaseUp);
  });

  it('leave an edge straight for the trim that is drawn on it, and for none that is broken off', () => {
    const s = world(broken);
    const trims = [KITS, []].map((kits) => {
      const table = worldPieceTable(kits, 7, LOOKS.map((l) => ({ ...l, edge: 'square' as const })));
      const draws = [0, 1].map((cx) => drawn(s, cx, 16, table));
      const under = [...edgesOf(draws.flatMap((d, cx) => facesOf(d, cx))).values()].filter((says) => says[0]!.code === RELIEF_EDGE.piece);
      return [under.length, draws.reduce((n, d) => n + d.instances.count, 0)];
    });
    expect(trims[0]![0]).toBe(trims[0]![1]);
    expect(trims[0]![0]).toBeGreaterThan(10);
    expect(trims[1]).toEqual([0, 0]);
  });

  it('change nothing else of a derive, and draw a chunk plain until every section has its own', () => {
    const s = world(house);
    const ids = Array.from({ length: 8 }, (_, i) => i);
    const apron = buildApron(s, 0, 0, 0, jobRadius(WORLD_RULES));
    const derive = (relief: boolean): ReturnType<typeof deriveSectionsWithApron> => deriveSectionsWithApron(grid, WORLD_RULES, apron, (out) => s.exportChunk(0, 0, 0, out), 16, ids, 0, undefined, relief);
    const [plain, carved] = [derive(false), derive(true)];
    for (const id of ids) {
      expect(carved[id]!.hash).toBe(plain[id]!.hash);
      expect(encodeDerived(carved[id]!.assembly!)).toEqual(encodeDerived(plain[id]!.assembly!));
    }
    const join = (of: (id: number) => (typeof plain)[number]): JoinedDraw => joinSectionsForDraw(32, 16, ids.map((id) => of(id).assembly), new Uint16Array(shaderGridSide(32) ** 3));
    const bodied = ids.find((id) => (carved[id]!.assembly!.relief?.bodyIndices ?? 0) > 0)!;
    expect(join((id) => (id === bodied ? plain : carved)[id]!).relief).toBeUndefined();
    const whole = join((id) => carved[id]!);
    const flat = join((id) => plain[id]!);
    expect(whole.relief!.bodyIndices).toBeGreaterThan(0);
    // The same triangles, the bodies' moved behind the roof's.
    const tris = (d: JoinedDraw): string[] => Array.from({ length: d.base.indices.length / 3 }, (_, t) => d.base.indices.slice(3 * t, 3 * t + 3).join()).sort();
    expect(tris(whole)).toEqual(tris(flat));
  });
});
