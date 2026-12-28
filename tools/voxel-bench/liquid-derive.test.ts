/**
 * The liquid part on real worlds against a reference read of the cells: every face it draws and none it does not,
 * each vertex's depth to the bed, distance to the shore and rise to the surface's slope, read again here from the
 * store cell by cell (across chunk borders) by the part's written rules; a bank dug away shows no wall, a fall cut into
 * a slope shows its face, two levels less than a cell apart meet in a ramp;
 * the eye-in-liquid test on real chunks.
 */
import {
  closesMedium,
  cornerFlow,
  fallFlow,
  flowCellsOf,
  composeSeaCells,
  createDenseChunk,
  floodSeaMask,
  markSeaOpen,
  markSeaOpenAir,
  seaColumnOf,
  seaOpenStart,
  seaMaskAt,
  chunkGrid,
  chunkOfKey,
  createWorldStore,
  deriveFromStore,
  emptyWorldRecord,
  isFillRole,
  isLiquidRole,
  LIQUID_DEPTH_CAP,
  LIQUID_FACE,
  LIQUID_REACH_CELLS,
  LIQUID_SHORE_CAP,
  LIQUID_SHORE_STEPS_PER_CELL,
  LIQUID_STEPS_PER_CELL,
  liquidEyeAt,
  liquidQuad,
  rewriteInWorld,
  SPLINE_WRITER,
  valueDensity,
  valueOf,
  VOXEL_ROLE,
  WORLD_RULES,
  type LiquidPart,
  type PaletteStore,
  type SeaMask,
  type SplineVoxelDefinition,
} from '@thirdlight/voxel';
import { describe, expect, it } from 'vitest';
import { putVoxel } from './scenes';
import { townWorld } from './town';
import { loadAreaCached } from './world-cache';
import { MAT } from './world-kit';
import { cavesWorld, hillyWorld } from './worlds';

const grid = chunkGrid(32);
const E = grid.edge;
const S = LIQUID_STEPS_PER_CELL;
const R = LIQUID_REACH_CELLS;
const OPEN = -1;
const CLOSED = -2;
const GROUND = -3;
const C = VOXEL_ROLE;

/** The reference: a world cell as the part's rules see it, read from the store. */
class Cells {
  private readonly rec = { material: 0, role: 0, shape: 0, wetness: 0 };
  constructor(readonly store: PaletteStore) {}

  kind(x: number, y: number, z: number): number {
    const v = valueOf(this.store.voxelAt(x, y, z, this.rec));
    if (this.rec.material === 0) return OPEN;
    if (isLiquidRole(this.rec.role)) return this.rec.shape === 0 ? OPEN : this.rec.shape;
    if (closesMedium(this.rec.role, valueDensity(v))) return CLOSED;
    return isFillRole(this.rec.role) ? GROUND : OPEN;
  }

  material(x: number, y: number, z: number): number {
    return this.store.voxelAt(x, y, z, this.rec).material;
  }

  bedRow(x: number, y: number, z: number): number {
    for (let d = 1; d <= R; d++) if (this.kind(x, y - d, z) === CLOSED) return y - d;
    return y - R - 1;
  }

  groundRow(x: number, y: number, z: number): number {
    for (let d = 1; d <= R; d++) if (this.kind(x, y - d, z) === CLOSED || this.kind(x, y - d, z) === GROUND) return y - d;
    return y - R - 1;
  }

  depth(x: number, y: number, z: number, height: number): number {
    const bed = this.bedRow(x, y, z);
    return bed < y - R ? LIQUID_DEPTH_CAP : Math.min(LIQUID_DEPTH_CAP, height - (bed + 1) * S);
  }

  /** The top's height (world steps), or null: none (heights below the world's floor are negative). */
  top(x: number, y: number, z: number): number | null {
    const h = this.kind(x, y, z);
    if (h <= 0) return null;
    if (h < S) return y * S + h;
    return this.kind(x, y + 1, z) === OPEN || this.kind(x, y + 1, z) === GROUND ? (y + 1) * S : null;
  }

  bottom(x: number, y: number, z: number): number | null {
    return this.kind(x, y, z) > 0 && this.kind(x, y - 1, z) === OPEN ? y * S : null;
  }

