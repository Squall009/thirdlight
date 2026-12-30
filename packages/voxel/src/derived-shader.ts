/**
 * Shader data: the per-chunk grid the surface shader blends materials and
 * wetness from. Material and wetness feed only this output (record.ts,
 * FIELD_FEEDS), so a change of only those fields re-derives this and
 * leaves the mesh, collision, navigation and light as they are; meshes
 * carry no material at all (derived-mesh.ts). The role feeds it too (one
 * bit: construction or not, how the shader projects the texture), on top
 * of the geometry it already rebuilds.
 *
 * The grid covers the chunk and a border of {@link SHADER_BORDER_CELLS}
 * around it (side = edge + 2 · border, 34 at 32³), so a pixel near a chunk
 * face blends with the neighbour's cells from its own chunk's grid and no
 * seam shows where two chunks meet. The border makes a chunk's shader data
 * depend on its neighbours' cells within that distance: a material or
 * wetness change re-derives the shader data of every chunk within the
 * border of the changed cells, and nothing else.
 *
 * A damaged cell of a material that names what it is drawn in as it breaks
 * (piece-table.ts `damageLookOf`) holds that material's id, at level 0 (a
 * coarser level's construction is intact): the voxel keeps its own.
 *
 * Cells are in the grid's local order (x · side + z) · side + y, y fastest,
 * grid cell g at chunk cell g − border. Each holds an id into a small
 * palette of (material, wetness, construction) entries, packed at the palette's width
 * (0, 1, 2, 4, 8 or 16 bits, 32 / width ids a word, cell i at word
 * i / (32 / width), least significant first). Air is entry value 0. A grid
 * of one entry stores no ids. The packed form is what the derived result
 * keeps; a renderer expands it to one u16 entry a cell
 * ({@link shaderGridEntries}) when it uploads the grid.
 */
import { crc32, crc32Update } from '@thirdlight/shared';
import type { Neighbourhood } from './assembly';
import { packedWidth } from './packed-width';
import { damageLookOf, type PieceTable } from './piece-table';
import { isConstructionRole, MATERIAL_BITS, valueMaterial, valueRole, valueWetness, WETNESS_BITS, WETNESS_MAX } from './record';
import { isCoverRole, isFarBodyRole, isMediumRole, propCellsOpenAt } from './role-traits';

/** Cells of neighbouring chunks the shader data holds around its chunk, on every side. */
export const SHADER_BORDER_CELLS = 1;

/**
 * How far into a surface (level-0 cells, along its normal) the surface
 * shader reads the grid, so a face between a solid and an air cell reads
 * the solid one. A length in metres, the same at every level of the chunk
 * tree: read a fraction of a coarse cell deep instead, a coarse level would
 * show what lies under a surface layer thinner than its cells.
 */
export const SHADER_READ_DEPTH_CELLS = 0.25;

/**
 * The entry bit set for a cell of a construction role: the surface shader
 * maps construction from the build grid in metres (a band of a texture at
 * the same height on every wall and floor) and terrain from three axes, so
 * a material used both as ground and as a wall takes each where it is.
 * Above the wetness: the u16 entry's last bit.
 */
export const SHADER_CONSTRUCTION_BIT = 1 << (MATERIAL_BITS + WETNESS_BITS);

/**
 * Metres one repeat of a construction tiling texture covers, both ways:
 * one full-size wall (owner), anchored to the build grid's origin.
 */
export const CONSTRUCTION_TILE_METRES = 4;

/** Metres one repeat of a terrain texture covers (projected from three axes). */
export const TERRAIN_TILE_METRES = 2;

/** Cells along a side of a chunk's shader grid. */
export function shaderGridSide(edge: number): number {
  return edge + 2 * SHADER_BORDER_CELLS;
}

/** Words {@link openRows} gives a row. */
export const OPEN_ROW_WORDS = 2;
let rowsOpen = new Uint32Array(0);

/**
 * Which cells of a chunk's shader grid are open (they have no entry), its border's with them: a bit a cell along y from
 * the grid's first, {@link OPEN_ROW_WORDS} words a row, the rows in grid order. The next call writes over it.
 */
