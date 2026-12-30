/**
 * Geometry pools for copy rows sharing a canonical vertex layout.
 *
 * Each pool owns fixed-size chunk `BufferGeometry` buffers keyed by vertex
 * layout only (attribute names, sizes, normalization, typed array kinds,
 * aliasing, and index width so `Uint16` and `Uint32` meshes keep their own
 * index format). Vertex and index buffers carry no material state, so meshes
 * with different materials share the same chunk buffers; each merged render
 * object wraps the chunk's attributes with its own `BufferGeometry`.
 *
 * Placing a mesh copies only that mesh's vertex and index sub-ranges into a
 * chunk and records only those ranges for upload; growing allocates a new
 * chunk without re-uploading earlier chunks. Unique mesh geometries inside a
 * pool are placed once and reference-counted across rows and sets. When the
 * last reference drops, its vertex and index ranges return to the chunk's
 * coalescing free lists. Empty chunks are disposed, with their buffers on the
 * GPU, and removed from their pool (no compaction), but for one a pool where
 * its owner asks for a spare.
 */
import * as THREE from 'three';

import { liveRenderers, releaseStorage } from './dispose';
import { RangeAllocator } from './range-allocator';
import { makeRoomEmpty } from './storage-growth';

/** Default vertex capacity of a standard geometry pool chunk. */
export const COPY_POOL_CHUNK_VERTICES = 65536;
/** Default index capacity of a standard geometry pool chunk. */
export const COPY_POOL_CHUNK_INDICES = 196608;
/** Metadata key placed on each chunk's shared `BufferGeometry`. */
export const COPY_POOL_CHUNK_KEY = '__tlCopyPoolChunk';

let nextChunkId = 1;

/** Index buffer format of a pool layout. */
export type PoolIndexFormat = 'none' | 'uint16' | 'uint32';

type AnyBufferAttribute = THREE.BufferAttribute | THREE.InterleavedBufferAttribute;
type TypedArrayView = ArrayBufferView &
  ArrayLike<number> & {
    [index: number]: number;
    readonly BYTES_PER_ELEMENT: number;
    readonly length: number;
    set(array: ArrayLike<number>, offset?: number): void;
    subarray(from: number, to: number): TypedArrayView;
  };
type TypedArrayCtor = new (length: number) => TypedArrayView;

/** Canonical description of one vertex attribute in a pool layout. */
export interface CopyGeometryAttrSpec {
  readonly name: string;
  readonly itemSize: number;
  readonly normalized: boolean;
  readonly type: string;
  /** Earlier attribute name when this attribute shares its source object. */
  readonly aliasOf: string | null;
}

/** Canonical vertex and index layout of a geometry pool. */
export interface CopyGeometryLayout {
  readonly key: string;
  readonly indexFormat: PoolIndexFormat;
  readonly attributes: readonly CopyGeometryAttrSpec[];
  readonly attributeNames: ReadonlySet<string>;
  /** Bytes per vertex across unique (non-aliased) attributes. */
  readonly vertexBytes: number;
  /** Bytes per index (0 when non-indexed). */
  readonly indexBytes: number;
}

/** One sub-range written into a chunk buffer that needs uploading. */
export interface CopyGeometryUploadRange {
  readonly kind: 'attribute' | 'index';
  readonly name: string;
  readonly attribute: THREE.BufferAttribute;
  /** Element offset and count in the destination typed array. */
  readonly offset: number;
  readonly count: number;
  /** Byte offset and byte length in the destination buffer. */
  readonly byteOffset: number;
  readonly byteLength: number;
}

/** Placement of one unique mesh geometry inside a pool chunk. */
export interface CopyGeometryPoolPlacement {
  readonly pool: CopyGeometryPool;
  readonly chunk: CopyGeometryChunk;
  readonly geometry: THREE.BufferGeometry;
  readonly firstIndex: number;
  readonly indexCount: number;
  readonly baseVertex: number;
  readonly vertexCount: number;
  readonly vertexOffset: number;
  readonly indexOffset: number;
  readonly indexed: boolean;
  readonly refCount: number;
}