  /** Distance from corner (cx, cz) to the nearest cell of row y that is no water (nor open right over some), by brute force over every cell up to the cap. */
  shore(cx: number, y: number, cz: number): number {
    let best = Infinity;
    for (let i = cx - R - 1; i <= cx + R; i++) for (let k = cz - R - 1; k <= cz + R; k++) {
      if (this.kind(i, y, k) > 0 || (this.kind(i, y, k) === OPEN && this.kind(i, y - 1, k) > 0)) continue;
      const px = Math.max(0, i - cx, cx - (i + 1));
      const pz = Math.max(0, k - cz, cz - (k + 1));
      best = Math.min(best, Math.hypot(px, pz));
    }
    return Math.min(LIQUID_SHORE_CAP, Math.round(best * LIQUID_SHORE_STEPS_PER_CELL));
  }

  /** A top's (up) or bottom's corner depth: the rounded mean over the cells of row y meeting there that show that face. */
  cornerDepth(cx: number, y: number, cz: number, up: boolean): number {
    let sum = 0;
    let n = 0;
    for (let i = cx - 1; i <= cx; i++) for (let k = cz - 1; k <= cz; k++) {
      const h = up ? this.top(i, y, k) : this.bottom(i, y, k);
      if (h === null) continue;
      sum += this.depth(i, y, k, h);
      n++;
    }
    return Math.floor((2 * sum + n) / (2 * n));
  }

  /**
   * The top of column (x, z) that is one surface with a top `h` high in column (ox, oz): the nearest to it, at most a
   * cell away (more is a fall), with no closed cell in either column from the one's row to the other's; null: none.
   */
  near(x: number, z: number, h: number, ox: number, oz: number): number | null {
    const row = (t: number): number => Math.ceil(t / S) - 1;
    let best: number | null = null;
    for (let y = row(h) - 2; y <= row(h) + 2; y++) {
      const t = this.top(x, y, z);
      if (t !== null && Math.abs(t - h) <= S && (best === null || Math.abs(t - h) < Math.abs(best - h))) best = t;
    }
    if (best === null || (x === ox && z === oz)) return best;
    for (let y = row(Math.min(best, h)); y <= row(Math.max(best, h)); y++) if (this.kind(x, y, z) === CLOSED || this.kind(ox, y, oz) === CLOSED) return null;
    return best;
  }

  /** The height corner (cx, cz) of a top `h` high in column (ox, oz) is drawn at: the rounded mean of the tops round the corner that are one surface with it. */
  corner(cx: number, cz: number, h: number, ox: number, oz: number): number {
    let sum = 0;
    let n = 0;
    for (let i = cx - 1; i <= cx; i++) for (let k = cz - 1; k <= cz; k++) {
      const t = this.near(i, k, h, ox, oz);
      if (t === null) continue;
      sum += t;
      n++;
    }
    return Math.floor((2 * sum + n) / (2 * n));
  }
}

/** A depth at a vertex drawn `rise` steps off the height it was read at. */
const risen = (depth: number, rise: number): number => Math.max(0, Math.min(LIQUID_DEPTH_CAP, depth + rise));

const SIDES: ReadonlyArray<readonly [number, number, number]> = [
  [LIQUID_FACE.px, 1, 0],
  [LIQUID_FACE.nx, -1, 0],
  [LIQUID_FACE.pz, 0, 1],
  [LIQUID_FACE.nz, 0, -1],
];

/** What the reference expects of one face of one cell: its span (steps, world rows) and its four vertices. */
interface Want {
  material: number;
  lo: number;
  hi: number;
  /** Each vertex's depth, shore, flow (x, y, z) and rise off the face's own height. */
  verts: number[][];
}

/** A corner's flow as the flow function reads the whole store (no guides): what a top's or a bottom's vertex carries. */
function flowAt(cells: Cells, cx: number, y: number, cz: number, height: number, material: number): number[] {
  const o = [0, 0, 0];
  cornerFlow(flowCellsOf((x, yy, z) => valueOf(cells.store.voxelAt(x, yy, z, { material: 0, role: 0, shape: 0, wetness: 0 }))), null, cx, y, cz, height, material, o);
  return o;
}

/** A side's flow: the fall's, `drop` steps under its top. */
function fallAt(dx: number, dz: number, drop: number, material: number): number[] {
  const o = [0, 0, 0];
  fallFlow(null, dx, dz, drop, material, o);
  return o;
}

/**
 * Every face the cells of chunk (cx, cy, cz) show, by `face:x:y:z` (world cells), and the strips closing a seam
 * between two tops of one surface whose corners disagree, by `seam:face:x:z:foot` (the foot in steps).
 */
