/**
 * The palette chunk store: every chunk in one compact form, with the
 * savings in the encoding rather than in a second format.
 *
 * - A chunk that is one voxel everywhere (deep ground, a filled room)
 *   collapses to a single number in the chunk index; an all-air chunk is
 *   not stored at all. Edits collapse and expand chunks as they go.
 * - Any other chunk is a palette (one record palette of whole voxel
 *   values, or one palette per field) with its cells in bricks, bit-packed
 *   or as vertical runs.
 * - At rest a chunk is the palette codec's canonical bytes
 *   (palette-codec.ts), bit-packed or as runs whatever the memory layout.
 *
 * A store may keep fewer planes than the record has (to measure what a
 * field costs in memory); it then reads the others as 0.
 */
import type { LayoutKind } from './cell-layout';
import { ChunkIndex } from './chunk-index';
import { checkPayloadEdge, type ChunkPayload } from './chunk-wire';
import { cellInWorld, localIndex, type ChunkGrid } from './coords';
import { createDenseChunk, type DenseChunk } from './dense-chunk';
import { checkChunk } from './dense-store';
import { PlanesChunk, RecordChunk, scratchImage, uniformImage, type PaletteChunk } from './palette-chunk';
import { decodePaletteImage, encodePaletteImage } from './palette-codec';
import { decodeMeasuredImage, encodeMeasuredImage } from './palette-codec-measure';
import { imageIsUniform, imageToCells, planesImageFromCells, recordImageFromCells, uniformImageValue, type ChunkImage, type PaletteKind } from './palette-image';
import { ALL_PLANES, AIR, checkRecordValue, PLANE_BIT, planeMask, readValue, recordValue, valueMaterial, valueRole, valueShape, valueWetness, VOXEL_PLANES, type VoxelPlane, type VoxelRecord } from './record';
import type { VoxelStoreCandidate } from './store';
import { applyStrokeCells, type VoxelStroke } from './stroke';

export interface PaletteStoreOptions {
  /** Report name. */
  name: string;
  /** One record palette per chunk, or one palette per plane. */
  palette: PaletteKind;
  /** How cells point at their entries in memory. */
  layout: LayoutKind;
  /** How the bytes at rest hold the entry ids. */
  atRest: LayoutKind;
  /** Planes kept (default all). */
  planes?: readonly VoxelPlane[];
}

/**
 * The store the world streams into (the measured pick, DRAFT until the
 * format is approved): one record palette per chunk, sparse 4³ bricks in
 * memory, the bit-packed body at rest.
 */
export const WORLD_STORE_OPTIONS: Readonly<PaletteStoreOptions> = Object.freeze({ name: 'world', palette: 'record', layout: 'bricks', atRest: 'packed' });

/** An empty world store ({@link WORLD_STORE_OPTIONS}) for a chunk layout. */
export function createWorldStore(grid: ChunkGrid, name = WORLD_STORE_OPTIONS.name): PaletteStore {
  return new PaletteStore(grid, { ...WORLD_STORE_OPTIONS, name });
}

/** Bytes a collapsed chunk costs: one number in the index. */
const UNIFORM_BYTES = 8;

/** A chunk in the index: a voxel value (one voxel everywhere) or a palette chunk. */
type Slot = number | PaletteChunk;

export class PaletteStore implements VoxelStoreCandidate {
  readonly name: string;
  readonly grid: ChunkGrid;
  readonly planes: readonly VoxelPlane[];
  private readonly opts: PaletteStoreOptions;
  private readonly mask: number;
  private readonly chunks: ChunkIndex<Slot>;
  private readonly cells: DenseChunk;
  private lastCol = -2;
  private lastY = -2;
  private lastSlot: Slot | undefined;

  constructor(grid: ChunkGrid, opts: PaletteStoreOptions) {
    this.grid = grid;
    this.opts = opts;
    this.name = opts.name;
    this.planes = opts.planes ?? VOXEL_PLANES;
    this.mask = planeMask(this.planes) | PLANE_BIT.material;
    this.chunks = new ChunkIndex<Slot>(grid);
    this.cells = createDenseChunk(grid);
  }

  private slotAt(x: number, y: number, z: number): Slot | undefined {
    const s = this.grid.shift;
    const col = this.chunks.colKey(x >> s, z >> s);
    const cy = this.chunks.yKey(y >> s);
    if (col === this.lastCol && cy === this.lastY) return this.lastSlot;
    const slot = this.chunks.getKey(col, cy);
    this.lastCol = col;
    this.lastY = cy;
    this.lastSlot = slot;
    return slot;
  }

  private forget(): void {
    this.lastCol = -2;
    this.lastY = -2;
    this.lastSlot = undefined;
  }

  voxelAt(x: number, y: number, z: number, out: VoxelRecord): VoxelRecord {
    const slot = this.slotAt(x, y, z);
    if (slot === undefined) return readValue(0, out);
    if (typeof slot === 'number') return readValue(slot, out);
    const g = this.grid;
    return slot.read(localIndex(g, x & g.mask, y & g.mask, z & g.mask), out);
  }

