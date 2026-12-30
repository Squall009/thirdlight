/**
 * The packed light lists on the GPU (`cluster-pack.ts` writes them on the
 * CPU), and their reads in a shader: ONE read-only storage buffer of
 * `vec4<u32>` entries (the packing's texels: light records, floats as their
 * bits, cell headers and index lists), read by index. A storage buffer takes
 * none of the sixteen textures a fragment stage samples on the low tier's
 * GPUs (`texture-units.ts`), which every lit program needs for its own.
 *
 * - **Upload.** A buffer whose data array changed (the packing grew) is made
 *   again and sent whole; otherwise only the texels this frame wrote go up,
 *   as one range from the start (three's whole-buffer update would send all
 *   of it every frame).
 * - **Reads.** `clusterCell` finds a pixel's cell from its place on the
 *   screen (a share of the render size, so the render scale and dynamic
 *   resolution change nothing) and its view depth; `clusterCellAt` takes
 *   that place from the pixel's view position through the projection the
 *   lists were built with, not the jittered one TAAU draws with, so a
 *   pixel reads exactly the cell the build tested it in; `clusterList`
 *   decodes the cell's header (a long list's count in its first word);
 *   `clusterLightTexel` reads a record. They follow `decodeCluster*` in
 *   `cluster-pack.ts` line for line.
 * - **Uniforms.** The grid changes every frame (its slices follow the
 *   farthest light), and so does where the headers start (past the
 *   records): its shape, slice mapping and that start are uniforms, so a new
 *   grid builds nothing. The lists of every picture of a frame are in the one
 *   buffer, and each picture is drawn with its own uniforms (`take`).
 * - **The shadow atlas** (`shadow-atlas-draw.ts`) is the renderer's too: its
 *   depth texture and texel size ride here, so the light loop reads both
 *   from one place (a placeholder until the first shadowed light).
 * - **The light tables**: the area lights' LTC tables alone
 *   (`cluster-area.ts`), or, while a spot projects a cookie, the cookie atlas
 *   (`cookie-atlas.ts`) holding the tables in its first tile: one texture,
 *   one unit either way. The share of the texture the tables take rides with
 *   it, so switching builds nothing.
 */
import * as THREE from 'three/webgpu';
import * as TSLTyped from 'three/tsl';

import type { ClusterGrid } from './cluster-build';
import { CLUSTER_COUNT_BITS, CLUSTER_LIGHT_TEXELS, CLUSTER_LONG_LIST, CLUSTER_TEXEL_WORDS, type ClusterTextures } from './cluster-pack';
import { ltcTablesTexture } from './cluster-area';
import type { N } from './effects-tsl';
import { targetTexture, texelTexture } from './texel-texture-node';
import type { RegionUploadRenderer } from './region-texture';

const TSL: N = TSLTyped;
const { If, clamp, float, floor, int, log2, max, renderGroup, select, storage, uint, uintBitsToFloat, uniform, vec2, vec4 } = TSL;

/** What an upload uses of three's renderer (either backend). */
export type ClusterUploadRenderer = RegionUploadRenderer;

/** Revisions no other `ClusterGpu` had (a renderer's new one must rebind its readers whatever the old one's count was). */
let gpuRevision = 0;

/**
 * A 1 × 1 compare-ready depth texture: what the light loop's atlas reads
 * before a renderer has an atlas. It belongs to a render target, as the
 * atlas does: three takes a depth texture without one to have the samples
 * of whatever the renderer draws at the time (MSAA's four), another binding.
 */
function placeholderAtlas(): THREE.RenderTarget {
  const t = new THREE.DepthTexture(1, 1, THREE.UnsignedShortType);
  t.compareFunction = THREE.LessEqualCompare;
  t.minFilter = THREE.LinearFilter;
  t.magFilter = THREE.LinearFilter;
  return new THREE.RenderTarget(1, 1, { depthTexture: t, format: THREE.RedFormat });
}

function listsOf(data: Uint32Array): THREE.StorageBufferAttribute {
  const lists = new THREE.StorageBufferAttribute(data, CLUSTER_TEXEL_WORDS);
  lists.name = 'tl-lamp-lists';
  return lists;
}

/** The packed lists as a storage buffer: made again when the data array changes, else the texels written sent. */
class ClusterBuffer {
  attribute: THREE.StorageBufferAttribute;
  /** The data array the buffer holds (a grown packing has another). */
  private data: Uint32Array;
  /** Whether the buffer was sent whole once. */
  private sent = false;

  constructor(data: Uint32Array) {
    this.data = data;
    this.attribute = listsOf(data);
  }