function reference(cells: Cells, cx: number, cy: number, cz: number): Map<string, Want> {
  const out = new Map<string, Want>();
  const [ox, oy, oz] = [cx * E, cy * E, cz * E];
  for (let x = ox; x < ox + E; x++) for (let z = oz; z < oz + E; z++) for (let y = oy; y < oy + E; y++) {
    const h = cells.kind(x, y, z);
    if (h <= 0) continue;
    const material = cells.material(x, y, z);
    const corners = [[x, z], [x + 1, z], [x + 1, z + 1], [x, z + 1]] as const;
    const t = cells.top(x, y, z);
    if (t !== null) out.set(`${LIQUID_FACE.py}:${x}:${y}:${z}`, { material, lo: t, hi: t, verts: corners.map(([a, b]) => {
      const rise = cells.corner(a, b, t, x, z) - t;
      return [risen(cells.cornerDepth(a, y, b, true), rise), cells.shore(a, y, b), ...flowAt(cells, a, y, b, t, material), rise];
    }) });
    const b = cells.bottom(x, y, z);
    if (b !== null) out.set(`${LIQUID_FACE.ny}:${x}:${y}:${z}`, { material, lo: b, hi: b, verts: corners.map(([a, c]) => [cells.cornerDepth(a, y, c, false), cells.shore(a, y, c), ...flowAt(cells, a, y, c, b, material), 0]) });
    // The column's surface at this cell: its own top, or that of the cell over it.
    const surface = t ?? (cells.kind(x, y + 1, z) > 0 ? cells.top(x, y + 1, z) : null);
    for (const [face, dx, dz] of SIDES) {
      const [nx, nz] = [x + dx, z + dz];
      const px = dx > 0 ? x + 1 : x;
      const pz = dz > 0 ? z + 1 : z;
      const a = dx !== 0 ? [px, z] : [x, pz];
      const c = dx !== 0 ? [px, z + 1] : [x + 1, pz];
      // Read only where a face is drawn: a reach of cells looked at for each, and most sides of deep water show none.
      const shores = (): [number, number] => [cells.shore(a[0]!, y, a[1]!), cells.shore(c[0]!, y, c[1]!)];
      const joined = surface === null ? null : cells.near(nx, nz, surface, x, z);
      if (joined !== null) {
        // One surface with the neighbour's: no step between them, only what this top's corners stand over the neighbour's.
        if (t === null) continue;
        const [oa, oc] = [cells.corner(a[0]!, a[1]!, t, x, z), cells.corner(c[0]!, c[1]!, t, x, z)];
        const [la, lc] = [Math.min(oa, cells.corner(a[0]!, a[1]!, joined, nx, nz)), Math.min(oc, cells.corner(c[0]!, c[1]!, joined, nx, nz))];
        if (la === oa && lc === oc) continue;
        const [sa, sc] = shores();
        const [foot, head] = [Math.min(la, lc), Math.max(oa, oc)];
        const low = fallAt(dx, dz, head - foot, material);
        const high = fallAt(dx, dz, 0, material);
        const at = (height: number): number => cells.depth(x, y, z, height);
        out.set(`seam:${face}:${x}:${z}:${foot}`, { material, lo: foot, hi: head, verts: [[at(la), sa, ...low, la - foot], [at(lc), sc, ...low, lc - foot], [at(oc), sc, ...high, oc - head], [at(oa), sa, ...high, oa - head]] });
        continue;
      }
      const nb = cells.kind(nx, y, nz);
      let lo = -1;
      if (nb > 0 && nb < h) lo = nb;
      else if (nb === OPEN && cells.groundRow(nx, y, nz) < cells.groundRow(x, y, z)) lo = 0;
      if (lo < 0) continue;
      const [sa, sc] = shores();
      const y0 = y * S + lo;
      const y1 = y * S + h;
      // Its edge follows this top's corners, its foot those of the lower top it stands on.
      const [ra, rc] = t === null ? [0, 0] : [cells.corner(a[0]!, a[1]!, t, x, z) - y1, cells.corner(c[0]!, c[1]!, t, x, z) - y1];
      const [fa, fc] = lo === 0 || cells.top(nx, y, nz) !== y0 ? [0, 0] : [cells.corner(a[0]!, a[1]!, y0, nx, nz) - y0, cells.corner(c[0]!, c[1]!, y0, nx, nz) - y0];
      const d0 = cells.depth(x, y, z, y0);
      const d1 = cells.depth(x, y, z, y1);
      const low = fallAt(dx, dz, y1 - y0, material);
      const high = fallAt(dx, dz, 0, material);
      out.set(`${face}:${x}:${y}:${z}`, { material, lo: y0, hi: y1, verts: [[risen(d0, fa), sa, ...low, fa], [risen(d0, fc), sc, ...low, fc], [risen(d1, rc), sc, ...high, rc], [risen(d1, ra), sa, ...high, ra]] });
    }
  }
  return out;
}