/** Reference-counted lease returned when a row or set acquires a mesh geometry. */
export interface CopyGeometryPoolLease {
  readonly placement: CopyGeometryPoolPlacement;
  readonly pool: CopyGeometryPool;
  readonly chunk: CopyGeometryChunk;
  readonly firstIndex: number;
  readonly indexCount: number;
  readonly baseVertex: number;
  readonly vertexCount: number;
  readonly vertexOffset: number;
  readonly indexOffset: number;
  readonly indexed: boolean;
  release(): void;
}

/** Pool allocation, free-list, and upload counters. */
export interface CopyGeometryPoolStats {
  readonly pools: number;
  readonly poolChunks: number;
  readonly poolBytes: number;
  readonly poolFree: number;
  readonly poolFreeVertices: number;
  readonly poolFreeIndices: number;
  readonly poolLivePlacements: number;
  readonly poolLiveRefs: number;
  readonly poolTotalPlacements: number;
  readonly poolUploads: number;
  readonly poolUploadedBytes: number;
}

/** Configuration for {@link CopyGeometryPools} and {@link CopyGeometryPool}. */
export interface CopyGeometryPoolOptions {
  /** Vertex capacity for standard chunks (default {@link COPY_POOL_CHUNK_VERTICES}). */
  readonly chunkVertices?: number;
  /** Index capacity for standard chunks (default {@link COPY_POOL_CHUNK_INDICES}). */
  readonly chunkIndices?: number;
  /**
   * How many times the standard capacity a chunk may have (default 1). What draws a pool takes a draw a chunk, so a pool
   * that grows large does it in few steps: a new chunk holds as much as its standard chunks do together, up to that.
   */
  readonly grows?: number;
  /**
   * Each pool keeps one standard chunk that fell empty for the next mesh that finds no room in the others. Where large
   * meshes are made again and again one after another, the new one comes before the old one goes: without a spare each
   * would have the whole chunk made and sent.
   */
  readonly spare?: boolean;
}

interface InternalPlacement extends CopyGeometryPoolPlacement {
  refCount: number;
  readonly indexAllocCount: number;
}

function arrayOf(attr: AnyBufferAttribute): TypedArrayView {
  if ((attr as THREE.InterleavedBufferAttribute).isInterleavedBufferAttribute === true) {
    return (attr as THREE.InterleavedBufferAttribute).data.array as unknown as TypedArrayView;
  }
  return (attr as THREE.BufferAttribute).array as unknown as TypedArrayView;
}

function ctorOf(attr: AnyBufferAttribute): TypedArrayCtor {
  return arrayOf(attr).constructor as TypedArrayCtor;
}

function indexFormatOf(geometry: THREE.BufferGeometry): { format: PoolIndexFormat; indexBytes: number } {
  const index = geometry.index;
  if (index === null) return { format: 'none', indexBytes: 0 };
  const arr = index.array;
  if (arr instanceof Uint32Array) return { format: 'uint32', indexBytes: 4 };
  if (arr instanceof Uint16Array) return { format: 'uint16', indexBytes: 2 };
  throw new Error(`Unsupported index buffer type in copy geometry pool: ${arr.constructor.name}`);
}

/** Describe a geometry's canonical vertex and index layout for pooling. */
export function describeGeometryLayout(geometry: THREE.BufferGeometry): CopyGeometryLayout {
  const { format: indexFormat, indexBytes } = indexFormatOf(geometry);
  const names = Object.keys(geometry.attributes).sort();
  const seen = new Map<object, string>();
  const attributes: CopyGeometryAttrSpec[] = [];
  const attributeNames = new Set<string>();
  let vertexBytes = 0;

  for (const name of names) {
    const attr = geometry.attributes[name] as AnyBufferAttribute | undefined;
    if (attr === undefined) continue;
    const arr = arrayOf(attr);
    const type = arr.constructor.name;
    const prev = seen.get(attr);
    const aliasOf = prev ?? null;
    if (aliasOf === null) {
      seen.set(attr, name);
      vertexBytes += attr.itemSize * arr.BYTES_PER_ELEMENT;
    }
    attributeNames.add(name);
    attributes.push({
      name,
      itemSize: attr.itemSize,
      normalized: attr.normalized,
      type,
      aliasOf,
    });
  }

  const attrPart = attributes
    .map((a) => `${a.name}:${a.type}x${a.itemSize}:${a.normalized ? 1 : 0}${a.aliasOf !== null ? `=${a.aliasOf}` : ''}`)
    .join(',');
  const key = `idx=${indexFormat}|${attrPart}`;
  return { key, indexFormat, attributes, attributeNames, vertexBytes, indexBytes };
}

