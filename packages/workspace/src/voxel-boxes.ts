/**
 * Finished blocks written over a world from one file (`importVoxels`): the
 * way in for a level made elsewhere, whose cells are known before the engine
 * sees them. The file is a list of boxes of one voxel each, later ones over
 * earlier ones; a single cell is a box of one.
 *
 * **The file.** Rows of ten little-endian 16-bit integers (20 bytes). The
 * first row is the header: the twelve ASCII letters `TLVOXELBOXES`, the
 * version (u32, 1) and the number of boxes (u32). Every row after it is a
 * box: its lowest cell x, y, z and its highest x, y, z (both inclusive, in
 * cells of 0.5 m), then material, role, shape and wetness. Material 0 with
 * the other three 0 is air.
 *
 * **The write** goes a region tile column at a time, so what is held is the
 * file and one region file. A chunk's boxes are put over what it held, in
 * the file's order; a chunk no box meets is carried over as its stored
 * bytes. A sculpt layer takes the same boxes as its two stores: a cell in
 * its cells store, air in its dug store, each cleared from the other.
 */
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { resolvedVoxelParts, type MaterialDef } from '@thirdlight/project-model';
import { cellInWorld, checkRecordValue, chunksPerRegionSide, LAYER_DUG_VALUE, MATERIAL_ID_MAX, packRegionChunk, recordValue, regionFileName, RegionIndex, SHAPE_FULL, valueMaterial, VOXEL_ROLE_COUNT, WETNESS_MAX, WORLD_GRID_ID, writeRegion, type CellBox, type RegionEntry, type RegionFilePrefix } from '@thirdlight/voxel';
import { readGameFile } from './game-file';
import type { HeightmapGrid } from './heightmap-write';
import { ChunkCodec } from './voxel-layer-column';
import { refuse, type VoxelWorldError } from './voxel-world-answers';
import { zstdCompress } from './voxel-world-files';

/** The letters a file of boxes begins with. */
export const VOXEL_BOXES_MAGIC = 'TLVOXELBOXES';
export const VOXEL_BOXES_VERSION = 1;
/** 16-bit integers a row. */
const ROW = 10;
const ROW_BYTES = ROW * 2;
/** Material ids a refusal names. */
const NAMED_IDS = 8;

type Refused = { readonly ok: false; readonly error: VoxelWorldError };

/** A file's boxes as read: six corner numbers a box, its record value, and the box round all of them. */
export interface VoxelBoxes {
  readonly count: number;
  readonly corners: Int16Array;
  readonly values: Uint32Array;
  readonly box: CellBox;
}

/** The boxes as a file's bytes (`values`: material, role, shape, wetness a box). */
export function encodeVoxelBoxes(boxes: ReadonlyArray<{ readonly min: readonly [number, number, number]; readonly max: readonly [number, number, number]; readonly material: number; readonly role?: number; readonly shape?: number; readonly wetness?: number }>): Uint8Array {
  const out = new Uint8Array((boxes.length + 1) * ROW_BYTES);
  const view = new DataView(out.buffer);
  out.set(new TextEncoder().encode(VOXEL_BOXES_MAGIC));
  view.setUint32(12, VOXEL_BOXES_VERSION, true);
  view.setUint32(16, boxes.length, true);
  boxes.forEach((b, i) => {
    const air = b.material === 0;
    [...b.min, ...b.max, b.material, b.role ?? 0, b.shape ?? (air ? 0 : SHAPE_FULL), b.wetness ?? 0].forEach((v, k) => view.setInt16((i + 1) * ROW_BYTES + k * 2, v, true));
  });
  return out;
}