/** Faces drawn, by `face:x:y:z`, each cell of a merged quad given the quad's values (its corners all carry one value). */
function drawn(l: LiquidPart | null | undefined, cx: number, cy: number, cz: number): Map<string, Want> {
  const out = new Map<string, Want>();
  const [ox, oy, oz] = [cx * E, cy * E, cz * E];
  for (let k = 0; k < (l?.count ?? 0); k++) {
    const q = liquidQuad(l!, k);
    // A top carried under a bank is the bank's (liquid-bank.test.ts), not a face of the liquid's own cells.
    if (q.bank) continue;
    const verts = q.vertices.map((v) => [v.depth, v.shore, ...v.flow, v.rise]);
    const flat = q.face === LIQUID_FACE.py || q.face === LIQUID_FACE.ny;
    if (flat) {
      const cellsX = (q.max[0] - q.min[0]) / S;
      const cellsZ = (q.max[2] - q.min[2]) / S;
      if (cellsX * cellsZ > 1) for (const v of verts) expect(v, `merged quad ${k} carries one value`).toEqual(verts[0]);
      const y = q.face === LIQUID_FACE.py ? Math.ceil(q.min[1] / S) - 1 : q.min[1] / S;
      for (let i = 0; i < cellsX; i++) for (let j = 0; j < cellsZ; j++) {
        const key = `${q.face}:${ox + q.min[0] / S + i}:${oy + y}:${oz + q.min[2] / S + j}`;
        expect(out.has(key), `face ${key} drawn twice`).toBe(false);
        out.set(key, { material: q.material, lo: oy * S + q.min[1], hi: oy * S + q.max[1], verts: cellsX * cellsZ > 1 ? [verts[0]!, verts[0]!, verts[0]!, verts[0]!] : verts });
      }
    } else if (q.join) {
      // Its edges in the world's steps: a quad's own heights start at its unit's floor, the rest is in its vertices' rise.
      const heights = q.vertices.map((v, i) => oy * S + (i < 2 ? q.min[1] : q.max[1]) + v.rise);
      const foot = Math.min(heights[0]!, heights[1]!);
      const head = Math.max(heights[2]!, heights[3]!);
      const x = q.face === LIQUID_FACE.px ? q.min[0] / S - 1 : q.min[0] / S;
      const z = q.face === LIQUID_FACE.pz ? q.min[2] / S - 1 : q.min[2] / S;
      const key = `seam:${q.face}:${ox + x}:${oz + z}:${foot}`;
      expect(out.has(key), `${key} drawn twice`).toBe(false);
      out.set(key, { material: q.material, lo: foot, hi: head, verts: q.vertices.map((v, i) => [v.depth, v.shore, ...v.flow, heights[i]! - (i < 2 ? foot : head)]) });
    } else {
      const x = q.face === LIQUID_FACE.px ? q.min[0] / S - 1 : q.face === LIQUID_FACE.nx ? q.min[0] / S : q.min[0] / S;
      const z = q.face === LIQUID_FACE.pz ? q.min[2] / S - 1 : q.face === LIQUID_FACE.nz ? q.min[2] / S : q.min[2] / S;
      const y = Math.floor(q.min[1] / S);
      const key = `${q.face}:${ox + x}:${oy + y}:${oz + z}`;
      expect(out.has(key), `face ${key} drawn twice`).toBe(false);
      out.set(key, { material: q.material, lo: oy * S + q.min[1], hi: oy * S + q.max[1], verts });
    }
  }
  return out;
}