export function openRows(cells: Uint16Array, edge: number): Uint32Array {
  const side = shaderGridSide(edge);
  const words = side * side * OPEN_ROW_WORDS;
  if (rowsOpen.length < words) rowsOpen = new Uint32Array(words);
  const first = Math.min(side, 32);
  for (let w = 0, i = 0; w < words; w += OPEN_ROW_WORDS, i += side) {
    let low = 0;
    let high = 0;
    for (let y = 0; y < first; y++) if (cells[i + y] === 0) low |= 1 << y;
    for (let y = first; y < side; y++) if (cells[i + y] === 0) high |= 1 << (y - first);
    rowsOpen[w] = low;
    rowsOpen[w + 1] = high;
  }
  return rowsOpen;
}

/**
 * A shader palette entry: material in the low bits, wetness above it, then the construction bit of the cell's role.
 * A liquid cell is air here: the surfaces it stands on blend from the ground and walls round it, never toward the
 * liquid (the liquid part, derived-liquid.ts, draws it in its own material), so an air ↔ liquid change leaves the
 * shader data as it is. A prop cell (shape `cover`) is air here where no surface draws it (at level 0 and every level
 * below `propCellsLevel`, where its model draws, and for a row not drawn far): the ground round a stamped object never
 * blends toward its material.
 */
export function shaderEntry(material: number, wetness: number, role: number, level = 0, propCellsLevel = 1): number {
  return material === 0 || isMediumRole(role) || (isCoverRole(role) && (propCellsOpenAt(level, propCellsLevel) || !isFarBodyRole(role))) ? 0 : material | (wetness << MATERIAL_BITS) | (isConstructionRole(role) ? SHADER_CONSTRUCTION_BIT : 0);
}

/** The wetness level (0 … `WETNESS_MAX`) of a shader palette entry ({@link shaderEntry}). */
export function shaderEntryWetness(entry: number): number {
  return (entry >> MATERIAL_BITS) & WETNESS_MAX;
}

/**
 * The material ids (ascending, air left out) of shader grids' palettes: the materials a chunk or node draws, what the
 * page's material pool asks textures for. Read from the palettes alone, never the cells.
 */
export function shaderMaterials(palettes: Iterable<ArrayLike<number> | null>): Uint16Array {
  const found = new Set<number>();
  const mask = (1 << MATERIAL_BITS) - 1;
  for (const p of palettes) {
    if (p === null) continue;
    for (let i = 0; i < p.length; i++) {
      const m = p[i]! & mask;
      if (m !== 0) found.add(m);
    }
  }
  return Uint16Array.from([...found].sort((a, b) => a - b));
}

export interface ShaderOut {
  /** Cells along the grid's side (the chunk edge plus the border on both sides). */
  readonly side: number;
  /** Entries: material | wetness << 12 | construction << 15 ({@link shaderEntry}); air is 0. */
  readonly palette: Uint16Array;
  /** Bits per cell id (0 when the palette has one entry). */
  readonly width: number;
  /** Cell ids, packed (grid order); empty when width is 0. */
  readonly ids: Uint32Array;
}

const entryLut = new Int32Array(1 << (MATERIAL_BITS + WETNESS_BITS + 1)).fill(-1);
let cellScratch = new Uint16Array(0);
const headerScratch = new Uint8Array(6);
const headerView = new DataView(headerScratch.buffer);
const IS_LITTLE_ENDIAN = new Uint8Array(new Uint32Array([1]).buffer)[0] === 1;

/**
 * The shader data of a neighbourhood's chunk and its border (the
 * neighbourhood's pad must reach the border). `table`: the piece table
 * whose materials' damaged looks its cells wear (null: none).
 */
export function shaderOfNeighbourhood(n: Neighbourhood, table: PieceTable | null = null): ShaderOut {
  const b = SHADER_BORDER_CELLS;
  if (n.pad < b) throw new RangeError(`shader data: a pad of ${n.pad} does not reach the ${b}-cell border`);
  const side = shaderGridSide(n.edge);
  const o = n.pad - b;
  const s = n.side;
  const cells = side * side * side;
  if (cellScratch.length < cells) cellScratch = new Uint16Array(cells);
  const cellIds = cellScratch;
  const vals = n.values;
  const lvl = n.level;
  const pcl = n.propCellsLevel;
  const looks = lvl === 0 && table !== null && table.damaged.size > 0 ? table : null;
  const entries: number[] = [];
  let prev = -1;
  let prevId = 0;
  let i = 0;
  try {
    for (let x = 0; x < side; x++) for (let z = 0; z < side; z++) {
      const row = ((x + o) * s + (z + o)) * s + o;
      for (let y = 0; y < side; y++, i++) {
        const v = vals[row + y]!;
        // Runs of one value along y are common (ground, air): the palette lookup is skipped for them.
        if (v !== prev) {
          const e = v === 0 ? 0 : shaderEntry((looks === null ? 0 : damageLookOf(looks, v)) || valueMaterial(v), valueWetness(v), valueRole(v), lvl, pcl);
          let id = entryLut[e]!;
          if (id < 0) {
            id = entries.length;
            entries.push(e);
            entryLut[e] = id;
          }
          prev = v;
          prevId = id;
        }
        cellIds[i] = prevId;
      }
    }
  } finally {
    for (let k = 0; k < entries.length; k++) entryLut[entries[k]!] = -1;
  }
  const width = packedWidth(entries.length);
  const ids = new Uint32Array(width === 0 ? 0 : Math.ceil((cells * width) / 32));
  if (width > 0) {
    const per = 32 / width;
    const words = ids.length;
    let k = 0;
    for (let w = 0; w < words; w++) {
      let word = 0;
      const limit = k + per <= cells ? per : cells - k;
      for (let j = 0; j < limit; j++) word |= cellIds[k + j]! << (j * width);
      ids[w] = word >>> 0;
      k += per;
    }
  }
  return { side, palette: Uint16Array.from(entries), width, ids };
}