  /** A palette chunk holding `value` everywhere. */
  private expand(value: number): PaletteChunk {
    return this.opts.palette === 'record' ? RecordChunk.filled(this.grid, this.opts.layout, value) : PlanesChunk.filled(this.grid, this.opts.layout, value);
  }

  setVoxel(x: number, y: number, z: number, v: Readonly<VoxelRecord>): void {
    if (!cellInWorld(x, y, z)) throw new RangeError(`cell (${x}, ${y}, ${z}) is outside the world`);
    const k = this.mask;
    const value = v.material === AIR.material ? 0 : recordValue(v.material, k & PLANE_BIT.role ? v.role : 0, k & PLANE_BIT.shape ? v.shape : 0, k & PLANE_BIT.wetness ? v.wetness : 0);
    const air = value === 0;
    let slot = this.slotAt(x, y, z);
    const sh = this.grid.shift;
    if (slot === undefined) {
      if (air) return;
      slot = 0;
    }
    let chunk: PaletteChunk;
    const cx = x >> sh;
    const cy = y >> sh;
    const cz = z >> sh;
    if (typeof slot === 'number') {
      if (slot === value) return;
      chunk = this.expand(slot);
      this.chunks.set(cx, cy, cz, chunk);
      this.lastSlot = chunk;
    } else {
      chunk = slot;
    }
    const g = this.grid;
    chunk.write(localIndex(g, x & g.mask, y & g.mask, z & g.mask), value);
    const u = chunk.uniformValue();
    if (u < 0) return;
    if (u === 0) this.chunks.delete(cx, cy, cz);
    else this.chunks.set(cx, cy, cz, u);
    this.forget();
  }

  applyStroke(stroke: VoxelStroke): number {
    return applyStrokeCells(this, stroke);
  }

  /** Stores the chunk an image describes (absent when all air, a number when one voxel). */
  private storeImage(cx: number, cy: number, cz: number, img: ChunkImage): void {
    this.forget();
    if (imageIsUniform(img)) {
      const value = uniformImageValue(img);
      if (value === 0) this.chunks.delete(cx, cy, cz);
      else this.chunks.set(cx, cy, cz, value);
      return;
    }
    this.chunks.set(cx, cy, cz, img.kind === 'record' ? RecordChunk.fromImage(img, this.opts.layout) : PlanesChunk.fromImage(img, this.opts.layout));
  }

  /** The image of a chunk's cells in this store's palette kind, keeping `mask`'s planes. */
  private imageOf(cells: DenseChunk, mask: number): ChunkImage {
    const img = scratchImage(this.grid);
    if (this.opts.palette === 'record') recordImageFromCells(cells, mask, img);
    else planesImageFromCells(cells, mask, img);
    return img;
  }

  importChunk(cx: number, cy: number, cz: number, cells: DenseChunk): void {
    checkChunk(this.grid, cx, cy, cz);
    this.storeImage(cx, cy, cz, this.imageOf(cells, this.mask));
  }

  exportChunk(cx: number, cy: number, cz: number, out: DenseChunk): boolean {
    checkChunk(this.grid, cx, cy, cz);
    const slot = this.chunks.get(cx, cy, cz);
    if (slot === undefined) return false;
    if (typeof slot === 'number') {
      out.material.fill(valueMaterial(slot));
      out.role.fill(valueRole(slot));
      out.shape.fill(valueShape(slot));
      out.wetness.fill(valueWetness(slot));
      return true;
    }
    slot.toCells(out);
    return true;
  }

  chunkForm(cx: number, cy: number, cz: number): 'absent' | 'uniform' | 'stored' {
    const slot = this.chunks.get(cx, cy, cz);
    return slot === undefined ? 'absent' : typeof slot === 'number' ? 'uniform' : 'stored';
  }

  chunkReader(cx: number, cy: number, cz: number, of: (value: number) => number): (i: number) => number {
    const slot = this.chunks.get(cx, cy, cz) ?? 0;
    if (typeof slot !== 'number') return slot.reader(of);
    const said = of(slot);
    return () => said;
  }

  chunkMayHold(cx: number, cy: number, cz: number, test: (value: number) => boolean): boolean {
    const slot = this.chunks.get(cx, cy, cz);
    return slot !== undefined && (typeof slot === 'number' ? test(slot) : slot.mayHold(test));
  }

  chunkBricks(cx: number, cy: number, cz: number): number | ((brick: number) => number) {
    const slot = this.chunks.get(cx, cy, cz) ?? 0;
    return typeof slot === 'number' ? slot : slot.bricks();
  }

  /**
   * A chunk's record values into `out` (local index order: y fastest, then z, then x), decoded once: what a reader of a
   * whole chunk takes instead of a cell at a time. False (nothing written) when the chunk is absent.
   */
  chunkValues(cx: number, cy: number, cz: number, out: Uint32Array): boolean {
    const slot = this.chunks.get(cx, cy, cz);
    if (slot === undefined) return false;
    if (typeof slot === 'number') out.fill(slot, 0, this.grid.cellsPerChunk);
    else if (slot instanceof RecordChunk) slot.toValues(out);
    else {
      const c = this.cells;
      slot.toCells(c);
      for (let i = 0; i < this.grid.cellsPerChunk; i++) out[i] = c.material[i] === 0 ? 0 : recordValue(c.material[i]!, c.role[i]!, c.shape[i]!, c.wetness[i]!);
    }
    return true;
  }