/** Canonical layout key string for a geometry (attributes, types, normalization, aliasing, index format). */
export function geometryLayoutKey(geometry: THREE.BufferGeometry): string {
  return describeGeometryLayout(geometry).key;
}

/** A part of a geometry: so many vertices from one on, and so many indices. */
export interface GeometryPart {
  readonly vertex: number;
  readonly vertices: number;
  readonly index: number;
  readonly indices: number;
}

/** Copies vertices `from` to `from + vertexCount` of `src` to `vertexOffset` and on of `dst`. */
function copyAttributeSlice(
  src: AnyBufferAttribute,
  from: number,
  dst: THREE.BufferAttribute,
  vertexOffset: number,
  vertexCount: number,
): void {
  const dstArr = dst.array as unknown as TypedArrayView;
  const itemSize = dst.itemSize;
  const dstStart = vertexOffset * itemSize;

  if ((src as THREE.InterleavedBufferAttribute).isInterleavedBufferAttribute === true) {
    const inter = src as THREE.InterleavedBufferAttribute;
    const srcArr = inter.data.array as unknown as TypedArrayView;
    const stride = inter.data.stride;
    const offset = inter.offset;
    for (let v = 0; v < vertexCount; v += 1) {
      const s = (from + v) * stride + offset;
      const d = dstStart + v * itemSize;
      for (let c = 0; c < itemSize; c += 1) dstArr[d + c] = srcArr[s + c]!;
    }
    return;
  }

  const srcArr = (src as THREE.BufferAttribute).array as unknown as TypedArrayView;
  dstArr.set(srcArr.subarray(from * itemSize, (from + vertexCount) * itemSize), dstStart);
}

function sliceOfGeometry(geometry: THREE.BufferGeometry): {
  vertexCount: number;
  indexCount: number;
  drawStart: number;
  drawCount: number;
  indexed: boolean;
} {
  const pos = geometry.getAttribute('position') as AnyBufferAttribute | undefined;
  if (pos === undefined || pos.count <= 0) {
    throw new Error('Copy geometry pool requires a non-empty position attribute');
  }
  const vertexCount = pos.count;
  const index = geometry.index;
  if (index === null) {
    return { vertexCount, indexCount: 0, drawStart: 0, drawCount: 0, indexed: false };
  }
  const indexCount = index.count;
  if (indexCount <= 0) {
    throw new Error('Copy geometry pool requires a non-empty index attribute when indexed');
  }
  const rawStart = Math.max(0, Math.min(indexCount, geometry.drawRange.start));
  const rawCount = geometry.drawRange.count === Infinity ? indexCount - rawStart : Math.max(0, geometry.drawRange.count);
  const drawCount = Math.min(indexCount - rawStart, rawCount);
  return { vertexCount, indexCount, drawStart: rawStart, drawCount, indexed: true };
}

/** One fixed-size chunk buffer owned by a {@link CopyGeometryPool}. */
export class CopyGeometryChunk {
  readonly id = nextChunkId++;
  readonly geometry = new THREE.BufferGeometry();
  readonly vertexCapacity: number;
  readonly indexCapacity: number;
  readonly dedicated: boolean;
  readonly totalBytes: number;
  private readonly vertexAlloc: RangeAllocator;
  private readonly indexAlloc: RangeAllocator | null;
  private readonly ownedAttributes = new Map<string, THREE.BufferAttribute>();
  private readonly indexAttribute: THREE.BufferAttribute | null;
  private readonly pendingUploads: CopyGeometryUploadRange[] = [];
  private liveCount = 0;
  private disposedState = false;
  private sending = false;
  uploadCount = 0;
  uploadedBytes = 0;

