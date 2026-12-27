/**
 * Carved faces close up. Each face is worked out alone, from its patch record, so a crack shows as a triangle's edge
 * that no other triangle runs along the other way. Here the steps the GPU runs carve whole buildings and loose rubble
 * on the CPU, in 32-bit floats, over heights that jump from one millimetre to the next: whatever two faces read at
 * places that are not the very same tears them apart.
 */
import * as THREE from 'three';
import { describe, expect, it } from 'vitest';
import { F32_SCALAR_OPS, mulberry32, tileHash } from '@thirdlight/shared';
import { buildApron, chunkGrid, createWorldStore, deriveSectionsWithApron, jobRadius, joinSectionsForDraw, RELIEF_CORNER, RELIEF_EDGE, RELIEF_PATCH_BITS as BITS, RELIEF_PATCH_WORDS, SHAPE_FULL, shaderGridSide, VOXEL_ROLE, VOXEL_SIZE_M, WORLD_RULES, worldPieceTable, type PaletteStore } from '@thirdlight/voxel';

import { reliefLattices } from './voxel-relief-lattice';
import { RELIEF_MAX_LEVEL, RELIEF_MESH_LEVEL, RELIEF_UNIT_M, RELIEF_UNITS, reliefEase, reliefLevel, reliefShift, reliefTurned, reliefVertex, reliefWorn, type ReliefEye, type ReliefOps, type ReliefStep } from './voxel-relief-shape';

const F32: ReliefOps<number, boolean> = { ...F32_SCALAR_OPS, hold: (a) => a, when: (c, make, or) => (c ? make() : or) };
const f = Math.fround;
type V3 = [number, number, number];

const grid = chunkGrid(32);
const [EARTH, BRICK, STONE, PLASTER, TILE] = [1, 3, 4, 5, 6];
/** Metres deep, by material; a ceiling of plaster has no height at all. */
const DEPTH: Readonly<Record<number, number>> = { [BRICK]: 0.04, [STONE]: 0.1, [PLASTER]: 0.008 };
const KITS = [{ voxelKitId: 'brick', materials: [BRICK], slots: { 'edge-out-vertical': { meshes: [{ weight: 1 }] } } }];

const set = (s: PaletteStore, x: number, y: number, z: number, material: number, role: number, shape = SHAPE_FULL): void => s.setVoxel(x, y, z, { material, role, shape, wetness: 0 });

/** A house across the border of chunks 0 and 1 on flat ground: brick (trim up its corners), then stone (bare), a doorway, a floor, a stepped wall, a roof. */
function house(s: PaletteStore): void {
  for (let x = 24; x < 44; x++) for (let z = 4; z < 20; z++) set(s, x, 0, z, EARTH, VOXEL_ROLE.terrain);
  for (let x = 28; x < 38; x++) for (let z = 8; z < 16; z++) {
    const wall = x === 28 || x === 37 || z === 8 || z === 15;
    if (!wall) set(s, x, 1, z, STONE, VOXEL_ROLE.floor);
    else for (let y = 1; y < 7; y++) if (!(z === 8 && (x === 32 || x === 33) && y < 5)) set(s, x, y, z, x < 33 ? BRICK : STONE, VOXEL_ROLE.wall);
    if (!wall) set(s, x, 6, z, PLASTER, VOXEL_ROLE.floor);
  }
  for (let y = 1; y < 5; y++) for (let x = 38; x < 43 - y; x++) set(s, x, y, 12, PLASTER, VOXEL_ROLE.wall);
  for (let x = 27; x < 39; x++) for (let z = 7; z < 17; z++) set(s, x, 7 + Math.min(z - 7, 16 - z), z, TILE, VOXEL_ROLE.roof);
}

/** Loose bodies of three materials across the same border, some touching along an edge or at a corner alone, among what bodies meet: earth, water, posts. */
function rubble(s: PaletteStore): void {
  const rnd = mulberry32(5);
  for (let x = 27; x < 37; x++) for (let y = 2; y < 9; y++) for (let z = 8; z < 17; z++) {
    const r = rnd();
    if (r < 0.45) set(s, x, y, z, [BRICK, STONE, PLASTER][Math.floor(rnd() * 3)]!, rnd() < 0.5 ? VOXEL_ROLE.wall : VOXEL_ROLE.floor);
    else if (r < 0.48) set(s, x, y, z, EARTH, VOXEL_ROLE.terrain, 1 + Math.floor(rnd() * SHAPE_FULL));
    else if (r < 0.49) set(s, x, y, z, 7, VOXEL_ROLE.liquid, 8);
    else if (r < 0.5) set(s, x, y, z, BRICK, VOXEL_ROLE.pillar);
  }
}