/** A file's bytes read and every box checked, or why not (`file` and `at` name it in a refusal). */
export function decodeVoxelBoxes(bytes: Uint8Array, file: string, at: string): { readonly ok: true; readonly boxes: VoxelBoxes } | Refused {
  const no = (why: string): Refused => refuse('boxes_unreadable', 'validation', `${file}: ${why}`, at);
  if (bytes.length < ROW_BYTES || new TextDecoder('latin1').decode(bytes.subarray(0, 12)) !== VOXEL_BOXES_MAGIC) return no(`not a file of voxel boxes (it begins with ${VOXEL_BOXES_MAGIC})`);
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const version = view.getUint32(12, true);
  if (version !== VOXEL_BOXES_VERSION) return no(`version ${version}, this engine reads ${VOXEL_BOXES_VERSION}`);
  const count = view.getUint32(16, true);
  if (bytes.length !== (count + 1) * ROW_BYTES) return no(`its header counts ${count} boxes (${(count + 1) * ROW_BYTES} bytes), the file has ${bytes.length} bytes`);
  if (count === 0) return refuse('no_change', 'validation', `${file} holds no box: nothing to write`, at);
  const corners = new Int16Array(count * 6);
  const values = new Uint32Array(count);
  const box = { minX: Infinity, minY: Infinity, minZ: Infinity, maxX: -Infinity, maxY: -Infinity, maxZ: -Infinity };
  for (let i = 0; i < count; i++) {
    const o = (i + 1) * ROW_BYTES;
    const c = corners.subarray(i * 6, i * 6 + 6);
    for (let k = 0; k < 6; k++) c[k] = view.getInt16(o + k * 2, true);
    if (c[0]! > c[3]! || c[1]! > c[4]! || c[2]! > c[5]!) return no(`box ${i} has a highest cell under its lowest`);
    if (!cellInWorld(c[0]!, c[1]!, c[2]!) || !cellInWorld(c[3]!, c[4]!, c[5]!)) return no(`box ${i} (${c.join(', ')}) leaves the world's cells`);
    const [material, role, shape, wetness] = [12, 14, 16, 18].map((k) => view.getUint16(o + k, true)) as [number, number, number, number];
    if (material > MATERIAL_ID_MAX || role >= VOXEL_ROLE_COUNT || shape > SHAPE_FULL || wetness > WETNESS_MAX) return no(`box ${i} has material ${material}, role ${role}, shape ${shape}, wetness ${wetness}: out of range`);
    if (material !== 0 && shape === 0) return no(`box ${i} has shape 0 (1 … ${SHAPE_FULL}; air is material 0)`);
    const value = recordValue(material, role, shape, wetness);
    try {
      checkRecordValue(value, `box ${i}`);
    } catch (e) {
      return no((e as Error).message);
    }
    values[i] = value;
    box.minX = Math.min(box.minX, c[0]!);
    box.minY = Math.min(box.minY, c[1]!);
    box.minZ = Math.min(box.minZ, c[2]!);
    box.maxX = Math.max(box.maxX, c[3]!);
    box.maxY = Math.max(box.maxY, c[4]!);
    box.maxZ = Math.max(box.maxZ, c[5]!);
  }
  return { ok: true, boxes: { count, corners, values, box } };
}

/** The boxes of a file of the game folder, their materials checked against the project's. */
export function readVoxelBoxes(gameDir: string, file: unknown, materials: readonly MaterialDef[], at: string): { readonly ok: true; readonly boxes: VoxelBoxes } | Refused {
  const held = readGameFile(gameDir, file, 'a file of voxel boxes', 'boxes_unreadable', at);
  if (!held.ok) return held;
  const read = decodeVoxelBoxes(held.bytes, held.file, at);
  if (!read.ok) return read;
  const known = new Set([...resolvedVoxelParts(materials).values()].map((v) => v.id));
  const missing = new Set<number>();
  for (const v of read.boxes.values) if (v !== 0 && !known.has(valueMaterial(v))) missing.add(valueMaterial(v));
  if (missing.size > 0) {
    const ids = [...missing].sort((a, b) => a - b);
    return refuse('material_not_found', 'validation', `${held.file} names voxel ${ids.length === 1 ? 'id' : 'ids'} ${ids.slice(0, NAMED_IDS).join(', ')}${ids.length > NAMED_IDS ? ` and ${ids.length - NAMED_IDS} more` : ''}, which no material of the project has`, at);
  }
  return read;
}

/** Where the boxes go: a world grid's region files, or a sculpt layer's two stores. */
export interface VoxelBoxesTarget {
  readonly grid: HeightmapGrid;
  /** The folder of the region files and those it lists now. */
  readonly dir: string;
  readonly listed: readonly string[];
  /** A sculpt layer's stores: air is written as dug. */
  readonly sculpt: boolean;
}

/** What was written: the target's files after it, and the cells that changed. */
export interface VoxelBoxesWritten {
  readonly names: readonly string[];
  readonly cells: number;
}

