/**
 * See-through's cells on the generated town's houses (the world rules' derive in this process, the open regions
 * stitched over a box of 6 × 3 × 6 chunks, as open-regions-town.test.ts): a subject on the ground floor of a house
 * of two storeys or more, seen from a steep (52°) and a level camera from outside. The cells thinned hide the body or
 * run on from those across the faces the camera sees, inside the circle; nothing behind the subject, no floor; the
 * cut-away takes the storey above and every column of the room. Neutral fixtures (a straight wall and one beside the
 * subject; two rooms side by side; a hall wider and taller than the cells' box) show a wall beside the subject is never
 * chosen, a neighbour's room is never cut, a hall is cut whole, and the read bound (the cut chosen first).
 */
import { describe, expect, it } from 'vitest';
import { OpenRegionStitch, SEE_THROUGH_CELL_READS, SEE_THROUGH_MASK_EDGE, seeThroughCells, seeThroughCutReads, seeThroughPastSubject, type OpenRegionInfo, type RegionStreamerView, type SeeThroughCellReader, type SeeThroughCut, type SeeThroughFocus } from '@thirdlight/voxel';

import { walkWorld, WALK_GRID } from './walk-world';
import { townWorld } from './worlds';

const M = 0.5;
const E = SEE_THROUGH_MASK_EDGE;
const HEIGHT = 1.8;
const RADIUS = 0.3;

/** A chosen cell's world cell from its index in the box. */
function cellsOf(origin: readonly number[], list: Uint32Array): [number, number, number][] {
  return [...list].map((i) => [origin[0]! + (i % E), origin[1]! + (Math.floor(i / E) % E), origin[2]! + Math.floor(i / (E * E))]);
}

/** Whether cut-away's columns take column (x, z) (world cells). */
function cutsColumn(c: SeeThroughCut | null, x: number, z: number): boolean {
  if (c === null) return false;
  const lx = x - c.x;
  const lz = z - c.z;
  return lx >= 0 && lz >= 0 && lx < c.width && lz < c.depth && c.columns[lx + c.width * lz] === 1;
}

/** A subject standing at cell (x, y, z) (its feet on the cell's floor) seen from `eye` offset (metres) with a circle of `circle` metres. */
function focusAt(x: number, y: number, z: number, eye: readonly [number, number, number], circle: number, cut = false): SeeThroughFocus {
  const feet = y * M;
  const centre: [number, number, number] = [(x + 0.5) * M, feet + HEIGHT / 2, (z + 0.5) * M];
  const e: [number, number, number] = [centre[0] + eye[0], centre[1] + eye[1], centre[2] + eye[2]];
  const d = Math.hypot(...eye);
  return { eye: e, centre, feet, height: HEIGHT, radius: RADIUS, circle, padding: 0.3, perspective: true, cut, forward: [-eye[0] / d, -eye[1] / d, -eye[2] / d] };
}

/** How far a cell's centre lies past the subject along the camera's ground direction (metres; positive: behind it). */
function behind(f: SeeThroughFocus, c: readonly number[]): number {
  const hx = f.centre[0] - f.eye[0];
  const hz = f.centre[2] - f.eye[2];
  const l = Math.hypot(hx, hz);
  return (((c[0]! + 0.5) * M - f.centre[0]) * hx + ((c[2]! + 0.5) * M - f.centre[2]) * hz) / l;
}