  constructor(
    readonly pool: CopyGeometryPool,
    sample: THREE.BufferGeometry,
    readonly layout: CopyGeometryLayout,
    vertexCapacity: number,
    indexCapacity: number,
    dedicated: boolean,
  ) {
    this.vertexCapacity = vertexCapacity;
    this.indexCapacity = indexCapacity;
    this.dedicated = dedicated;
    this.vertexAlloc = new RangeAllocator(vertexCapacity);
    this.vertexAlloc.limit = vertexCapacity;

    if (layout.indexFormat !== 'none') {
      this.indexAlloc = new RangeAllocator(indexCapacity);
      this.indexAlloc.limit = indexCapacity;
      const idxArray = layout.indexFormat === 'uint32' ? new Uint32Array(indexCapacity) : new Uint16Array(indexCapacity);
      this.indexAttribute = new THREE.BufferAttribute(idxArray, 1);
      this.geometry.setIndex(this.indexAttribute);
    } else {
      this.indexAlloc = null;
      this.indexAttribute = null;
    }

    for (const spec of layout.attributes) {
      if (spec.aliasOf !== null) continue;
      const src = sample.attributes[spec.name] as AnyBufferAttribute;
      const Ctor = ctorOf(src);
      const attr = new THREE.BufferAttribute(new Ctor(vertexCapacity * spec.itemSize) as never, spec.itemSize, spec.normalized);
      this.ownedAttributes.set(spec.name, attr);
      this.geometry.setAttribute(spec.name, attr);
    }
    for (const spec of layout.attributes) {
      if (spec.aliasOf === null) continue;
      const target = this.ownedAttributes.get(spec.aliasOf);
      if (target !== undefined) this.geometry.setAttribute(spec.name, target);
    }

    this.totalBytes = vertexCapacity * layout.vertexBytes + indexCapacity * layout.indexBytes;
    this.geometry.userData[COPY_POOL_CHUNK_KEY] = this;
  }

  get liveAllocations(): number {
    return this.liveCount;
  }

  get freeVertices(): number {
    return this.vertexAlloc.freeCopies();
  }

  get freeIndices(): number {
    return this.indexAlloc === null ? 0 : this.indexAlloc.freeCopies();
  }

  get freeBytes(): number {
    return this.freeVertices * this.layout.vertexBytes + this.freeIndices * this.layout.indexBytes;
  }

  get disposed(): boolean {
    return this.disposedState;
  }

  get pendingUploadCount(): number {
    return this.pendingUploads.length;
  }

  /** Allocate space for `vertexCount` and `indexCount`, returning offsets or null when full. */
  tryAlloc(vertexCount: number, indexCount: number): { vertexOffset: number; indexOffset: number } | null {
    if (this.disposedState) return null;
    if (this.dedicated && this.liveCount > 0) return null;
    const vertexOffset = this.vertexAlloc.alloc(vertexCount);
    if (vertexOffset < 0) return null;
    let indexOffset = 0;
    if (this.indexAlloc !== null) {
      indexOffset = this.indexAlloc.alloc(indexCount);
      if (indexOffset < 0) {
        this.vertexAlloc.release(vertexOffset, vertexCount);
        return null;
      }
    }
    this.liveCount += 1;
    return { vertexOffset, indexOffset };
  }

  /** Copy one mesh's vertices and indices into the allocated sub-range and queue upload ranges. */
  writeMesh(
    geometry: THREE.BufferGeometry,
    vertexOffset: number,
    vertexCount: number,
    indexOffset: number,
    indexCount: number,
  ): CopyGeometryUploadRange[] {
    return this.writePart(geometry, { vertex: 0, vertices: vertexCount, index: 0, indices: indexCount }, vertexOffset, indexOffset);
  }

