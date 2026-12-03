/**
 * Material seams on flat walls through the real derive with the world's
 * rule set: a wainscot wall (one material under another, both walls) gets
 * horizontal seam pieces along its boundary from the kit of the material
 * whose kit fills the slot, a wall of two materials side by side vertical
 * ones; one material running on, or two roles meeting, gets none; where both
 * materials' kits fill the slot both draw (no winner); a kit without the
 * seam slots derives the same bytes as a table without the seam rows (the
 * plain look); a seam across a chunk's edge is placed once, whichever chunk
 * is derived first.
 */
import { buildPieceTable, chunkGrid, createWorldStore, deriveFromStore, EDGE_CASE_CATALOGUE, forEachSeam, INSTANCE_BYTES, INSTANCE_DRESSING_OFFSET, instanceDressingCell, kitPieceList, SEAM_CASE_IDS, TERRAIN_RULES, valueOf, VOXEL_ROLE, withEdges, WORLD_RULES, type PaletteStore, type PieceKitSource, type SeamPlace } from '@thirdlight/voxel';
import { describe, expect, it } from 'vitest';
import { putVoxel } from './scenes';
import { MAT } from './world-kit';

const grid = chunkGrid(32);
const RULES = WORLD_RULES;
const CAT = RULES.catalogue!;
const C = VOXEL_ROLE;
const [H, V] = SEAM_CASE_IDS;
/** A record the reads fill. */
const rec = { material: 0, role: 0, shape: 0, wetness: 0 };

/** A kit bound to `materials` filling the given slots, one mesh each. */
function kit(id: string, materials: readonly number[], slots: readonly string[]): PieceKitSource {
  return { voxelKitId: id, materials: [...materials], slots: Object.fromEntries(slots.map((s) => [s, { meshes: [{ weight: 1 }] }])) };
}

/** One placed instance, read back: its world cell, case, yaw and the world cell whose material dresses it. */
interface Placed {
  cell: [number, number, number];
  caseId: string;
  yaw: number;
  dressedBy: [number, number, number];
}

/** Every instance the kits place over the chunks (in the order given), decoded. */
function placed(store: PaletteStore, kits: readonly PieceKitSource[], chunks: readonly (readonly [number, number, number])[]): { list: Placed[]; bytes: Uint8Array[] } {
  const { table } = buildPieceTable(kits, RULES, 5);
  const pieces = kits.map((k) => kitPieceList(k, CAT).pieces);
  const kitOf = (m: number): number => kits.findIndex((k) => k.materials?.includes(m) === true);
  const list: Placed[] = [];
  const bytes: Uint8Array[] = [];
  const E = grid.edge;
  for (const [cx, cy, cz] of chunks) {
    const d = deriveFromStore(store, cx, cy, cz, RULES, undefined, table);
    bytes.push(d.instances.data.slice());
    const b = d.instances.data;
    const view = new DataView(b.buffer, b.byteOffset, b.byteLength);
    for (let k = 0; k < d.instances.count; k++) {
      const o = k * INSTANCE_BYTES;
      const cell: [number, number, number] = [cx * E + b[o]!, cy * E + b[o + 1]!, cz * E + b[o + 2]!];
      const off = instanceDressingCell(view.getUint32(o + INSTANCE_DRESSING_OFFSET, true));
      const dressedBy: [number, number, number] = [cell[0] + off[0], cell[1] + off[1], cell[2] + off[2]];
      const material = store.voxelAt(...dressedBy, rec).material;
      list.push({ cell, caseId: pieces[kitOf(material)]![b[o + 4]! | (b[o + 5]! << 8)]!.caseId, yaw: b[o + 3]! & 3, dressedBy });
    }
  }
  return { list, bytes };
}

const seams = (l: readonly Placed[]): Placed[] => l.filter((p) => (SEAM_CASE_IDS as readonly string[]).includes(p.caseId));
const key = (p: Placed): string => `${p.caseId} ${p.cell.join(',')} y${p.yaw} by ${p.dressedBy.join(',')}`;

/** A one-cell-thick wall along x from x0 to x1 − 1 at z, rows y0 … y1 − 1, each cell's material and role from `at`. */
function wall(store: PaletteStore, x0: number, x1: number, y0: number, y1: number, z: number, at: (x: number, y: number) => [number, number]): void {
  for (let x = x0; x < x1; x++) for (let y = y0; y < y1; y++) {
    const [m, r] = at(x, y);
    putVoxel(store, x, y, z, m, r);
  }
}