  dropChunk(cx: number, cy: number, cz: number): void {
    checkChunk(this.grid, cx, cy, cz);
    this.chunks.delete(cx, cy, cz);
    this.forget();
  }

  chunkKeys(): Iterable<number> {
    return this.chunks.keys();
  }

  encodeChunk(cx: number, cy: number, cz: number, planes: readonly VoxelPlane[] = VOXEL_PLANES): Uint8Array | null {
    checkChunk(this.grid, cx, cy, cz);
    const slot = this.chunks.get(cx, cy, cz);
    if (slot === undefined) return null;
    const mask = planeMask(planes) & this.mask;
    const img = scratchImage(this.grid);
    if (typeof slot === 'number') uniformImage(img, slot);
    else if (mask === this.mask) slot.toImage(img);
    else {
      // Dropping a plane can merge palette entries: rebuild the image from the cells.
      slot.toCells(this.cells);
      this.imageOf(this.cells, mask);
    }
    // World data has one encoding; anything else is a measurement encoding the world readers refuse.
    return img.kind === 'record' && mask === ALL_PLANES && this.opts.atRest === 'packed' ? encodePaletteImage(img) : encodeMeasuredImage(img, mask, this.opts.atRest);
  }

  decodeChunk(cx: number, cy: number, cz: number, bytes: Uint8Array): void {
    checkChunk(this.grid, cx, cy, cz);
    const img = scratchImage(this.grid);
    const h = this.isWorldForm() ? decodePaletteImage(bytes, img) : decodeMeasuredImage(bytes, img);
    // Bytes of the other palette kind, or holding planes this store drops, go through cells.
    if ((img.kind !== this.opts.palette && h.body !== 'uniform') || (h.planes & ~this.mask) !== 0) {
      imageToCells(img, this.cells);
      this.importChunk(cx, cy, cz, this.cells);
      return;
    }
    this.storeImage(cx, cy, cz, img);
  }

  /** Whether this store holds world data's form (every plane, record palette, packed at rest): it then reads world bytes only. */
  private isWorldForm(): boolean {
    return this.opts.palette === 'record' && this.mask === ALL_PLANES && this.opts.atRest === 'packed';
  }

  /** Bytes one chunk costs in memory (0 when absent; {@link memoryBytes} is the sum over chunks). */
  chunkBytes(cx: number, cy: number, cz: number): number {
    const slot = this.chunks.get(cx, cy, cz);
    return slot === undefined ? 0 : typeof slot === 'number' ? UNIFORM_BYTES : slot.bytes();
  }

  /**
   * A chunk's content as a payload for another thread. `copy` keeps the
   * chunk here (its arrays are copied); otherwise the arrays are handed
   * over and the chunk is dropped from this store. Record palettes only.
   */
  chunkPayload(cx: number, cy: number, cz: number, copy = true): ChunkPayload {
    checkChunk(this.grid, cx, cy, cz);
    const slot = this.chunks.get(cx, cy, cz);
    if (slot === undefined) return { form: 'air' };
    if (typeof slot === 'number') {
      if (!copy) this.dropChunk(cx, cy, cz);
      return { form: 'uniform', value: slot };
    }
    if (!(slot instanceof RecordChunk)) throw new RangeError('only record palette chunks have a payload form');
    const wire = slot.toWire(copy);
    if (!copy) this.dropChunk(cx, cy, cz);
    return { form: 'stored', edge: this.grid.edge, wire };
  }

  /**
   * Replaces a chunk with a payload's content, adopting its arrays (no
   * per-cell work). Throws (and leaves the chunk as it was) when the
   * payload is inconsistent or this store does not hold record palettes in
   * the payload's layout.
   */
  adoptPayload(cx: number, cy: number, cz: number, p: ChunkPayload): void {
    checkChunk(this.grid, cx, cy, cz);
    checkPayloadEdge(this.grid, p);
    if (p.form === 'stored') {
      if (this.opts.palette !== 'record' || p.wire.plane.layout.kind !== this.opts.layout) throw new RangeError(`a ${p.wire.plane.layout.kind} record payload does not fit store ${this.name}`);
      const chunk = RecordChunk.fromWire(this.grid, p.wire);
      // Keep the store's invariant: a chunk of one voxel is a number, an all-air one absent.
      const u = chunk.uniformValue();
      if (u === 0) this.chunks.delete(cx, cy, cz);
      else this.chunks.set(cx, cy, cz, u > 0 ? u : chunk);
    } else if (p.form === 'uniform' && p.value !== 0) {
      checkRecordValue(p.value, 'uniform payload');
      this.chunks.set(cx, cy, cz, p.value);
    } else this.chunks.delete(cx, cy, cz);
    this.forget();
  }

  memoryBytes(): number {
    let bytes = 0;
    for (const slot of this.chunks.valuesIter()) bytes += typeof slot === 'number' ? UNIFORM_BYTES : slot.bytes();
    return bytes;
  }
}