  /** Copy `part` of a mesh whose vertices and indices lie from `meshVertex` and `meshIndex` on, and queue its upload ranges. */
  writePart(geometry: THREE.BufferGeometry, part: GeometryPart, meshVertex: number, meshIndex: number): CopyGeometryUploadRange[] {
    const { vertices: vertexCount, indices: indexCount } = part;
    const vertexOffset = meshVertex + part.vertex;
    const indexOffset = meshIndex + part.index;
    const written: CopyGeometryUploadRange[] = [];
    if (vertexCount > 0) for (const [name, dst] of this.ownedAttributes) {
      const src = geometry.attributes[name] as AnyBufferAttribute;
      copyAttributeSlice(src, part.vertex, dst, vertexOffset, vertexCount);
      const offset = vertexOffset * dst.itemSize;
      const count = vertexCount * dst.itemSize;
      const elemBytes = (dst.array as unknown as TypedArrayView).BYTES_PER_ELEMENT;
      dst.addUpdateRange(offset, count);
      dst.needsUpdate = true;
      const range: CopyGeometryUploadRange = {
        kind: 'attribute',
        name,
        attribute: dst,
        offset,
        count,
        byteOffset: offset * elemBytes,
        byteLength: count * elemBytes,
      };
      written.push(range);
      this.pendingUploads.push(range);
      this.uploadCount += 1;
      this.uploadedBytes += range.byteLength;
    }

    if (this.indexAttribute !== null && geometry.index !== null && indexCount > 0) {
      const srcIdx = geometry.index.array as unknown as TypedArrayView;
      const dstIdx = this.indexAttribute.array as unknown as TypedArrayView;
      dstIdx.set(srcIdx.subarray(part.index, part.index + indexCount), indexOffset);
      const elemBytes = dstIdx.BYTES_PER_ELEMENT;
      this.indexAttribute.addUpdateRange(indexOffset, indexCount);
      this.indexAttribute.needsUpdate = true;
      const range: CopyGeometryUploadRange = {
        kind: 'index',
        name: 'index',
        attribute: this.indexAttribute,
        offset: indexOffset,
        count: indexCount,
        byteOffset: indexOffset * elemBytes,
        byteLength: indexCount * elemBytes,
      };
      written.push(range);
      this.pendingUploads.push(range);
      this.uploadCount += 1;
      this.uploadedBytes += range.byteLength;
    }

    return written;
  }

  /** Return a freed mesh's ranges to the chunk's free lists. */
  free(vertexOffset: number, vertexCount: number, indexOffset: number, indexCount: number): void {
    if (this.disposedState) return;
    this.vertexAlloc.release(vertexOffset, vertexCount);
    if (this.indexAlloc !== null && indexCount > 0) {
      this.indexAlloc.release(indexOffset, indexCount);
    }
    this.liveCount = Math.max(0, this.liveCount - 1);
  }

  /** Before the first draw of it: `renderer`'s GPU makes its room empty, and what lies in it is sent alone (of a dedicated chunk that is all of it). */
  sendBy(renderer: unknown): void {
    if (this.sending) return;
    this.sending = true;
    if (!this.dedicated) makeRoomEmpty(renderer, this.geometry);
  }

  /** Drain and clear pending upload ranges recorded since the last flush. */
  drainPendingUploads(): CopyGeometryUploadRange[] {
    if (this.pendingUploads.length === 0) return [];
    const out = this.pendingUploads.slice();
    this.pendingUploads.length = 0;
    return out;
  }

  dispose(): void {
    if (this.disposedState) return;
    this.disposedState = true;
    this.pendingUploads.length = 0;
    delete this.geometry.userData[COPY_POOL_CHUNK_KEY];
    this.geometry.dispose();
    // Only the draws' own geometries were ever drawn, and they let go of these buffers without freeing them. three
    // frees the buffers of a geometry it drew, so with this one alone they would stay until the collector finds them.
    for (const r of liveRenderers()) releaseStorage(r, [...this.ownedAttributes.values(), this.indexAttribute]);
  }
}