/** Compares every chunk of `store` holding liquid with the reference; returns counts by face kind. */
function compareWorld(store: PaletteStore, name: string): { chunks: number; tops: number; bottoms: number; sides: number; seams: number; sideKeys: string[]; depths: Set<number>; shores: Set<number> } {
  const cells = new Cells(store);
  const tally = { chunks: 0, tops: 0, bottoms: 0, sides: 0, seams: 0, sideKeys: [] as string[], depths: new Set<number>(), shores: new Set<number>() };
  for (const key of store.chunkKeys()) {
    const { cx, cy, cz } = chunkOfKey(grid, key);
    const part = deriveFromStore(store, cx, cy, cz, WORLD_RULES).liquid;
    const want = reference(cells, cx, cy, cz);
    if (want.size === 0 && (part == null || part.count === 0)) continue;
    const got = drawn(part, cx, cy, cz);
    const missing = [...want.keys()].filter((k) => !got.has(k));
    const extra = [...got.keys()].filter((k) => !want.has(k));
    expect(missing.slice(0, 5), `${name} ${cx},${cy},${cz}: faces not drawn`).toEqual([]);
    expect(extra.slice(0, 5), `${name} ${cx},${cy},${cz}: faces drawn the cells do not show`).toEqual([]);
    for (const [k, w] of want) {
      const g = got.get(k)!;
      expect({ material: g.material, lo: g.lo, hi: g.hi, verts: g.verts }, `${name} face ${k}`).toEqual(w);
      const [face] = k.split(':');
      if (face === String(LIQUID_FACE.py)) tally.tops++;
      else if (face === String(LIQUID_FACE.ny)) tally.bottoms++;
      else if (face === 'seam') tally.seams++;
      else {
        tally.sides++;
        tally.sideKeys.push(k);
      }
      for (const [d, s] of w.verts) {
        tally.depths.add(d!);
        tally.shores.add(s!);
      }
    }
    tally.chunks++;
  }
  return tally;
}

describe('the liquid part against a reference read of the cells, on real worlds', () => {
  it('the town\'s ponds: every top and its corners\' depths and shores; standing water shows no wall and no bottom', { timeout: 120_000 }, () => {
    const store = createWorldStore(grid);
    loadAreaCached(townWorld({ footprint: 256 }).grids[0]!, store, 0, 0, 256, 256);
    const t = compareWorld(store, 'town');
    console.log(JSON.stringify({ town: { ...t, depths: [...t.depths].sort((a, b) => a - b), shores: [...t.shores].sort((a, b) => a - b) } }));
    expect(t.tops).toBeGreaterThan(100);
    expect(t.sides + t.seams).toBe(0);
    expect(t.bottoms).toBe(0);
    // Waterline corners at 0, the middle of a pond past the cap; every pond is three cells deep on a flat bed, its top
    // cell filled to 12.
    expect(t.shores.has(0) && t.shores.has(LIQUID_SHORE_CAP)).toBe(true);
    expect([...t.depths]).toEqual([2 * S + 12]);
  });

  it('the hilly world\'s lake and the caves world\'s pools: tops, depths and shores as the cells say', { timeout: 300_000 }, () => {
    for (const [name, w, area] of [
      ['hilly small lake', hillyWorld(), [768, 800, 960, 1024]],
      ['caves', cavesWorld({ footprint: 256 }), [0, 0, 256, 256]],
    ] as const) {
      const store = createWorldStore(grid);
      loadAreaCached(w.grids[0]!, store, area[0], area[1], area[2], area[3]);
      const t = compareWorld(store, name);
      console.log(JSON.stringify({ [name]: { ...t, depths: t.depths.size, shores: t.shores.size } }));
      expect(t.tops, name).toBeGreaterThan(100);
      expect(t.depths.has(LIQUID_DEPTH_CAP), `${name}: water deeper than the reach`).toBe(true);
      expect(t.shores.has(0), `${name}: a waterline`).toBe(true);
    }
  });

  it('a fall cut into a slope (a river written down a steep face by the spline writer) shows its faces where it pours', { timeout: 120_000 }, () => {
    const store = createWorldStore(grid);
    // A slope falling 0.8 m a metre along x, flat across z, over rock.
    const height = (x: number): number => Math.round((40 - Math.max(0, Math.min(30, x * 0.5)) * 0.8) / 0.5);
    for (let x = -24; x < 88; x++) for (let z = -16; z < 16; z++) for (let y = 0; y < height(x); y++) putVoxel(store, x, y, z, MAT.rock, C.terrain);
    const samples: number[] = [];
    for (let i = 0; i <= 160; i++) {
      const xm = -6 + i * 0.25;
      samples.push(xm, height(Math.round(xm / 0.5)) * 0.5, 0, 3);
    }
    const def: SplineVoxelDefinition = { generator: 1, kind: 'river', material: MAT.water, bed: { material: MAT.gravel, depth: 0.5 }, depth: 1, shoulder: null, clear: 1, samples, closed: false, bodies: [] };
    rewriteInWorld(SPLINE_WRITER, store, emptyWorldRecord(grid), def);
    const t = compareWorld(store, 'fall');
    console.log(JSON.stringify({ fall: { ...t, depths: t.depths.size, shores: t.shores.size } }));
    expect(t.tops).toBeGreaterThan(20);
    expect(t.sides, 'the fall\'s faces').toBeGreaterThan(5);
  });
});