describe('see-through cells on the town\'s houses', () => {
  const world = townWorld({ footprint: 512 });
  const w = walkWorld(world, [-3, -1, -3], [2, 1, 2], [8, 0, 8]);
  const view: RegionStreamerView = { grid: WALK_GRID, sections: { edge: 16, shift: 4, mask: 15, cellsPerChunk: 4096, chunkMinXZ: 0, chunkMinY: 0, chunkSpanXZ: 0, chunkSpanY: 0 } as never, derivedOf: (sx, sy, sz) => w.view().derivedOf(sx, sy, sz) };
  const stitch = (order: 'up' | 'down'): OpenRegionStitch => {
    const s = new OpenRegionStitch(view);
    const r = [-3, -2, -1, 0, 1, 2];
    const xs = order === 'up' ? r : [...r].reverse();
    for (const cx of xs) for (const cy of order === 'up' ? [-1, 0, 1] : [1, 0, -1]) for (const cz of xs) s.touch(cx, cy, cz);
    s.update();
    return s;
  };
  const s = stitch('up');
  // A house of two storeys or more (an enclosed region over 6 m tall), its ground floor's middle open cell over a floor.
  const house = [...s.all()].filter((r) => r.enclosed && r.max[1] - r.min[1] + 1 >= 12).sort((a, b) => b.cells - a.cells)[0]!;
  const ground = groundCell(s, house);
  // A level eye 12 m off the subject along the first axis whose line to the body's middle meets a wall (not a window).
  const level = (['-z', '+z', '-x', '+x'] as const).map((a): [number, number, number] => (a === '-z' ? [0, 0, -12] : a === '+z' ? [0, 0, 12] : a === '-x' ? [-12, 0, 0] : [12, 0, 0])).find((e) => firstWall(s, focusAt(...ground, e, 2)) !== null)!;

  it('a steep camera: the cells hiding the subject and the run round them in the circle; nothing behind it, no floor', () => {
    const f = focusAt(...ground, [0, 14 * Math.sin((52 * Math.PI) / 180), -14 * Math.cos((52 * Math.PI) / 180)], 2.6);
    const out = seeThroughCells(f, s);
    const cells = cellsOf(out.origin, out.see);
    console.log(`[see-through cells] house ${house.id} ${JSON.stringify(house.min)}–${JSON.stringify(house.max)}, subject at ${ground}; steep: ${cells.length} cells, ${out.reads} reads`);
    expect(out.truncated).toBe(false);
    expect(cells.length).toBeGreaterThan(20);
    for (const c of cells) {
      expect(s.solidAt(c[0], c[1], c[2])).toBe(true);
      expect((c[1] + 1) * M).toBeGreaterThan(f.feet + HEIGHT / 2);
      // Never a wall behind the subject up to a little over its head (it would stand between the subject and nothing).
      if (c[1] * M < f.feet + HEIGHT + 0.5) expect(behind(f, c)).toBeLessThan(0.5);
    }
    // What is over the subject's head (the slab of the storey above) hides it from this camera: chosen.
    expect(cells.some((c) => c[0] === ground[0] && c[2] === ground[2] && c[1] > ground[1])).toBe(true);
    // The open cells on the chosen cells' faces go with them: each open, each beside a chosen cell.
    const chosen = new Set(cells.map((c) => c.join(',')));
    const faces = cellsOf(out.origin, out.faces);
    expect(faces.length).toBeGreaterThan(0);
    for (const c of faces) {
      expect(s.solidAt(c[0], c[1], c[2])).toBe(false);
      expect([[1, 0, 0], [-1, 0, 0], [0, 1, 0], [0, -1, 0], [0, 0, 1], [0, 0, -1]].some((d) => chosen.has([c[0] + d[0]!, c[1] + d[1]!, c[2] + d[2]!].join(',')))).toBe(true);
    }
  });

  it('a level camera: the wall between the eye and the subject, none behind or under it', () => {
    const f = focusAt(...ground, level, 2.2);
    const out = seeThroughCells(f, s);
    const cells = cellsOf(out.origin, out.see);
    console.log(`[see-through cells] level from ${level}: ${cells.length} cells, ${out.reads} reads`);
    // The first solid cell on the line from the eye to the body's middle: the house's wall.
    const first = firstWall(s, f);
    expect(first).not.toBeNull();
    expect(cells.map((c) => c.join(','))).toContain(first!.join(','));
    for (const c of cells) {
      expect(c[1]).toBeGreaterThanOrEqual(ground[1]);
      expect(behind(f, c)).toBeLessThan(0);
    }
  });

  it('honours the circle: a smaller circle chooses fewer cells, none past its rim', () => {
    const big = seeThroughCells(focusAt(...ground, level, 3), s);
    const small = seeThroughCells(focusAt(...ground, level, 1), s);
    const f = focusAt(...ground, level, 1);
    expect(small.see.length).toBeLessThan(big.see.length);
    expect(small.see.length).toBeGreaterThan(0);
    const d = 12;
    for (const c of cellsOf(small.origin, small.see)) {
      // Across the view at the subject's distance (the camera looks along an axis): within the circle and a cell's half diagonal.
      const p = [(c[0] + 0.5) * M - f.eye[0], (c[1] + 0.5) * M - f.eye[1], (c[2] + 0.5) * M - f.eye[2]];
      const dz = p[0]! * f.forward[0] + p[1]! * f.forward[1] + p[2]! * f.forward[2];
      const across = Math.hypot(p[0]! - f.forward[0] * dz, p[1]! - f.forward[1] * dz, p[2]! - f.forward[2] * dz);
      expect(((across - (Math.sqrt(3) / 2) * M) * d) / dz).toBeLessThanOrEqual(1 + 1e-9);
    }
  });

  it('cut-away: the storey above and the roof over the subject\'s room are cut, whole columns from its head up over the whole room; nothing outdoors', () => {
    const f = focusAt(...ground, [0, 11, -8.6], 2.6, true);
    const out = seeThroughCells(f, s);
    const cut = out.cut!;
    const head = Math.floor((f.feet + HEIGHT) / M);
    console.log(`[see-through cells] cut: ${cut.count} columns from cell ${cut.head}, ${out.cutReads} reads`);
    expect(cut.head).toBe(head);
    expect(cut.count).toBeGreaterThan(50);
    // The subject's column (the slab of the storey above and the roof over it) and every column holding a cell of the
    // room, however far from the subject.
    expect(cutsColumn(cut, ground[0], ground[2])).toBe(true);
    for (let x = house.min[0]; x <= house.max[0]; x++) for (let z = house.min[2]; z <= house.max[2]; z++) {
      let own = false;
      for (let y = house.min[1]; y <= house.max[1] && !own; y++) own = s.regionIdAt(x, y, z) === house.id;
      if (own) expect(cutsColumn(cut, x, z)).toBe(true);
    }
    expect(out.cutReads).toBeLessThanOrEqual(seeThroughCutReads(house.min, house.max, f.padding));
    // Cut-away off: nothing cut. A subject in the street: nothing cut.
    expect(seeThroughCells({ ...f, cut: false }, s).cut).toBeNull();
    const street = seeThroughCells(focusAt(24, 8, 24, [0, 11, -8.6], 2.6, true), s);
    expect(s.regionAt(24, 8, 24)!.enclosed).toBe(false);
    expect(street.cut).toBeNull();
  });

  it('is deterministic: the same cells from regions stitched in another order, and again', () => {
    const f = focusAt(...ground, [0, 11, -8.6], 2.6, true);
    const a = seeThroughCells(f, s);
    const b = seeThroughCells(f, stitch('down'));
    expect([...b.see]).toEqual([...a.see]);
    expect(b.cut).toEqual(a.cut);
    expect([...seeThroughCells(f, s).see]).toEqual([...a.see]);
    expect(a.reads).toBeLessThanOrEqual(SEE_THROUGH_CELL_READS);
  });
});