/** The wainscot: a wall x 4 … 11, y 4 … 11 at z 8, stone (A) up to y 7, plaster (B) above. */
function wainscot(upper: number = MAT.plaster, upperRole: number = C.wall): PaletteStore {
  const store = createWorldStore(grid);
  wall(store, 4, 12, 4, 12, 8, (_x, y) => (y < 8 ? [MAT.stone, C.wall] : [upper, upperRole]));
  return store;
}

const ONE: readonly (readonly [number, number, number])[] = [[0, 0, 0]];
const BOTH = [H, V];

describe('material seams on flat walls', () => {
  it('a wainscot wall gets horizontal seam pieces along its boundary from the lower material\'s kit: both faces and both ends, anchored on the lower cell', () => {
    const { list } = placed(wainscot(), [kit('a', [MAT.stone], BOTH)], ONE);
    const got = seams(list);
    // 8 cells along each long face (+z yaw 0, −z yaw 2) and one on each end (−x yaw 1, +x yaw 3).
    expect(got).toHaveLength(18);
    expect(got.every((p) => p.caseId === H && p.cell[1] === 7 && p.dressedBy.join() === p.cell.join())).toBe(true);
    expect(got.filter((p) => p.yaw === 0).map((p) => p.cell[0])).toEqual([4, 5, 6, 7, 8, 9, 10, 11]);
    expect(got.filter((p) => p.yaw === 2)).toHaveLength(8);
    expect(got.filter((p) => p.yaw === 1).map((p) => p.cell[0])).toEqual([4]);
    expect(got.filter((p) => p.yaw === 3).map((p) => p.cell[0])).toEqual([11]);
    // The upper material's kit dresses the same line from above, anchored on the same lower cells.
    const upper = seams(placed(wainscot(), [kit('b', [MAT.plaster], BOTH)], ONE).list);
    expect(upper.map((p) => `${p.cell.join(',')} y${p.yaw}`)).toEqual(got.map((p) => `${p.cell.join(',')} y${p.yaw}`));
    expect(upper.every((p) => p.dressedBy[1] === 8 && p.dressedBy[0] === p.cell[0])).toBe(true);
    // forEachSeam (the backend's scan) names the same seams.
    const store = wainscot();
    const scan: SeamPlace[] = [];
    forEachSeam((x, y, z) => valueOf(store.voxelAt(x, y, z, rec)), [0, 0, 0], [32, 32, 32], (p) => (scan.push(p), false));
    expect(scan.map((p) => `${p.kind} ${p.cell.join(',')} y${p.yaw}`).sort()).toEqual(got.map((p) => `${p.caseId} ${p.cell.join(',')} y${p.yaw}`).sort());
    expect(scan.every((p) => p.materials[0] === MAT.stone && p.materials[1] === MAT.plaster)).toBe(true);
  });

  it('none where one material runs on, where two roles meet, or where the face before it is not open', () => {
    const k = [kit('a', [MAT.stone, MAT.plaster], BOTH)];
    expect(seams(placed(wainscot(MAT.stone), k, ONE).list)).toEqual([]);
    // A wall standing on a foundation of another material: two roles, no seam.
    expect(seams(placed(wainscot(MAT.plaster, C.foundation), k, ONE).list)).toEqual([]);
    // Ground against both faces of the lower rows' front, and an opening before the upper row's: those faces carry none.
    const store = wainscot();
    for (let x = 4; x < 12; x++) for (let y = 4; y < 8; y++) putVoxel(store, x, y, 9, MAT.soil, C.terrain);
    for (let x = 4; x < 12; x++) putVoxel(store, x, 8, 7, MAT.stone, C.opening);
    expect(seams(placed(store, k, ONE).list).map((p) => p.yaw)).toEqual([1, 3]);
  });

  it('two materials side by side get the vertical seam slot, anchored on the cell whose case +x the other lies on', () => {
    const store = createWorldStore(grid);
    wall(store, 4, 12, 4, 8, 8, (x) => [x < 8 ? MAT.stone : MAT.brick, C.wall]);
    const got = seams(placed(store, [kit('a', [MAT.stone], BOTH), kit('b', [MAT.brick], BOTH)], ONE).list);
    // Four rows, two faces, two kits: on +z (yaw 0, +x along it) the stone cell x 7 anchors, on −z (yaw 2) the brick cell x 8.
    expect(got.every((p) => p.caseId === V)).toBe(true);
    expect(got.filter((p) => p.yaw === 0).map(key)).toEqual([4, 4, 5, 5, 6, 6, 7, 7].map((y, k) => `${V} 7,${y},8 y0 by ${k % 2 === 0 ? 7 : 8},${y},8`));
    expect(got.filter((p) => p.yaw === 2).map((p) => p.cell[0])).toEqual([8, 8, 8, 8, 8, 8, 8, 8]);
    expect(got).toHaveLength(16);
  });

  it('where both materials\' kits fill the slot both draw (no winner); two materials of one kit draw it once', () => {
    const one = seams(placed(wainscot(), [kit('a', [MAT.stone], BOTH)], ONE).list);
    const two = seams(placed(wainscot(), [kit('a', [MAT.stone], BOTH), kit('b', [MAT.plaster], BOTH)], ONE).list);
    expect(two).toHaveLength(2 * one.length);
    expect(new Set(two.map((p) => p.dressedBy[1]))).toEqual(new Set([7, 8]));
    const shared = seams(placed(wainscot(), [kit('a', [MAT.stone, MAT.plaster], BOTH)], ONE).list);
    expect(shared.map(key)).toEqual(one.map(key));
  });

  it('a kit without the seam slots draws plain: the same bytes as a table without the seam rows', () => {
    const edgesOnly = EDGE_CASE_CATALOGUE.cases.filter((c) => !(SEAM_CASE_IDS as readonly string[]).includes(c.id)).map((c) => c.id);
    const k = [kit('a', [MAT.stone], edgesOnly), kit('b', [MAT.plaster], edgesOnly)];
    const store = wainscot();
    const withSeams = placed(store, k, ONE);
    expect(seams(withSeams.list)).toEqual([]);
    const old = withEdges(TERRAIN_RULES, { ...EDGE_CASE_CATALOGUE, cases: EDGE_CASE_CATALOGUE.cases.filter((c) => edgesOnly.includes(c.id)) }, 'edges-without-seams', 1);
    const d = deriveFromStore(store, 0, 0, 0, old, undefined, buildPieceTable(k, old, 5).table);
    expect(d.instances.count).toBeGreaterThan(0);
    expect(Buffer.from(d.instances.data).equals(Buffer.from(withSeams.bytes[0]!))).toBe(true);
  });

  it('a seam across a chunk\'s edge is placed once, from the chunk of its anchor, in any chunk order', () => {
    const store = createWorldStore(grid);
    // Stone up to y 31, plaster from y 32 (the chunk row above), the wall across x 28 … 35 (two chunk columns).
    wall(store, 28, 36, 28, 36, 8, (_x, y) => [y < 32 ? MAT.stone : MAT.plaster, C.wall]);
    const chunks = [[0, 0, 0], [1, 0, 0], [0, 1, 0], [1, 1, 0]] as const;
    const kits = [kit('a', [MAT.stone], BOTH), kit('b', [MAT.plaster], BOTH)];
    const forward = placed(store, kits, chunks);
    const backward = placed(store, kits, [...chunks].reverse());
    const got = seams(forward.list);
    expect(got).toHaveLength(2 * (8 + 8 + 2));
    expect(got.every((p) => p.cell[1] === 31)).toBe(true);
    expect(seams(backward.list).map(key).sort()).toEqual(got.map(key).sort());
    expect(forward.bytes.map((b) => Buffer.from(b).toString('hex'))).toEqual([...backward.bytes].reverse().map((b) => Buffer.from(b).toString('hex')));
    // The store's cells round the anchors are what the scan reads too, chunk edges included.
    const scan: SeamPlace[] = [];
    forEachSeam((x, y, z) => valueOf(store.voxelAt(x, y, z, rec)), [0, 0, 0], [64, 64, 32], (p) => (scan.push(p), false));
    expect(scan).toHaveLength(got.length / 2);
  });

  it('every seam row is the table\'s, appended after the slots kits already number (no piece number moves)', () => {
    expect(CAT.cases.slice(-2).map((c) => [c.id, c.finder])).toEqual([[H, 'seams'], [V, 'seams']]);
    expect(CAT.version).toBe(4);
  });
});