describe('the side rule on hand-made cases', () => {
  const AIR = { material: 0, role: 0, shape: 0, wetness: 0 };
  /** A pool 6 × 6 cells, 3 deep (rows 1–3) in ground rows 0–3, its +x bank (x 8) dug away down to `floor` (a row; the bed is row 0). */
  function pool(floor: number): PaletteStore {
    const s = createWorldStore(grid);
    for (let x = 0; x <= 12; x++) for (let y = -2; y <= 3; y++) for (let z = 0; z <= 9; z++) putVoxel(s, x, y, z, MAT.rock, C.terrain);
    for (let x = 2; x <= 7; x++) for (let y = 1; y <= 3; y++) for (let z = 2; z <= 7; z++) putVoxel(s, x, y, z, MAT.water, C.liquid);
    for (let x = 8; x <= 11; x++) for (let y = floor; y <= 3; y++) for (let z = 2; z <= 7; z++) s.setVoxel(x, y, z, AIR);
    return s;
  }
  const facesToward = (s: PaletteStore, face: number): number => {
    const l = deriveFromStore(s, 0, 0, 0, WORLD_RULES).liquid;
    let n = 0;
    for (let k = 0; k < (l?.count ?? 0); k++) if (liquidQuad(l!, k).face === face) n++;
    return n;
  };

  it('a bank dug away to the pool\'s bed shows no wall of water; dug a cell past it, the pool\'s edge pours and shows its face', () => {
    const atBed = pool(1);
    expect(facesToward(atBed, LIQUID_FACE.px)).toBe(0);
    expect(compareWorld(atBed, 'dug to the bed').sides).toBe(0);
    const past = pool(0);
    // Its three rows of six cells along z: the face where the water would pour into the deeper pit.
    expect(facesToward(past, LIQUID_FACE.px)).toBe(18);
    expect(compareWorld(past, 'dug past the bed').sides).toBe(18);
  });

  it('shows a bottom only where the cell under the liquid is open; two fills of one row meet in a ramp, with no side between them', () => {
    const s = createWorldStore(grid);
    for (let x = 0; x <= 9; x++) for (let z = 0; z <= 9; z++) putVoxel(s, x, 0, z, MAT.rock, C.terrain);
    // A shelf of rock at row 4 with water on it; the shelf's cells under x 4–5 open: the water over them is seen from below.
    for (let x = 2; x <= 7; x++) for (let z = 2; z <= 7; z++) {
      if (x < 4 || x > 5) putVoxel(s, x, 4, z, MAT.rock, C.terrain);
      putVoxel(s, x, 5, z, MAT.water, C.liquid, x >= 6 ? 7 : 15);
    }
    for (let z = 1; z <= 8; z++) for (const x of [1, 8]) for (let y = 4; y <= 6; y++) putVoxel(s, x, y, z, MAT.rock, C.terrain);
    for (let x = 1; x <= 8; x++) for (const z of [1, 8]) for (let y = 4; y <= 6; y++) putVoxel(s, x, y, z, MAT.rock, C.terrain);
    expect(facesToward(s, LIQUID_FACE.ny)).toBeGreaterThan(0);
    const t = compareWorld(s, 'shelf');
    expect(t.bottoms).toBe(12);
    // The full cells (x 5) and the fill of 7 (x 6) are less than a cell apart.
    expect(t.sides + t.seams).toBe(0);
  });

  it('shows the step between two fills more than a cell apart, from the lower one\'s level up its own row', () => {
    const s = createWorldStore(grid);
    for (let x = 0; x <= 9; x++) for (let y = 0; y <= 4; y++) for (let z = 0; z <= 9; z++) putVoxel(s, x, y, z, MAT.rock, C.terrain);
    // One pool, its bed at row 0: water three cells deep up to x 4, a fill of 7 on the bed past it.
    for (let x = 2; x <= 7; x++) for (let z = 2; z <= 7; z++) for (let y = 1; y <= 4; y++) {
      if (x <= 4 ? y <= 3 : y === 1) putVoxel(s, x, y, z, MAT.water, C.liquid, x <= 4 ? 15 : 7);
      else s.setVoxel(x, y, z, AIR);
    }
    expect(compareWorld(s, 'two depths').sides).toBe(6);
    expect(facesToward(s, LIQUID_FACE.px)).toBe(6);
  });
});