describe('see-through cells on neutral fixtures', () => {
  // Ground under y 0; a wall across the view 3 m in front of the subject (z −6), one beside it 1.5 m to its side (x 3)
  // joined to it at a corner and running along the view to 2 m behind the subject, and one 1 m behind it (z 2).
  const walls = (x: number, y: number, z: number): boolean => y < 0 || (y <= 8 && ((z === -6 && x >= -12 && x <= 12) || (x === 3 && z >= -6 && z <= 4) || (z === 2 && x >= -12 && x <= 2)));
  const reader: SeeThroughCellReader = { solidAt: walls, regionIdAt: () => 0, region: () => null };
  const f = focusAt(0, 0, 0, [0, 0, -10], 2.5);

  it('never chooses a wall beside the subject (joined to the one in front, in the circle and in front of it) or one behind it', () => {
    const out = seeThroughCells(f, reader);
    const cells = cellsOf(out.origin, out.see);
    expect(cells.filter((c) => c[2] === -6).length).toBeGreaterThan(20);
    expect(cells.filter((c) => c[0] === 3 && c[2] !== -6)).toEqual([]);
    expect(cells.filter((c) => c[2] === 2)).toEqual([]);
  });

  it('a slab over the subject seen from a steep camera: only what lies in front of the body along its own ray (the shader\'s rule)', () => {
    const slab = (x: number, y: number, z: number): boolean => y < 0 || (y === 6 && Math.abs(x) <= 20 && Math.abs(z) <= 20);
    const g = focusAt(0, 0, 0, [0, 14 * Math.sin((52 * Math.PI) / 180), -14 * Math.cos((52 * Math.PI) / 180)], 2.6);
    const out = seeThroughCells(g, { solidAt: slab, regionIdAt: () => 0, region: () => null });
    const cells = cellsOf(out.origin, out.see);
    expect(cells.length).toBeGreaterThan(20);
    for (const c of cells) expect(inFrontByShader(g, c)).toBe(true);
  });

  it('stops at its read bound, the rays nearest the body\'s middle first', () => {
    const full = seeThroughCells(f, reader);
    expect(full.truncated).toBe(false);
    expect(full.reads).toBeLessThanOrEqual(SEE_THROUGH_CELL_READS);
    const cut = seeThroughCells(f, reader, 40);
    expect(cut.truncated).toBe(true);
    expect(cut.reads).toBe(40);
    // The wall cell straight in front of the body's middle (x 0 at z −6) is among the few chosen.
    const cells = cellsOf(cut.origin, cut.see);
    expect(cells.some((c) => c[0] === 0 && c[2] === -6)).toBe(true);
    expect(cells.length).toBeLessThan(full.see.length);
  });

  it('cut-away cuts the room\'s walls and roof from the head up and the roof\'s overhang, never a neighbour\'s room beside it', () => {
    // Room 1: open x 0…9, z 0…9, y 0…5 (walls at x −1 and 10, z −1 and 10, roof slab y 6 overhanging 0.5 m to x −2); room
    // 2 past the shared wall at x 10: open x 11…16, its own roof; the rest outdoors (3).
    const inA = (x: number, y: number, z: number): boolean => x >= 0 && x <= 9 && z >= 0 && z <= 9 && y >= 0 && y <= 5;
    const inB = (x: number, y: number, z: number): boolean => x >= 11 && x <= 16 && z >= 0 && z <= 9 && y >= 0 && y <= 5;
    const solid = (x: number, y: number, z: number): boolean => {
      if (y < 0) return true;
      if (inA(x, y, z) || inB(x, y, z)) return false;
      if (y <= 5) return x >= -1 && x <= 17 && z >= -1 && z <= 10;
      return y === 6 && x >= -2 && x <= 17 && z >= -1 && z <= 10;
    };
    const rooms: SeeThroughCellReader = {
      solidAt: solid,
      regionIdAt: (x, y, z) => (solid(x, y, z) ? 0 : inA(x, y, z) ? 1 : inB(x, y, z) ? 2 : 3),
      region: (id) => (id === 1 ? { enclosed: true, min: [0, 0, 0], max: [9, 5, 9] } : id === 2 ? { enclosed: true, min: [11, 0, 0], max: [16, 5, 9] } : id === 3 ? { enclosed: false, min: [-99, 0, -99], max: [99, 99, 99] } : null),
    };
    const g = { ...focusAt(4, 0, 4, [0, 11, -8.6], 2.6, true), padding: 0 };
    const out = seeThroughCells(g, rooms);
    const head = Math.floor((g.feet + HEIGHT) / M);
    expect(out.cut!.head).toBe(head);
    // The cells cut: each column's from the head up, as far as this fixture is built.
    const cut = new Set<string>();
    for (let x = -30; x <= 30; x++) for (let z = -30; z <= 30; z++) if (cutsColumn(out.cut, x, z)) for (let y = head; y <= 8; y++) cut.add(`${x},${y},${z}`);
    // Its walls from the head up and its roof, the overhang 0.5 m past its wall, the wall shared with the neighbour.
    expect(cut.has(`-1,${head},4`)).toBe(true);
    expect(cut.has('4,6,4')).toBe(true);
    expect(cut.has('-2,6,4')).toBe(true);
    expect(cut.has(`10,${head},4`)).toBe(true);
    expect(cut.has(`-1,${head - 1},4`)).toBe(false);
    // Never over the neighbour's room: its roof over its open columns stays.
    for (const k of cut) {
      const [x, , z] = k.split(',').map(Number);
      expect(x! >= 11 && z! >= 0 && z! <= 9).toBe(false);
    }
  });

  // A hall of 60 × 40 m with six storeys of 5 m (30 m tall: the floors are open slabs' gaps, one region), walls round it.
  const hall = (x: number, y: number, z: number): boolean => x >= 0 && x < 120 && z >= 0 && z < 80 && y >= 0 && y < 60;
  const hallSolid = (x: number, y: number, z: number): boolean => {
    if (y < 0) return true;
    if (hall(x, y, z)) return y % 10 === 9 && !(x < 4 && z < 4);
    return x >= -1 && x <= 120 && z >= -1 && z <= 80 && y <= 60;
  };
  const hallReader: SeeThroughCellReader = {
    solidAt: hallSolid,
    regionIdAt: (x, y, z) => (hallSolid(x, y, z) ? 0 : hall(x, y, z) ? 1 : 2),
    region: (id) => (id === 1 ? { enclosed: true, min: [0, 0, 0], max: [119, 59, 79] } : id === 2 ? { enclosed: false, min: [-999, 0, -999], max: [999, 999, 999] } : null),
  };

  it('cut-away over a hall wider and taller than the cells\' box: every column of it and its walls, from the head to any height', () => {
    const g = focusAt(10, 0, 10, [0, 11, -8.6], 2.6, true);
    const out = seeThroughCells(g, hallReader);
    const cut = out.cut!;
    expect(cut.head).toBe(Math.floor((g.feet + HEIGHT) / M));
    // Its far corner 55 m off and its walls (x −1, x 120) are cut; the cut has no top (a column is cut from the head up).
    for (const [x, z] of [[119, 79], [0, 79], [119, 0], [-1, 40], [120, 40], [60, -1]] as const) expect(cutsColumn(cut, x, z)).toBe(true);
    expect(cut.width * M).toBeGreaterThan(E * M);
    expect(out.cutReads).toBeLessThanOrEqual(seeThroughCutReads([0, 0, 0], [119, 59, 79], g.padding));
  });

  it('at its read bound the cut is chosen whole first and the thinned cells take what is left, the stop said', () => {
    const g = focusAt(10, 0, 10, [0, 11, -8.6], 2.6, true);
    // Unbounded: everything (this hall's cut alone reads past the default bound, so the default stops its thinned cells).
    const full = seeThroughCells(g, hallReader, Number.MAX_SAFE_INTEGER);
    expect(full.truncated).toBe(false);
    expect(full.see.length).toBeGreaterThan(40);
    expect(seeThroughCells(g, hallReader).cut).toEqual(full.cut);
    // A bound just over the cut's own reads: the cut whole, the thinned cells stopped short.
    const bound = full.cutReads + 40;
    const out = seeThroughCells(g, hallReader, bound);
    expect(out.cut).toEqual(full.cut);
    expect(out.truncated).toBe(true);
    expect(out.reads).toBe(bound);
    expect(out.see.length).toBeLessThan(full.see.length);
    // A bound under the cut's reads: the cut still whole, no thinned cells, the stop said.
    const none = seeThroughCells(g, hallReader, 10);
    expect(none.cut).toEqual(full.cut);
    expect(none.truncated).toBe(true);
    expect(none.see.length).toBe(0);
  });
});