/** Puts the boxes over the target's region files, each changed one handed to `put` with its bytes before and after. */
export function writeVoxelBoxes(boxes: VoxelBoxes, t: VoxelBoxesTarget, put: (name: string, before: Uint8Array | null, after: Uint8Array | null) => void): VoxelBoxesWritten {
  const { grid, layout, footprint, worldId } = t.grid;
  const side = chunksPerRegionSide(grid, footprint);
  const s = grid.shift;
  const E = grid.edge;
  const names = new Set(t.listed);
  const codec = new ChunkCodec(grid);
  const cells = new Uint32Array(grid.cellsPerChunk);
  let changed = 0;

  // Each region file's boxes, in the file's order.
  const regions = new Map<string, { rx: number; ry: number; rz: number; own: number[] }>();
  const region = (v: number): number => Math.floor((v >> s) / side);
  for (let i = 0; i < boxes.count; i++) {
    const [x0, y0, z0, x1, y1, z1] = boxes.corners.subarray(i * 6, i * 6 + 6) as unknown as [number, number, number, number, number, number];
    const [ry0, ry1] = layout === 'stacked' ? [region(y0), region(y1)] : [0, 0];
    for (let rx = region(x0); rx <= region(x1); rx++)
      for (let rz = region(z0); rz <= region(z1); rz++)
        for (let ry = ry0; ry <= ry1; ry++) {
          const k = regionFileName(layout, rx, ry, rz);
          let r = regions.get(k);
          if (r === undefined) regions.set(k, (r = { rx, ry, rz, own: [] }));
          r.own.push(i);
        }
  }

  /** One store's file: the values a box leaves there from `valueOf`. Answers the cells it changed. */
  const store = (r: { rx: number; ry: number; rz: number; own: readonly number[] }, prefix: RegionFilePrefix, valueOf: (v: number) => number): number => {
    const name = regionFileName(layout, r.rx, r.ry, r.rz, prefix);
    const path = join(t.dir, name);
    const before = names.has(name) && existsSync(path) ? new Uint8Array(readFileSync(path)) : null;
    const place = { worldId, gridId: WORLD_GRID_ID, layout, grid, footprint, rx: r.rx, ry: r.ry, rz: r.rz };
    const index = before === null ? null : RegionIndex.parse(before, { expect: place });
    const stackY = layout === 'stacked' ? [r.ry * side, r.ry * side + side - 1] : [-Infinity, Infinity];
    // Each chunk's boxes, in the file's order.
    const chunks = new Map<string, { cx: number; cy: number; cz: number; own: number[] }>();
    for (const i of r.own) {
      const o = i * 6;
      const c = boxes.corners;
      for (let cx = Math.max(c[o]! >> s, r.rx * side); cx <= Math.min(c[o + 3]! >> s, r.rx * side + side - 1); cx++)
        for (let cz = Math.max(c[o + 2]! >> s, r.rz * side); cz <= Math.min(c[o + 5]! >> s, r.rz * side + side - 1); cz++)
          for (let cy = Math.max(c[o + 1]! >> s, stackY[0]!); cy <= Math.min(c[o + 4]! >> s, stackY[1]!); cy++) {
            const k = `${cx},${cy},${cz}`;
            let ch = chunks.get(k);
            if (ch === undefined) chunks.set(k, (ch = { cx, cy, cz, own: [] }));
            ch.own.push(i);
          }
    }
    const out: RegionEntry[] = [];
    let count = 0;
    if (index !== null) for (let i = 0; i < index.size; i++) {
      const { cx, cy, cz } = index.coordOf(i);
      if (!chunks.has(`${cx},${cy},${cz}`)) out.push(index.entry(i, before!)!);
    }
    for (const { cx, cy, cz, own } of chunks.values()) {
      const had = index === null ? -1 : index.find(cx, cy, cz);
      if (had < 0 || !codec.values(index!.read(had, before!), cells)) cells.fill(0);
      const was = cells.slice();
      for (const i of own) {
        const o = i * 6;
        const c = boxes.corners;
        const value = valueOf(boxes.values[i]!);
        const [x0, y0, z0] = [Math.max(c[o]! - cx * E, 0), Math.max(c[o + 1]! - cy * E, 0), Math.max(c[o + 2]! - cz * E, 0)];
        const [x1, y1, z1] = [Math.min(c[o + 3]! - cx * E, E - 1), Math.min(c[o + 4]! - cy * E, E - 1), Math.min(c[o + 5]! - cz * E, E - 1)];
        for (let x = x0; x <= x1; x++) for (let z = z0; z <= z1; z++) {
          const at = ((x << s) | z) << s;
          cells.fill(value, at + y0, at + y1 + 1);
        }
      }
      let differ = 0;
      let uniform = true;
      for (let i = 0; i < cells.length; i++) {
        if (cells[i] !== was[i]) differ++;
        if (cells[i] !== cells[0]) uniform = false;
      }
      count += differ;
      if (differ === 0) {
        if (had >= 0) out.push(index!.entry(had, before!)!);
      } else if (!uniform) out.push(packRegionChunk(grid, cx, cy, cz, codec.bytes(cx, cy, cz, cells)!, 'zstd', zstdCompress));
      else if (cells[0] !== 0) out.push({ cx, cy, cz, uniform: cells[0]! });
    }
    if (count === 0) return 0;
    if (out.length === 0) {
      names.delete(name);
      put(name, before, null);
    } else {
      names.add(name);
      put(name, before, writeRegion({ ...place, compressor: 'zstd' }, out));
    }
    return count;
  };

  for (const r of regions.values()) {
    if (!t.sculpt) changed += store(r, 'r', (v) => v);
    // A cell goes from one store as it comes into the other: the larger count is no less than the cells that changed there.
    else changed += Math.max(store(r, 'r', (v) => v), store(r, 'd', (v) => (v === 0 ? LAYER_DUG_VALUE : 0)));
  }
  return { names: [...names].sort(), cells: changed };
}