  /** `data` up to `texels` on the GPU at the next draw: whether the buffer was made again (its readers bind the new one), and the bytes sent. */
  upload(data: Uint32Array, texels: number): { remade: boolean; bytes: number } {
    if (data !== this.data) {
      this.attribute.dispose();
      this.data = data;
      this.attribute = listsOf(data);
      this.sent = true;
      return { remade: true, bytes: data.byteLength };
    }
    if (!this.sent) {
      this.sent = true;
      this.attribute.needsUpdate = true;
      return { remade: false, bytes: data.byteLength };
    }
    if (texels <= 0) return { remade: false, bytes: 0 };
    const words = Math.min(data.length, texels * CLUSTER_TEXEL_WORDS);
    // One range from the start: a frame not drawn keeps the widest range asked since the last draw.
    const ranges = this.attribute.updateRanges;
    if (ranges.length > 0) ranges[0]!.count = Math.max(ranges[0]!.count, words);
    else this.attribute.addUpdateRange(0, words);
    this.attribute.needsUpdate = true;
    return { remade: false, bytes: words * data.BYTES_PER_ELEMENT };
  }

  dispose(): void {
    this.attribute.dispose();
  }
}

/** One camera's lists in the packed ones: its grid, where its headers start, and the matrices it was built with (unjittered; world to view). */
export interface ClusterCameraLists {
  readonly grid: ClusterGrid;
  readonly listWord: number;
  readonly projection: ArrayLike<number>;
  readonly view: ArrayLike<number>;
}

/** The packed lists on one renderer, and the grid's uniforms, as the shader reads them. */
export class ClusterGpu {
  readonly lists: ClusterBuffer;
  /** tiles x, tiles y, slice scale, slice bias. */
  readonly grid = new THREE.Vector4(1, 1, 0, 0);
  /** slices, cells, the first header's word (past the records), the shadow atlas's texel (1 / its side). */
  readonly extent = new THREE.Vector4(0, 0, 0, 1);
  /** The shadow atlas's depth (`shadow-atlas-draw.ts` sets it; `revision` moves when it does). */
  atlas: THREE.DepthTexture;
  /** The atlas read before a renderer has one (its render target freed with the rest). */
  private readonly placeholder = placeholderAtlas();
  /** The light tables (the LTC tables, or the cookie atlas holding them) and the share of it the tables take. */
  tables: THREE.Texture = ltcTablesTexture();
  readonly tablesShare = new THREE.Vector2(1, 1);
  /** The projection the lists were built with (the camera's, unjittered). */
  readonly projection = new THREE.Matrix4();
  /**
   * The view matrix the lists were built with (world to that camera's view): the records are in its view space, so a
   * reader not drawn by that camera (a post pass's quad) places a world point through it and the projection above.
   */
  readonly view = new THREE.Matrix4();
  /** Bumped when the buffer was made again, or the atlas or tables changed (its readers rebind). */
  revision = 0;

  constructor(textures: ClusterTextures) {
    this.lists = new ClusterBuffer(textures.data);
    this.atlas = this.placeholder.depthTexture as THREE.DepthTexture;
  }

  /** The packed lists on the GPU, `texels` of them from the first on; the bytes sent. */
  upload(textures: ClusterTextures, texels: number): number {
    const a = this.lists.upload(textures.data, texels);
    if (a.remade) this.revision = ++gpuRevision;
    return a.bytes;
  }

  /** What is drawn from here on reads one camera's lists. */
  take(of: ClusterCameraLists): void {
    const { grid } = of;
    this.grid.set(grid.tilesX, grid.tilesY, grid.scale, grid.bias);
    this.projection.fromArray(of.projection);
    this.view.fromArray(of.view);
    this.extent.set(grid.slices, grid.clusters, of.listWord, 1 / Math.max(1, this.atlas.image.width ?? 1));
  }

  /** The renderer's shadow atlas from now on: its readers bind it. */
  setAtlas(depth: THREE.DepthTexture): void {
    if (depth === this.atlas) return;
    this.atlas = depth;
    this.extent.w = 1 / Math.max(1, depth.image.width ?? 1);
    this.revision = ++gpuRevision;
  }

  /** The light tables from now on (`share`: the part of the texture the LTC tables take): their readers bind them. */
  setTables(texture: THREE.Texture, shareX: number, shareY: number): void {
    if (texture === this.tables) return;
    this.tables = texture;
    this.tablesShare.set(shareX, shareY);
    this.revision = ++gpuRevision;
  }

  dispose(): void {
    this.lists.dispose();
    this.placeholder.depthTexture?.dispose();
    this.placeholder.dispose();
  }
}

/** The nodes a shader reads the lists through (one set per reading node; `sync` before each render). */
export interface ClusterNodes {
  readonly lists: N;
  readonly grid: N;
  readonly extent: N;
  readonly projection: N;
  /** The view matrix the lists were built with (world to view). */
  readonly view: N;
  /** The shadow atlas's depth (compare reads). */
  readonly atlas: N;
  /** The light tables, and the share of them the LTC tables take (vec2). */
  readonly tables: N;
  readonly tablesShare: N;
  sync(gpu: ClusterGpu): void;
}