/** One geometry pool for a single canonical vertex and index layout. */
export class CopyGeometryPool {
  readonly key: string;
  readonly vertexCapacity: number;
  readonly indexCapacity: number;
  private readonly grows: number;
  private readonly spare: boolean;
  readonly chunks: CopyGeometryChunk[] = [];
  private readonly placements = new Map<THREE.BufferGeometry, InternalPlacement>();
  private readonly onEmpty?: (pool: CopyGeometryPool) => void;
  private totalPlacementsCount = 0;
  private liveRefsCount = 0;
  /** Bumped whenever a chunk is added or removed. */
  version = 0;

  constructor(
    readonly layout: CopyGeometryLayout,
    options?: CopyGeometryPoolOptions,
    onEmpty?: (pool: CopyGeometryPool) => void,
  ) {
    this.key = layout.key;
    this.vertexCapacity = Math.max(1, Math.floor(options?.chunkVertices ?? COPY_POOL_CHUNK_VERTICES));
    this.indexCapacity = Math.max(1, Math.floor(options?.chunkIndices ?? COPY_POOL_CHUNK_INDICES));
    this.grows = Math.max(1, Math.floor(options?.grows ?? 1));
    this.spare = options?.spare === true;
    this.onEmpty = onEmpty;
  }

  get livePlacements(): number {
    return this.placements.size;
  }

  get totalPlacements(): number {
    return this.totalPlacementsCount;
  }

  get liveRefs(): number {
    return this.liveRefsCount;
  }

  /** Return the existing placement for `geometry`, if it is currently resident in this pool. */
  placementOf(geometry: THREE.BufferGeometry): CopyGeometryPoolPlacement | null {
    return this.placements.get(geometry) ?? null;
  }

  /** Acquire a reference-counted lease for `geometry`, placing it once on first use. */
  acquire(geometry: THREE.BufferGeometry): CopyGeometryPoolLease {
    let placement = this.placements.get(geometry);
    if (placement === undefined) {
      placement = this.place(geometry);
      this.placements.set(geometry, placement);
      this.totalPlacementsCount += 1;
    } else {
      placement.refCount += 1;
    }
    this.liveRefsCount += 1;

    const p = placement;
    let released = false;
    return {
      placement: p,
      pool: this,
      chunk: p.chunk,
      firstIndex: p.firstIndex,
      indexCount: p.indexCount,
      baseVertex: p.baseVertex,
      vertexCount: p.vertexCount,
      vertexOffset: p.vertexOffset,
      indexOffset: p.indexOffset,
      indexed: p.indexed,
      release: () => {
        if (released) return;
        released = true;
        this.releasePlacement(p);
      },
    };
  }

  private place(geometry: THREE.BufferGeometry): InternalPlacement {
    const slice = sliceOfGeometry(geometry);
    const dedicated = slice.vertexCount > this.vertexCapacity || (slice.indexed && slice.indexCount > this.indexCapacity);
    let chunk: CopyGeometryChunk | null = null;
    let alloc: { vertexOffset: number; indexOffset: number } | null = null;

    if (!dedicated) {
      for (const existing of this.chunks) {
        const hit = existing.tryAlloc(slice.vertexCount, slice.indexCount);
        if (hit !== null) {
          chunk = existing;
          alloc = hit;
          break;
        }
      }
    }

    if (chunk === null || alloc === null) {
      const times = dedicated ? 1 : this.nextTimes();
      const capV = dedicated ? slice.vertexCount : times * this.vertexCapacity;
      const capI = slice.indexed ? (dedicated ? slice.indexCount : times * this.indexCapacity) : 0;
      chunk = new CopyGeometryChunk(this, geometry, this.layout, capV, capI, dedicated);
      alloc = chunk.tryAlloc(slice.vertexCount, slice.indexCount);
      if (alloc === null) {
        chunk.dispose();
        throw new Error('Failed to allocate geometry in newly created copy geometry chunk');
      }
      this.chunks.push(chunk);
      this.version += 1;
    }

    chunk.writeMesh(geometry, alloc.vertexOffset, slice.vertexCount, alloc.indexOffset, slice.indexCount);

    return {
      pool: this,
      chunk,
      geometry,
      firstIndex: slice.indexed ? alloc.indexOffset + slice.drawStart : 0,
      indexCount: slice.indexed ? slice.drawCount : 0,
      baseVertex: alloc.vertexOffset,
      vertexCount: slice.vertexCount,
      vertexOffset: alloc.vertexOffset,
      indexOffset: alloc.indexOffset,
      indexed: slice.indexed,
      refCount: 1,
      indexAllocCount: slice.indexCount,
    };
  }