interface Face {
  /** Its low corner (metres), the direction it looks (axis · 2 + 1 toward +), its axis and its sign, its in-plane axes. */
  readonly at: V3;
  readonly cell: V3;
  readonly look: number;
  readonly axis: number;
  readonly sign: number;
  readonly across: readonly [number, number];
  readonly still: boolean;
  readonly edges: [number, number, number, number];
  readonly corners: [number, number, number, number];
}

function facesOf(s: PaletteStore, trim: boolean): Face[] {
  const table = trim ? worldPieceTable(KITS, 7) : null;
  return [0, 1].flatMap((cx) => {
    const ids = Array.from({ length: 8 }, (_, i) => i);
    const parts = deriveSectionsWithApron(grid, WORLD_RULES, buildApron(s, cx, 0, 0, jobRadius(WORLD_RULES)), (out) => s.exportChunk(cx, 0, 0, out), 16, ids, 0, { table, chunk: [cx, 0, 0] }, true);
    const p = joinSectionsForDraw(grid.edge, 16, parts.map((q) => q.assembly), new Uint16Array(shaderGridSide(grid.edge) ** 3)).relief!.patches;
    return Array.from({ length: p.length / RELIEF_PATCH_WORDS }, (_, i): Face => {
      const [a, b] = [p[i * RELIEF_PATCH_WORDS]!, p[i * RELIEF_PATCH_WORDS + 1]!];
      const mask = (1 << BITS.cell) - 1;
      const look = (a >>> BITS.direction) & 7;
      const axis = look >> 1;
      const up = look & 1;
      const cell: V3 = [(a & mask) + cx * grid.edge, (a >>> BITS.cell) & mask, (a >>> (2 * BITS.cell)) & mask];
      const at = cell.map((c, k) => (c + (k === axis ? up : 0)) * VOXEL_SIZE_M) as V3;
      const four = (of: (k: number) => number): [number, number, number, number] => [of(0), of(1), of(2), of(3)];
      return { at, cell, look, axis, sign: up * 2 - 1, across: [(axis + 2 - up) % 3, (axis + 1 + up) % 3], still: ((a >>> BITS.still) & 1) === 1, edges: four((k) => (b >>> (k * BITS.edge)) & 7), corners: four((k) => (b >>> (BITS.corners + k * BITS.corner)) & 7) };
    });
  });
}

const move = (p: V3, axis: number, by: number): V3 => p.map((q, k) => (k === axis ? f(q + by) : q)) as V3;
const length = (a: V3, b: V3): number => f(Math.hypot(f(a[0] - b[0]), f(a[1] - b[1]), f(a[2] - b[2])));

/** The heights of a world: how far below a face the surface lies at a point of it, and how deep its material is there. */
interface Heights {
  read(p: V3, look: number): readonly [number, number];
  /** The depth of a cell's own material on a face that looks `look`. */
  depth(cell: V3, look: number): number;
}

/** `height` (0 … 1) by place and side, over the materials blended across the cells' borders as the surface blends them. */
function heightsOf(s: PaletteStore, height: (p: V3, look: number) => number): Heights {
  const depth = ([x, y, z]: V3, look: number): number => {
    const v = s.voxelAt(x, y, z, { material: 0, role: 0, shape: 0, wetness: 0 });
    return v.role === VOXEL_ROLE.terrain || (v.material === PLASTER && look === 2) ? 0 : (DEPTH[v.material] ?? 0);
  };
  return {
    depth,
    read(p, look) {
      const axis = look >> 1;
      const inside = move(p, axis, (look & 1 ? -1 : 1) * 0.1);
      let sum = 0;
      let all = 0;
      for (let k = 0; k < 8; k++) {
        const c = inside.map((q, a) => Math.floor(q / VOXEL_SIZE_M - 0.5) + ((k >> a) & 1)) as V3;
        const w = c.reduce((o, q, a) => o * Math.max(0, Math.min(1, (0.5 - Math.abs(inside[a]! / VOXEL_SIZE_M - q - 0.5)) / 0.2 + 0.5)), 1);
        const d = depth(c, look);
        if (w <= 0 || s.voxelAt(...c, { material: 0, role: 0, shape: 0, wetness: 0 }).material === 0) continue;
        sum += w * d;
        all += w;
      }
      const d = all > 0 ? f(sum / all) : 0;
      return [f(d * f(1 - height(p, look))), d];
    },
  };
}