/**
 * The shader's in-front rule for a world's cells, written again: some point of the cell nearer the eye along its ray
 * than where that ray passes the body's axis (cells take no depth margin), and some no farther past the subject across
 * the ground than the body's radius.
 */
function inFrontByShader(f: SeeThroughFocus, c: readonly number[]): boolean {
  const lim = HEIGHT / 2 + f.circle;
  let best = -Infinity;
  for (const ox of [0, 1]) for (const oy of [0, 1]) for (const oz of [0, 1]) {
    const p = [(c[0]! + ox) * M, (c[1]! + oy) * M, (c[2]! + oz) * M];
    const v = p.map((x, a) => x - f.eye[a]!);
    const reach = Math.hypot(v[0]!, v[1]!, v[2]!);
    const d = v.map((x) => x / reach);
    const w = f.eye.map((x, a) => x - f.centre[a]!);
    const b = d[1]!;
    const dd = d[0]! * w[0]! + d[1]! * w[1]! + d[2]! * w[2]!;
    const t = Math.min(lim, Math.max(-lim, (w[1]! - b * dd) / (1 - b * b)));
    best = Math.max(best, t * b - dd - reach);
  }
  const a = [f.centre[0] - f.eye[0], f.centre[1] - f.eye[1], f.centre[2] - f.eye[2]];
  let past = Infinity;
  for (const ox of [0, 1]) for (const oz of [0, 1]) past = Math.min(past, seeThroughPastSubject([(c[0]! + ox) * M, 0, (c[2]! + oz) * M], f.centre, a.map((v) => v / Math.hypot(a[0]!, a[1]!, a[2]!)) as [number, number, number]));
  return best >= -1e-9 && past <= f.radius + 1e-9;
}