describe('the eye in a liquid, on real chunks', () => {
  it('finds the town pond\'s water under its surface and not over it, in its bank or in the air', () => {
    const store = createWorldStore(grid);
    loadAreaCached(townWorld({ footprint: 256 }).grids[0]!, store, 0, 0, 256, 256);
    const cells = new Cells(store);
    let checked = 0;
    for (const key of store.chunkKeys()) {
      const { cx, cy, cz } = chunkOfKey(grid, key);
      const part = deriveFromStore(store, cx, cy, cz, WORLD_RULES).liquid;
      if (part == null) continue;
      for (let lx = 0; lx < E; lx += 3) for (let lz = 0; lz < E; lz += 3) for (let ly = 0; ly < E; ly++) {
        const [x, y, z] = [cx * E + lx, cy * E + ly, cz * E + lz];
        const h = cells.kind(x, y, z);
        for (const f of [0.1, 0.5, 0.95]) {
          const eye = liquidEyeAt(part, lx + 0.5, ly + f, lz + 0.5);
          // In the water: a liquid cell below its column's surface (the top cell's fill; a full cell under more water).
          let under = false;
          if (h > 0) {
            let top = y;
            while (cells.kind(x, top + 1, z) > 0 && cells.material(x, top + 1, z) === cells.material(x, y, z) && top + 1 < cy * E + E) top++;
            under = ly + f < top - cy * E + cells.kind(x, top, z) / S;
          }
          expect(eye !== null, `eye at ${x},${y + f},${z}`).toBe(under);
          if (under) checked++;
        }
      }
    }
    expect(checked).toBeGreaterThan(200);
  });
});