  /** How many times the standard capacity the next chunk has: as many as there are, within what is allowed. */
  private nextTimes(): number {
    let have = 0;
    for (const c of this.chunks) if (!c.dedicated) have += c.vertexCapacity / this.vertexCapacity;
    return Math.min(this.grows, Math.max(1, have));
  }

  private releasePlacement(placement: InternalPlacement): void {
    this.liveRefsCount = Math.max(0, this.liveRefsCount - 1);
    placement.refCount -= 1;
    if (placement.refCount > 0) return;

    this.placements.delete(placement.geometry);
    const chunk = placement.chunk;
    chunk.free(placement.vertexOffset, placement.vertexCount, placement.indexOffset, placement.indexAllocCount);
    if (chunk.liveAllocations === 0) {
      if (this.spare && !chunk.dedicated && !this.chunks.some((c) => c !== chunk && c.liveAllocations === 0)) return;
      const idx = this.chunks.indexOf(chunk);
      if (idx >= 0) this.chunks.splice(idx, 1);
      chunk.dispose();
      this.version += 1;
      if (this.chunks.length === 0) this.onEmpty?.(this);
    }
  }

  /** Drain pending upload ranges from all chunks in this pool. */
  drainPendingUploads(): Array<{ chunk: CopyGeometryChunk; range: CopyGeometryUploadRange }> {
    const out: Array<{ chunk: CopyGeometryChunk; range: CopyGeometryUploadRange }> = [];
    for (const chunk of this.chunks) {
      for (const range of chunk.drainPendingUploads()) out.push({ chunk, range });
    }
    return out;
  }

  stats(): CopyGeometryPoolStats {
    let poolBytes = 0;
    let poolFree = 0;
    let poolFreeVertices = 0;
    let poolFreeIndices = 0;
    let poolUploads = 0;
    let poolUploadedBytes = 0;
    for (const chunk of this.chunks) {
      poolBytes += chunk.totalBytes;
      poolFree += chunk.freeBytes;
      poolFreeVertices += chunk.freeVertices;
      poolFreeIndices += chunk.freeIndices;
      poolUploads += chunk.uploadCount;
      poolUploadedBytes += chunk.uploadedBytes;
    }
    return {
      pools: this.chunks.length > 0 ? 1 : 0,
      poolChunks: this.chunks.length,
      poolBytes,
      poolFree,
      poolFreeVertices,
      poolFreeIndices,
      poolLivePlacements: this.placements.size,
      poolLiveRefs: this.liveRefsCount,
      poolTotalPlacements: this.totalPlacementsCount,
      poolUploads,
      poolUploadedBytes,
    };
  }

  dispose(): void {
    this.placements.clear();
    this.liveRefsCount = 0;
    for (const chunk of this.chunks) chunk.dispose();
    this.chunks.length = 0;
    this.version += 1;
  }
}

/** Collection of {@link CopyGeometryPool}s keyed by canonical vertex layout. */
export class CopyGeometryPools {
  private readonly byLayout = new Map<string, CopyGeometryPool>();
  private readonly options: CopyGeometryPoolOptions;
  private totalPlacementsCount = 0;
  private totalUploadsCount = 0;
  private totalUploadedBytesCount = 0;
  private pendingUploadFlag = false;

  constructor(options: CopyGeometryPoolOptions = {}) {
    this.options = options;
  }

  /** Number of live pools. */
  get size(): number {
    return this.byLayout.size;
  }

  /** Return all live pools. */
  values(): CopyGeometryPool[] {
    return [...this.byLayout.values()];
  }

  /** Look up an existing pool for `layoutKey`. */
  get(layoutKey: string): CopyGeometryPool | null {
    return this.byLayout.get(layoutKey) ?? null;
  }