export function clusterNodes(gpu: ClusterGpu): ClusterNodes {
  const nodes: ClusterNodes = {
    lists: storage(gpu.lists.attribute, 'uvec4', gpu.lists.attribute.count).toReadOnly(),
    // Once a render for every draw (the render group): an object three finds unchanged keeps its own group's
    // values, and the grid changes every frame.
    grid: uniform(new THREE.Vector4()).setGroup(renderGroup),
    extent: uniform(new THREE.Vector4()).setGroup(renderGroup),
    projection: uniform(new THREE.Matrix4()).setGroup(renderGroup),
    view: uniform(new THREE.Matrix4()).setGroup(renderGroup),
    atlas: targetTexture(gpu.atlas),
    tables: texelTexture(gpu.tables),
    tablesShare: uniform(new THREE.Vector2(1, 1)).setGroup(renderGroup),
    sync(g) {
      nodes.lists.value = g.lists.attribute;
      nodes.atlas.value = g.atlas;
      nodes.tables.value = g.tables;
      nodes.tablesShare.value.copy(g.tablesShare);
      nodes.grid.value.copy(g.grid);
      nodes.extent.value.copy(g.extent);
      nodes.projection.value.copy(g.projection);
      nodes.view.value.copy(g.view);
    },
  };
  return nodes;
}

/** Texel `e` (an int node) of the packed lists. */
function texelAt(t: N, e: N): N {
  return t.element(e);
}

/** Word `w` (an int node) of the packed lists: its texel's component `w mod 4` (the texel read once). */
function wordAt(t: N, w: N): N {
  const texel = texelAt(t, w.div(CLUSTER_TEXEL_WORDS)).toVar();
  const c = w.mod(CLUSTER_TEXEL_WORDS);
  return select(c.equal(0), texel.x, select(c.equal(1), texel.y, select(c.equal(2), texel.z, texel.w)));
}

/**
 * The cell (an int node; -1 past the last slice) of a pixel at `screen`
 * (its share of the render size, 0–1, y up) and view depth `depth` (m,
 * positive). Nearer than the first slice reads slice 0.
 */
export function clusterCell(t: ClusterNodes, screen: N, depth: N): N {
  const tilesX = t.grid.x;
  const tilesY = t.grid.y;
  const tx = clamp(floor(screen.x.mul(tilesX)), float(0), tilesX.sub(1));
  const ty = clamp(floor(screen.y.mul(tilesY)), float(0), tilesY.sub(1));
  const s = floor(log2(max(depth, float(1e-6))).mul(t.grid.z).add(t.grid.w));
  const slice = max(s, float(0));
  const cell = int(tx.add(tilesX.mul(ty.add(tilesY.mul(slice)))));
  return select(slice.lessThan(t.extent.x), cell, int(-1));
}

/** The cell (an int node; -1 past the last slice) of a pixel at view position `view` (vec3 node), placed through the lists' projection. */
export function clusterCellAt(t: ClusterNodes, view: N): N {
  const clip = t.projection.mul(vec4(view, 1));
  const share = clip.xy.div(clip.w).mul(0.5).add(vec2(0.5));
  return clusterCell(t, share, view.z.negate());
}

/** A cell's list: the word its first index is at, and its count (int nodes, variables named from `name`, one name per reader in a program). */
export function clusterList(t: ClusterNodes, cell: N, name = 'tlCluster'): { at: N; count: N } {
  const base = int(t.extent.z);
  const head = wordAt(t.lists, base.add(cell));
  const at = int(head.div(uint(1 << CLUSTER_COUNT_BITS))).add(base).add(int(t.extent.y)).toVar(`${name}At`);
  const count = int(head.mod(uint(1 << CLUSTER_COUNT_BITS))).toVar(`${name}Count`);
  If(count.equal(CLUSTER_LONG_LIST), () => {
    count.assign(int(wordAt(t.lists, at)));
    at.addAssign(1);
  });
  return { at, count };
}

/** The light index (an int node) at word `w` of a list. */
export function clusterIndexAt(t: ClusterNodes, w: N): N {
  return int(wordAt(t.lists, w));
}

/** Texel `e` (an int node) of the packed texture, its words as the floats they hold (a shadow record's). */
export function clusterTexel(t: ClusterNodes, e: N): N {
  return uintBitsToFloat(texelAt(t.lists, e));
}

/** Texel `k` of light record `index` (an int node), its words as the floats they hold. */
export function clusterLightTexel(t: ClusterNodes, index: N, k: number): N {
  return uintBitsToFloat(texelAt(t.lists, index.mul(CLUSTER_LIGHT_TEXELS).add(k)));
}