/** The entry of grid cell `i` (grid order). */
export function shaderEntryAt(s: ShaderOut, i: number): number {
  if (s.width === 0) return s.palette[0]!;
  const bit = i * s.width;
  return s.palette[(s.ids[bit >>> 5]! >>> (bit & 31)) & ((1 << s.width) - 1)]!;
}

/**
 * Every grid cell's entry, in grid order, into `out` (side³ long): the form
 * a renderer uploads (a u16 a cell; little-endian bytes are material low
 * byte, then material high bits | wetness << 4 | construction << 7).
 */
export function shaderGridEntries(s: ShaderOut, out: Uint16Array): Uint16Array {
  const cells = s.side * s.side * s.side;
  if (out.length < cells) throw new RangeError(`shader grid: ${out.length} cells for a side of ${s.side}`);
  if (s.width === 0) return out.fill(s.palette[0]!, 0, cells);
  const w = s.width;
  const mask = (1 << w) - 1;
  const per = 32 / w;
  const pal = s.palette;
  let i = 0;
  for (let k = 0; k < s.ids.length && i < cells; k++) {
    let word = s.ids[k]!;
    for (let j = 0; j < per && i < cells; j++, i++, word >>>= w) out[i] = pal[word & mask]!;
  }
  return out;
}

/**
 * The one solid entry every non-air cell of the grid holds, or −1 when it
 * holds two or more (0 when all air). A grid of one solid entry blends to
 * that entry wherever a surface is, so a renderer needs no grid for it.
 */
export function shaderSolidEntry(s: ShaderOut): number {
  let one = 0;
  for (const e of s.palette) {
    if (e === 0 || e === one) continue;
    if (one !== 0) return -1;
    one = e;
  }
  return one;
}

/** Bytes the shader data holds. */
export function shaderBytes(s: ShaderOut): number {
  return s.palette.byteLength + s.ids.byteLength;
}

/** Canonical bytes of shader data (side, width, entry count, palette, ids; little-endian), to compare and hash results; never stored. */
export function encodeShader(s: ShaderOut): Uint8Array {
  const out = new Uint8Array(6 + s.palette.byteLength + s.ids.byteLength);
  const view = new DataView(out.buffer);
  view.setUint16(0, s.side, true);
  view.setUint16(2, s.width, true);
  view.setUint16(4, s.palette.length - 1, true);
  s.palette.forEach((e, k) => view.setUint16(6 + k * 2, e, true));
  s.ids.forEach((w, k) => view.setUint32(6 + s.palette.byteLength + k * 4, w, true));
  return out;
}

/** CRC-32 of {@link encodeShader} without allocating the concatenated byte buffer. */
export function hashShader(s: ShaderOut): number {
  if (!IS_LITTLE_ENDIAN) return crc32(encodeShader(s));
  headerView.setUint16(0, s.side, true);
  headerView.setUint16(2, s.width, true);
  headerView.setUint16(4, s.palette.length - 1, true);
  let c = 0xffffffff;
  c = crc32Update(c, headerScratch);
  c = crc32Update(c, new Uint8Array(s.palette.buffer, s.palette.byteOffset, s.palette.byteLength));
  c = crc32Update(c, new Uint8Array(s.ids.buffer, s.ids.byteOffset, s.ids.byteLength));
  return (c ^ 0xffffffff) >>> 0;
}