/** Jumps every millimetre, and by side. */
const jagged = (p: V3, look: number): number => tileHash(Math.round(p[0] * 1000) + 31 * look, Math.round(p[1] * 1000) * 4096 + Math.round(p[2] * 1000), 9) / 2 ** 32;
/** Rolls over a decimetre or two. */
const rolling = (p: V3, look: number): number => 0.5 + 0.5 * Math.sin(p[0] * 31 + look) * Math.sin(p[1] * 37 + 1) * Math.sin(p[2] * 29 + 2);

const step = (level: number): ReliefStep<number> => ({ units: 2 ** (RELIEF_MAX_LEVEL - level), per: 2 ** (level - RELIEF_MAX_LEVEL) });
/** The edge's place on its face: across its first axis (0, 1) or its second, at the low or the high end. */
const INSET = 0.03;

interface View {
  readonly eye: V3;
  readonly split: ReliefEye<number>;
  /** How much of the carving shows, by place. */
  weight(p: V3): number;
}

/** The level of each edge and of the inside, as the pass finds them. */
function levelsOf(face: Face, h: Heights, view: View): { edges: number[]; level: number } {
  const own = h.depth(face.cell, face.look);
  const middle = (s: number, t: number): V3 => move(move(face.at, face.across[0], s), face.across[1], t);
  const half = VOXEL_SIZE_M / 2;
  const edges = face.edges.map((kind, k) => {
    const b = face.across[k >> 1]!;
    const side = (k & 1) * 2 - 1;
    const p = k < 2 ? middle((k & 1) * VOXEL_SIZE_M, half) : middle(half, (k & 1) * VOXEL_SIZE_M);
    let beside = own;
    if (kind === RELIEF_EDGE.flat) beside = h.depth(move(face.cell, b, side), face.look);
    else if (kind !== RELIEF_EDGE.stays) {
      const up = kind === RELIEF_EDGE.creaseUp ? 1 : -1;
      beside = h.depth(up === side ? face.cell : move(move(face.cell, b, side), face.axis, face.sign), 2 * b + (up > 0 ? 1 : 0));
    }
    return reliefLevel(F32, view.split, face.still ? RELIEF_EDGE.stays : kind, length(p, view.eye), Math.max(own, beside));
  });
  return { edges, level: Math.max(...edges, reliefLevel(F32, view.split, face.still ? RELIEF_EDGE.stays : RELIEF_EDGE.flat, length(middle(half, half), view.eye), own)) };
}

const lattices = reliefLattices();