  /** Acquire a reference-counted lease for `geometry` in its matching layout pool. */
  acquire(geometry: THREE.BufferGeometry): CopyGeometryPoolLease {
    const layout = describeGeometryLayout(geometry);
    let pool = this.byLayout.get(layout.key);
    if (pool === undefined) {
      pool = new CopyGeometryPool(layout, this.options, (empty) => {
        if (this.byLayout.get(empty.layout.key) === empty) this.byLayout.delete(empty.layout.key);
      });
      this.byLayout.set(layout.key, pool);
    }
    const beforePlacements = pool.totalPlacements;
    const beforeStats = pool.stats();
    const lease = pool.acquire(geometry);
    if (pool.totalPlacements > beforePlacements) {
      const afterStats = pool.stats();
      this.totalPlacementsCount += pool.totalPlacements - beforePlacements;
      this.totalUploadsCount += afterStats.poolUploads - beforeStats.poolUploads;
      this.totalUploadedBytesCount += afterStats.poolUploadedBytes - beforeStats.poolUploadedBytes;
      this.pendingUploadFlag = true;
    }
    return lease;
  }

  /** Acquire a lease for a single-material mesh (`mesh.material` must not be an array). */
  acquireMesh(mesh: THREE.Mesh): CopyGeometryPoolLease {
    if (Array.isArray(mesh.material)) {
      throw new Error('Copy geometry pool requires a single-material mesh');
    }
    return this.acquire(mesh.geometry);
  }

  /** Copy `parts` of `lease`'s geometry, written since it was placed, to where it lies. */
  rewrite({ chunk, placement, vertexOffset, indexOffset }: CopyGeometryPoolLease, parts: readonly GeometryPart[]): void {
    for (const part of parts) chunk.writePart(placement.geometry, part, vertexOffset, indexOffset);
    this.pendingUploadFlag = true;
  }

  /**
   * Flush all pending dirty sub-ranges across all live chunks using `writer`
   * (for example, forwarding to WebGPU `device.queue.writeBuffer`).
   */
  flushUploads(writer: (chunk: CopyGeometryChunk, range: CopyGeometryUploadRange) => void): number {
    if (!this.pendingUploadFlag) return 0;
    this.pendingUploadFlag = false;
    let flushed = 0;
    for (const pool of this.byLayout.values()) {
      for (const { chunk, range } of pool.drainPendingUploads()) {
        writer(chunk, range);
        flushed += 1;
      }
    }
    return flushed;
  }

  /**
   * After what was written, before the draws: `renderer` sends the parts alone, those of a chunk made since too. (They
   * stay in the attributes' update ranges, which three sends with the draws.)
   */
  sendBy(renderer: unknown): void {
    this.flushUploads((chunk) => chunk.sendBy(renderer));
  }

  /** Aggregate pool statistics across all live pools and chunks. */
  stats(): CopyGeometryPoolStats {
    let pools = 0;
    let poolChunks = 0;
    let poolBytes = 0;
    let poolFree = 0;
    let poolFreeVertices = 0;
    let poolFreeIndices = 0;
    let poolLivePlacements = 0;
    let poolLiveRefs = 0;
    for (const pool of this.byLayout.values()) {
      const s = pool.stats();
      pools += 1;
      poolChunks += s.poolChunks;
      poolBytes += s.poolBytes;
      poolFree += s.poolFree;
      poolFreeVertices += s.poolFreeVertices;
      poolFreeIndices += s.poolFreeIndices;
      poolLivePlacements += s.poolLivePlacements;
      poolLiveRefs += s.poolLiveRefs;
    }
    return {
      pools,
      poolChunks,
      poolBytes,
      poolFree,
      poolFreeVertices,
      poolFreeIndices,
      poolLivePlacements,
      poolLiveRefs,
      poolTotalPlacements: this.totalPlacementsCount,
      poolUploads: this.totalUploadsCount,
      poolUploadedBytes: this.totalUploadedBytesCount,
    };
  }

  dispose(): void {
    for (const pool of this.byLayout.values()) pool.dispose();
    this.byLayout.clear();
    this.pendingUploadFlag = false;
  }
}