describe('the sea at a shore: the mask flooded from the world\'s edge, its cells composed, the liquid part over them', () => {
  const LEVEL = 6; // metres: row 12 is the surface row, filled whole
  /**
   * A world 128 cells square (x, z 0 … 127): a beach rising along x from 2 m under the sea at the west edge to 4 m over
   * it at x 96, and behind a ridge (x 100 … 103, 9 m high) a basin whose floor is 3 m: below the sea, closed in.
   * `breach` cuts the ridge down to 1 m over the basin's floor across z 60 … 67; `dike` makes the ridge one cell thick
   * (x 101, inside the 2 m column x 100 … 103), the cells either side of it as low as the basin's floor.
   */
  function shore(breach: boolean, dike = false): PaletteStore {
    const s = createWorldStore(grid);
    for (let x = 0; x < 128; x++) for (let z = 0; z < 128; z++) {
      let h = x < 96 ? 4 + Math.floor((x * 6) / 96) : 10;
      if (x >= 100 && x <= 103) h = breach && z >= 60 && z <= 67 ? 8 : 18;
      if (x > 103 && x < 124 && z > 8 && z < 120) h = 6;
      if (dike && x >= 100 && x <= 103 && z > 8 && z < 120) h = x === 101 ? 18 : 6;
      if (x >= 124 || z <= 8 || z >= 120) h = x >= 100 ? 18 : h;
      for (let y = 0; y < h; y++) putVoxel(s, x, y, z, MAT.rock, C.terrain);
    }
    return s;
  }
  /** The mask of a store over its box, as the backend builds it: the surface row's openness by chunk, then the flood. */
  function maskOf(s: PaletteStore): SeaMask {
    const box = { x0: 0, z0: 0, width: 128 / 4, depth: 128 / 4 };
    const open = new Uint16Array(box.width * box.depth);
    const d = createDenseChunk(grid);
    for (let cx = 0; cx < 4; cx++) for (let cz = 0; cz < 4; cz++) for (let cy = 0; cy < 2; cy++) {
      if (s.exportChunk(cx, cy, cz, d)) markSeaOpen(open, box, grid, cx, cy, cz, d, LEVEL);
      else if (cy === 0) markSeaOpenAir(open, box, grid, cx, cz);
    }
    return floodSeaMask(box, open, 7);
  }
  function compose(s: PaletteStore, mask: SeaMask): number {
    const d = createDenseChunk(grid);
    let n = 0;
    // Each column from the top down: a cell is sea only where its cell column is open up to the level.
    for (let cx = 0; cx < 4; cx++) for (let cz = 0; cz < 4; cz++) {
      const open = seaOpenStart(grid);
      for (let cy = 1; cy >= 0; cy--) {
        if (!s.exportChunk(cx, cy, cz, d)) d.material.fill(0), d.role.fill(0), d.shape.fill(0), d.wetness.fill(0);
        const k = composeSeaCells(d, grid, cx, cy, cz, { level: LEVEL, material: MAT.water }, mask, open);
        if (k > 0) s.importChunk(cx, cy, cz, d);
        n += k;
      }
    }
    return n;
  }

  it('floods the beach from the edge, leaves the basin behind the ridge dry, draws the sea\'s top with its shore and no wall', () => {
    const s = shore(false);
    const mask = maskOf(s);
    expect(seaMaskAt(mask, seaColumnOf(8), seaColumnOf(64))).toBe(true);
    expect(seaMaskAt(mask, seaColumnOf(110), seaColumnOf(64)), 'the basin below the level behind the ridge').toBe(false);
    expect(compose(s, mask)).toBeGreaterThan(1000);
    const r = { material: 0, role: 0, shape: 0, wetness: 0 };
    expect(s.voxelAt(10, 11, 64, r).role).toBe(C.liquid);
    expect(s.voxelAt(10, 12, 64, r).material, 'nothing over the level').toBe(0);
    expect(s.voxelAt(110, 11, 64, r).material).toBe(0);
    const t = compareWorld(s, 'sea');
    expect(t.tops).toBeGreaterThan(1000);
    // The only faces against air are at the world's edge, where nothing is held past it (the sea pours off the box).
    const atEdge = (k: string): boolean => {
      const [face, x, , z] = k.split(':').map(Number);
      return (face === LIQUID_FACE.nx && x === 0) || (face === LIQUID_FACE.nz && z === 0) || (face === LIQUID_FACE.pz && z === 127);
    };
    expect(t.sideKeys.filter((k) => !atEdge(k))).toEqual([]);
    expect(t.shores.has(0)).toBe(true);
  });

  it('a breach in the ridge joins the basin to the sea', () => {
    const s = shore(true);
    const mask = maskOf(s);
    expect(seaMaskAt(mask, seaColumnOf(110), seaColumnOf(64))).toBe(true);
    compose(s, mask);
    const r = { material: 0, role: 0, shape: 0, wetness: 0 };
    expect(s.voxelAt(110, 11, 64, r).role).toBe(C.liquid);
  });

  it('keeps a polder dry behind a dike one cell thick: the flood is exact at 0.5 m, the dike\'s column composed on its sea side only', () => {
    const s = shore(false, true);
    const mask = maskOf(s);
    expect(seaMaskAt(mask, seaColumnOf(100), seaColumnOf(64)), 'the dike\'s column: sea on its sea side').toBe(true);
    expect(seaMaskAt(mask, seaColumnOf(104), seaColumnOf(64)), 'the polder behind the dike').toBe(false);
    expect(seaMaskAt(mask, seaColumnOf(110), seaColumnOf(64))).toBe(false);
    compose(s, mask);
    const r = { material: 0, role: 0, shape: 0, wetness: 0 };
    for (let z = 9; z < 120; z++) {
      expect(s.voxelAt(100, 11, z, r).role, `sea side of the dike, z ${z}`).toBe(C.liquid);
      for (const x of [102, 103, 104, 110]) expect(s.voxelAt(x, 11, z, r).material, `polder ${x},${z}`).toBe(0);
    }
  });

  it('takes fog lying on the bay as open space: the sea under and in it, the fog over the level kept', () => {
    // A fog blanket (a gas, as a fog body writes) over the whole sea, rows 11 … 13, and over the ridge's foot.
    const s = shore(false);
    const FOG = 60;
    for (let x = 0; x < 100; x++) for (let z = 0; z < 128; z++) for (let y = 11; y <= 13; y++) {
      if (s.voxelAt(x, y, z, { material: 0, role: 0, shape: 0, wetness: 0 }).material === 0) putVoxel(s, x, y, z, FOG, C.gas, 8);
    }
    const mask = maskOf(s);
    expect(seaMaskAt(mask, seaColumnOf(8), seaColumnOf(64)), 'the bay under the fog').toBe(true);
    expect(seaMaskAt(mask, seaColumnOf(110), seaColumnOf(64)), 'the basin behind the ridge').toBe(false);
    compose(s, mask);
    const r = { material: 0, role: 0, shape: 0, wetness: 0 };
    for (const x of [0, 10, 50, 98]) {
      expect(s.voxelAt(x, 11, 64, r).role, `sea in the fog's row at x ${x}`).toBe(C.liquid);
      expect(s.voxelAt(x, 10, 64, r).role, `sea under the fog at x ${x}`).toBe(C.liquid);
      expect(s.voxelAt(x, 12, 64, r).role, `fog over the level at x ${x}`).toBe(C.gas);
    }
  });
});