/** A face's triangles as the vertex stage places them, and by how much each lies the right way round on the face's plane. */
function carve(face: Face, h: Heights, view: View, out: (a: V3, b: V3, c: V3, turn: number) => void): number {
  const { edges, level } = levelsOf(face, h, view);
  const steps = edges.map(step) as unknown as [ReliefStep<number>, ReliefStep<number>, ReliefStep<number>, ReliefStep<number>];
  const [au, av] = face.across;
  const place = (i: number, j: number): { p: V3; s: number; t: number } => {
    const [x, y] = reliefVertex(F32, i, j, step(level), steps);
    const [s, t] = [f(x * RELIEF_UNIT_M), f(y * RELIEF_UNIT_M)];
    const at = move(move(face.at, au, s), av, t);
    const [ds, dt, down] = reliefShift(F32, { s, t, edges: face.edges, corners: face.corners, weight: face.still ? 0 : view.weight(at) }, {
      face: (ds2, dt2) => h.read(move(move(at, au, ds2), av, dt2), face.look),
      crease: (edge, along) => {
        const b = face.across[edge >> 1]!;
        const side = (edge & 1) * 2 - 1;
        const up = face.edges[edge]! === RELIEF_EDGE.creaseUp ? 1 : -1;
        const e = edge < 2 ? move(move(face.at, au, (edge & 1) * VOXEL_SIZE_M), av, along) : move(move(face.at, au, along), av, (edge & 1) * VOXEL_SIZE_M);
        const other = 2 * b + (up > 0 ? 1 : 0);
        // Both faces read the same one of the two, a little inside it.
        return face.look < other ? h.read(move(e, b, -side * INSET), face.look) : h.read(move(e, face.axis, (up === side ? -1 : 1) * face.sign * INSET), other);
      },
      // The one that looks along x of those at it, whichever asks.
      corner: (s2, t2, looks) => h.read(move(move(face.at, au, s2), av, t2), [face.sign, ...looks][[face.axis, au, av].indexOf(0)]! > 0 ? 1 : 0),
    });
    return { p: move(move(move(at, au, ds), av, dt), face.axis, -face.sign * down), s: s + ds, t: t + dt };
  };
  const mesh = Math.min(level, RELIEF_MESH_LEVEL);
  const { firstIndex, indexCount, baseVertex } = lattices.levels[mesh]!;
  const n = 2 ** (level - mesh);
  for (let si = 0; si < n; si++) for (let sj = 0; sj < n; sj++) for (let k = 0; k < indexCount; k += 3) {
    const [a, b, c] = [0, 1, 2].map((q) => {
      const v = (baseVertex + lattices.indices[firstIndex + k + q]!) * 2;
      return place(si * 2 ** mesh + lattices.places[v]!, sj * 2 ** mesh + lattices.places[v + 1]!);
    }) as [ReturnType<typeof place>, ReturnType<typeof place>, ReturnType<typeof place>];
    out(a.p, b.p, c.p, (b.s - a.s) * (c.t - a.t) - (b.t - a.t) * (c.s - a.s));
  }
  return level;
}

/** The lattice edges (cells) no face carves: the only ones the surface may end at. */
function endsOf(faces: readonly Face[]): Set<string> {
  const out = new Set<string>();
  for (const face of faces) face.edges.forEach((kind, k) => {
    if (kind !== RELIEF_EDGE.stays) return;
    const from = move(face.at, face.across[k >> 1]!, (k & 1) * VOXEL_SIZE_M);
    out.add([from.join(), move(from, face.across[1 - (k >> 1)]!, VOXEL_SIZE_M).join()].sort().join(' '));
  });
  return out;
}

/** The triangle edges that no triangle runs along the other way, less those at the surface's ends. */
function cracks(faces: readonly Face[], h: Heights, view: View): { open: string[]; triangles: number; levels: Set<number> } {
  const sides = new Map<string, number>();
  const levels = new Set<number>();
  let triangles = 0;
  for (const face of faces) {
    levels.add(carve(face, h, view, (a, b, c) => {
      const [p, q, r] = [a.join(), b.join(), c.join()];
      if (p === q || q === r || r === p) return;
      triangles++;
      for (const [from, to] of [[p, q], [q, r], [r, p]] as const) {
        const back = `${to} ${from}`;
        const there = sides.get(back) ?? 0;
        if (there > 1) sides.set(back, there - 1);
        else if (there === 1) sides.delete(back);
        else sides.set(`${from} ${to}`, (sides.get(`${from} ${to}`) ?? 0) + 1);
      }
    }));
  }
  const ends = endsOf(faces);
  return { open: [...sides.keys()].filter((e) => !ends.has(e.split(' ').sort().join(' '))), triangles, levels };
}

const near: ReliefEye<number> = { pixelPerMetre: f(0.0011), pixelM: 0, points: 4, end: 16 };
const views: Record<string, View> = {
  // From a hand's breadth off the wall to the far end of the house: every level, then none.
  'close to a wall': { eye: [f(16.2), f(1.7), f(3.9)], split: { ...near, points: 36 }, weight: () => 1 },
  // The carving fades out across the building, and into a chunk that is drawn flat beside it.
  'where the carving ends': { eye: [f(13.3), f(2.2), f(1.4)], split: { ...near, points: 40, end: 5 }, weight: (p) => f(reliefEase(F32, f(f(5 - length(p, [f(13.3), f(2.2), f(1.4)])) / 2)) * reliefEase(F32, f(f(Math.max(0, 17 - p[0])) / 0.25))) },
};

