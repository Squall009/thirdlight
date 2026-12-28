/**
 * The chunk store contract every storage candidate implements.
 *
 * The benchmark harness and the correctness tests drive candidates only
 * through this interface, so candidates are compared on equal terms and any
 * of them can be checked cell by cell against the dense reference store.
 * Every reader goes through `voxelAt`; a cheaper special form behind it must
 * not change what it answers.
 */
import type { ChunkGrid } from './coords';
import type { DenseChunk } from './dense-chunk';
import { valueOf, type VoxelPlane, type VoxelRecord } from './record';
import type { VoxelStroke } from './stroke';

export interface VoxelStoreCandidate {
  /** A short name for reports. */
  readonly name: string;
  /** The chunk layout this store uses. */
  readonly grid: ChunkGrid;
  /**
   * The planes the store keeps (every plane when absent). A store that keeps
   * fewer exists to measure what a plane costs; it reads the others as 0,
   * and a dropped shape plane as the shape the material implies.
   */
  readonly planes?: readonly VoxelPlane[];

  /** The voxel at a cell, written into `out` (air where no chunk is stored). */
  voxelAt(x: number, y: number, z: number, out: VoxelRecord): VoxelRecord;
  /** Writes one cell. */
  setVoxel(x: number, y: number, z: number, v: Readonly<VoxelRecord>): void;
  /** Writes every cell a stroke covers; returns how many cells it wrote. */
  applyStroke(stroke: VoxelStroke): number;

  /** Replaces a chunk with the given cells (an all-air chunk is stored as absent). */
  importChunk(cx: number, cy: number, cz: number, cells: DenseChunk): void;
  /** Writes a chunk's cells into `out`; false (and `out` untouched) when the chunk is absent. */
  exportChunk(cx: number, cy: number, cz: number, out: DenseChunk): boolean;
  /**
   * What a chunk is held as, when the store can tell cheaply: absent (air),
   * one voxel everywhere, or stored cells. Optional: callers that use it to
   * skip work (an undo record's before-image) fall back without it.
   */
  chunkForm?(cx: number, cy: number, cz: number): 'absent' | 'uniform' | 'stored';
  /**
   * What `of` (a whole number) says of the value of each of a chunk's cells, by local cell index ({@link localIndex}):
   * for a reader of many cells, one lookup of the chunk for all of them and one question a kind of voxel. Good until
   * the next write. Optional, as {@link chunkForm} is.
   */
  chunkReader?(cx: number, cy: number, cz: number, of: (value: number) => number): (i: number) => number;
  /**
   * Whether a chunk may hold a voxel value `test` accepts, told from its palette (false: no cell of it does). Optional:
   * a search through many cells passes over the chunks that have nothing it looks for.
   */
  chunkMayHold?(cx: number, cy: number, cz: number, test: (value: number) => boolean): boolean;
  /**
   * The one value a chunk holds everywhere (0: air), or, for one of stored cells, the one value of each of its bricks
   * (brick-layout.ts; -1: its cells differ, or the store cannot tell), without reading a cell. Good until the next
   * write. Optional, as {@link chunkForm} is.
   */
  chunkBricks?(cx: number, cy: number, cz: number): number | ((brick: number) => number);
  /** Forgets a chunk (it reads as air afterwards). */
  dropChunk(cx: number, cy: number, cz: number): void;
  /** Keys ({@link chunkKey}) of the chunks the store holds. */
  chunkKeys(): Iterable<number>;

  /**
   * The chunk's bytes in this candidate's encoding, holding the given planes
   * (all by default); null when the chunk is absent. Leaving a plane out
   * measures what that plane costs; such bytes decode with the plane zeroed
   * (the shape plane, in encodings that store density only at the surface:
   * as the shape the material implies).
   */
  encodeChunk(cx: number, cy: number, cz: number, planes?: readonly VoxelPlane[]): Uint8Array | null;
  /** Replaces a chunk with one decoded from {@link encodeChunk}'s bytes. */
  decodeChunk(cx: number, cy: number, cz: number, bytes: Uint8Array): void;

  /** Bytes the store's chunk data occupies in memory (its arrays; what the report states it counts). */
  memoryBytes(): number;
}

/** A store's {@link VoxelStoreCandidate.chunkReader}, or for one that hands out none, its chunk read a cell at a time. */
export function chunkReaderOf(store: Pick<VoxelStoreCandidate, 'grid' | 'voxelAt' | 'chunkReader'>, cx: number, cy: number, cz: number, of: (value: number) => number): (i: number) => number {
  if (store.chunkReader !== undefined) return store.chunkReader(cx, cy, cz, of);
  const { shift: s, mask: m } = store.grid;
  const v: VoxelRecord = { material: 0, role: 0, shape: 0, wetness: 0 };
  return (i) => of(valueOf(store.voxelAt((cx << s) | (i >>> (s << 1)), (cy << s) | (i & m), (cz << s) | ((i >>> s) & m), v)));
}

/** Makes an empty store of one candidate for a chunk layout. */
export type VoxelStoreFactory = (grid: ChunkGrid) => VoxelStoreCandidate;