/** The first solid cell on the line from the eye to the body's middle (null: none, a window or a door on it). */
function firstWall(s: OpenRegionStitch, f: SeeThroughFocus): number[] | null {
  const d = Math.hypot(f.centre[0] - f.eye[0], f.centre[1] - f.eye[1], f.centre[2] - f.eye[2]);
  for (let t = 0; t < d; t += 0.05) {
    const p = [0, 1, 2].map((a) => Math.floor((f.eye[a]! + ((f.centre[a]! - f.eye[a]!) * t) / d) / M));
    if (s.solidAt(p[0]!, p[1]!, p[2]!) === true) return p;
  }
  return null;
}

/** The ground floor's open cell nearest the middle of a house's box, over a solid floor, with room for the body. */
function groundCell(s: OpenRegionStitch, r: OpenRegionInfo): [number, number, number] {
  const mx = (r.min[0] + r.max[0]) / 2;
  const mz = (r.min[2] + r.max[2]) / 2;
  let best: [number, number, number] | null = null;
  let bd = Infinity;
  for (let x = r.min[0]; x <= r.max[0]; x++) for (let z = r.min[2]; z <= r.max[2]; z++) {
    const y = r.min[1];
    let fits = s.solidAt(x, y - 1, z) === true;
    for (let k = 0; k < 4 && fits; k++) fits = s.regionIdAt(x, y + k, z) === r.id;
    const d = (x - mx) ** 2 + (z - mz) ** 2;
    if (fits && d < bd) (bd = d), (best = [x, y, z]);
  }
  return best!;
}