describe('carved faces', () => {
  for (const [world, build] of Object.entries({ house, rubble })) for (const [name, view] of Object.entries(views)) {
    it(`close up along every edge of a ${world}, seen from ${name}`, () => {
      const s = createWorldStore(grid);
      build(s);
      for (const trim of world === 'house' ? [false, true] : [false]) {
        const faces = facesOf(s, trim);
        expect(faces.length).toBeGreaterThan(500);
        const { open, triangles, levels } = cracks(faces, heightsOf(s, jagged), view);
        expect(open.slice(0, 5)).toEqual([]);
        expect(triangles).toBeGreaterThan(faces.length * 4);
        expect(levels.size).toBeGreaterThan(name === 'close to a wall' ? 4 : 2);
      }
    });
  }

  it('lie as deep as their heights everywhere, at the tips, the ends of steps and the inner corners of a body too', () => {
    const s = createWorldStore(grid);
    const block = (at: V3, size: V3, except: (x: number, y: number, z: number) => boolean = () => false): void => {
      for (let x = 0; x < size[0]; x++) for (let y = 0; y < size[1]; y++) for (let z = 0; z < size[2]; z++) if (!except(x, y, z)) set(s, at[0] + x, at[1] + y, at[2] + z, STONE, VOXEL_ROLE.wall);
    };
    // Standing apart in the air over the chunks' border: a post, steps, a block on a slab, a block with a corner out, three arms.
    block([29, 4, 4], [1, 3, 1]);
    block([28, 4, 8], [5, 4, 2], (x, y) => y > x);
    block([28, 4, 13], [5, 2, 5], (x, y, z) => y === 1 && (x < 1 || x > 3 || z < 1 || z > 3));
    block([30, 4, 20], [3, 3, 3], (x, y, z) => x > 0 && y > 0 && z > 0);
    block([30, 10, 20], [3, 3, 3], (x, y, z) => (x > 0 ? 1 : 0) + (y > 0 ? 1 : 0) + (z > 0 ? 1 : 0) > 1);
    const faces = facesOf(s, false);
    const kinds = new Set(faces.flatMap((face) => face.corners));
    expect(kinds.has(RELIEF_CORNER.stays)).toBe(false);
    expect(kinds.size).toBeGreaterThan(4);
    /** How far `p` lies inside the bodies, along whichever axis is nearest out. */
    const inside = (p: V3): number => {
      const c = p.map((q) => Math.floor(q / VOXEL_SIZE_M)) as V3;
      let least = VOXEL_SIZE_M;
      for (let k = 0; k < 27; k++) {
        const at = [c[0] + (k % 3) - 1, c[1] + (Math.floor(k / 3) % 3) - 1, c[2] + Math.floor(k / 9) - 1] as V3;
        if (s.voxelAt(...at, { material: 0, role: 0, shape: 0, wetness: 0 }).material !== 0) continue;
        least = Math.min(least, Math.max(...at.map((q, a) => Math.max(q * VOXEL_SIZE_M - p[a]!, p[a]! - (q + 1) * VOXEL_SIZE_M, 0))));
      }
      return least;
    };
    for (const deep of [0.02, 0.1]) {
      const h: Heights = { read: () => [deep, deep], depth: () => deep };
      let off = 0;
      for (const face of faces) carve(face, h, { ...views['close to a wall']!, eye: [16, 4, 6] }, (a, b, c) => {
        for (const p of [a, b, c]) off = Math.max(off, Math.abs(inside(p) - deep));
      });
      expect(off).toBeLessThan(1e-5);
    }
  });

  it('never fold over themselves where their heights roll, however deep, by a corner or the foot of a wall', () => {
    const s = createWorldStore(grid);
    house(s);
    const h = heightsOf(s, rolling);
    let folded = 0;
    let moved = 0;
    for (const face of facesOf(s, true)) carve(face, h, views['close to a wall']!, (a, b, c, turn) => {
      if (turn < -1e-7) folded++;
      if (turn > 0 && [a, b, c].some((p) => p.some((q) => q % (VOXEL_SIZE_M / RELIEF_UNITS) !== 0))) moved++;
    });
    expect(moved).toBeGreaterThan(10_000);
    expect(folded).toBe(0);
  });
});

describe('a body\'s outer corner', () => {
  const DEEP = 0.1;
  const FINE = 0.004;
  const SIZE = VOXEL_SIZE_M;
  /** What a face's normal is at (s, t), points standing `spacing` apart. */
  const normalAt = (face: Face, s: number, t: number, spacing = FINE): V3 => {
    const [u, v] = reliefWorn(F32, { s: f(s), t: f(t), edges: face.edges, corners: face.corners, weight: 1 }, f(DEEP), f(spacing));
    const n: V3 = [0, 0, 0];
    n[face.axis] = face.sign;
    n[face.across[0]] = u;
    n[face.across[1]] = v;
    return n.map((q) => q / Math.hypot(...n)) as V3;
  };
  const placeOf = (face: Face, s: number, t: number): string => move(move(face.at, face.across[0], s), face.across[1], t).join();
  const outer = (face: Face, k: number): boolean => face.edges[k] === ((k & 1) === 1 ? RELIEF_EDGE.creaseUp : RELIEF_EDGE.creaseDown);
  /** The point `along` edge `k` of a face, `off` metres in from it. */
  const on = (k: number, along: number, off = 0): [number, number] => {
    const across = (k & 1) === 1 ? SIZE - off : off;
    return k < 2 ? [across, along] : [along, across];
  };

  it('is shaded alike by every face at it, and each shades as ever a little way off', () => {
    const s = createWorldStore(grid);
    house(s);
    for (let y = 1; y < 4; y++) set(s, 29, 20 + y, 29, STONE, VOXEL_ROLE.wall);
    const at = new Map<string, V3[]>();
    const add = (place: string, n: V3): void => void at.set(place, [...(at.get(place) ?? []), n]);
    let tips = 0;
    for (const face of facesOf(s, false)) {
      for (let k = 0; k < 4; k++) {
        if (!outer(face, k)) continue;
        for (let i = 1; i < 8; i++) {
          add(placeOf(face, ...on(k, (i / 8) * SIZE)), normalAt(face, ...on(k, (i / 8) * SIZE)));
          const off = normalAt(face, ...on(k, SIZE / 2, DEEP / 2));
          expect(off[face.axis]).toBeCloseTo(face.sign, 6);
        }
      }
      // Where three outer corners meet all three faces shade alike.
      for (let i = 0; i < 4; i++) {
        if (face.corners[i]! < RELIEF_CORNER.carved || !outer(face, i & 1) || !outer(face, 2 + (i >> 1))) continue;
        tips++;
        const n = normalAt(face, (i & 1) * SIZE, (i >> 1) * SIZE);
        for (const q of n) expect(Math.abs(q)).toBeCloseTo(1 / Math.sqrt(3), 5);
      }
    }
    expect(tips).toBeGreaterThanOrEqual(24);
    expect(at.size).toBeGreaterThan(500);
    for (const [place, normals] of at) {
      expect(normals.length, place).toBe(2);
      for (let a = 0; a < 3; a++) expect(normals[0]![a], place).toBeCloseTo(normals[1]![a]!, 5);
      expect(Math.max(...normals[0]!.map(Math.abs)), place).toBeCloseTo(Math.SQRT1_2, 5);
    }
  });

  it('is left sharp where points stand too far apart to round it, and never an inner one', () => {
    const s = createWorldStore(grid);
    house(s);
    let inner = 0;
    for (const face of facesOf(s, false)) for (let k = 0; k < 4; k++) {
      const n = normalAt(face, ...on(k, SIZE / 2), outer(face, k) ? 100 : FINE);
      expect(Math.abs(n[face.axis]!)).toBeCloseTo(1, 5);
      if (!outer(face, k) && face.edges[k] !== RELIEF_EDGE.flat) inner++;
    }
    expect(inner).toBeGreaterThan(20);
  });
});

describe('a structure grid\'s frame', () => {
  it('is turned out of as three.js turns the grid\'s root', () => {
    const root = new THREE.Object3D();
    for (const yaw of [0, 0.35, Math.PI / 2, 2.4, -1.1]) {
      root.rotation.y = yaw;
      root.updateMatrixWorld();
      for (const [x, y, z] of [[3.5, 1, -7.25], [-16, 0, 0.125], [0, 2, 9]] as V3[]) {
        const to = root.localToWorld(new THREE.Vector3(x, y, z));
        const [tx, tz] = reliefTurned(F32, x, z, f(Math.cos(yaw)), f(Math.sin(yaw)));
        expect(tx).toBeCloseTo(to.x, 5);
        expect(tz).toBeCloseTo(to.z, 5);
      }
    }
  });
});
