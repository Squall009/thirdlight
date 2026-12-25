/**
 * The resident probe tiles on the GPU: one 3D texture all of them share
 * (probe-pack.ts lays it out) and the tables the shader finds a pixel's tile
 * with (probe-tables.ts).
 *
 * Incremental: a tile that arrives is uploaded into its own region (one
 * copy of its packed bytes; on WebGPU `queue.writeTexture`, on WebGL 2
 * `texSubImage3D`) and its row and places written, a tile that goes gives
 * them back, and nothing else is touched. The texture itself is allocated on
 * the GPU only (no CPU copy of it); when it has to grow, the old one is
 * copied into the new one on the GPU. Another renderer (the graphics device
 * was lost) has none of it: {@link ProbeTileStore.anew}, and every tile is
 * uploaded once more.
 */
import * as THREE from 'three/webgpu';
import type { ProbeGridRecord } from '@thirdlight/project-model';
import { grownArray, grownCapacity } from '@thirdlight/shared';

import type { ProbeIndex } from './probe-index';
import { copyTextureInto, freshTexture as fresh, uploadTextureRegion, type RegionTextureRenderer } from './region-texture';
import { ProbeAtlasLayout, probeFade, probeTableRow, PROBE_TEXEL_BYTES, type PackedProbeTile, type ProbePlace } from './probe-pack';
import { ProbeTables } from './probe-tables';

/** Largest edge of the packed probe texture (texels): WebGPU's default 3D texture limit (WebGL 2 desktop GPUs give at least as much). */
export const PROBE_PACK_MAX_EDGE = 2048;

/** A tile ready to go onto the GPU (probe-grids.ts loads them). */
export interface ProbeTileForGpu {
  /** The tile's resource key (its file and bake): the same key is the same probes. */
  readonly key: string;
  readonly sceneId: string;
  readonly grid: ProbeGridRecord;
  readonly packed: PackedProbeTile;
  /** Each probe's validity (PROBE_VALID, PROBE_MOVED or PROBE_FILLED), for the debug view. */
  readonly validity: Float32Array;
}

/** A tile on the GPU: its table row and its place in the texture. */
export interface ResidentProbeTile {
  readonly key: string;
  readonly sceneId: string;
  readonly grid: ProbeGridRecord;
  readonly validity: Float32Array;
  readonly row: number;
  readonly at: ProbePlace;
  /** A brick (`probe-bricks.ts`): found through the bricks' map, not the index. */
  readonly brick: boolean;
}

/** What a sync uploads with (three's WebGPU renderer, on either backend). */
export type ProbeUploadRenderer = RegionTextureRenderer;

function gpuOnlyTexture(width: number, height: number, depth: number): THREE.Data3DTexture {
  const tex = new THREE.Data3DTexture(null, width, height, depth);
  tex.format = THREE.RGBAFormat;
  tex.type = THREE.HalfFloatType;
  tex.minFilter = THREE.LinearFilter;
  tex.magFilter = THREE.LinearFilter;
  tex.wrapS = tex.wrapT = tex.wrapR = THREE.ClampToEdgeWrapping;
  tex.generateMipmaps = false;
  tex.unpackAlignment = 1;
  // Allocated on the GPU without data: the tiles are copied in.
  tex.source.dataReady = false;
  return fresh(tex);
}

function placeholderAtlas(): THREE.Data3DTexture {
  const tex = new THREE.Data3DTexture(new Uint16Array(4), 1, 1, 1);
  tex.format = THREE.RGBAFormat;
  tex.type = THREE.HalfFloatType;
  // Sampled as the atlases that replace it are: a draw that first bound this one keeps its sampler when the texture
  // node is given the real atlas (three's WebGPU renderer), and would read the probes unfiltered.
  tex.minFilter = THREE.LinearFilter;
  tex.magFilter = THREE.LinearFilter;
  tex.wrapS = tex.wrapT = tex.wrapR = THREE.ClampToEdgeWrapping;
  tex.unpackAlignment = 1;
  return fresh(tex);
}

export interface ProbeSyncResult {
  /** Tiles uploaded now, and their bytes; tiles that did not fit the texture within its budget. */
  readonly uploaded: number;
  readonly uploadedBytes: number;
  readonly unplaced: number;
  /** The texture was started again (a tile wider or deeper than its columns came): what else was on it is not any more. */
  readonly restarted: boolean;
}

/** A tile to place: what a table row and a place are made for. */
export type TileToPlace = Omit<ProbeTileForGpu, 'packed'> & { readonly packed: Pick<PackedProbeTile, 'nx' | 'ny' | 'depth'>; readonly brick?: boolean };

export class ProbeTileStore {
  atlas: THREE.Data3DTexture = placeholderAtlas();
  readonly tables = new ProbeTables();
  /** Per row, its tile's box, for the CPU's pick of an object's tile (the bricks are picked by the pixels). */
  boxes = new Float32Array(256 * 6);
  unplaced = 0;
  /** Counts what makes lit objects take the textures or their own tile again: the light rebinds them when it changes. */
  revision = 0;
  /** Counts the changes of which tiles are resident. */
  changes = 0;
  /** Counts the changes of what single probes of resident tiles are (light reaches live ones one by one; the debug view shows it). */
  validityVersion = 0;
  private layout: ProbeAtlasLayout | null = null;
  private readonly resident = new Map<string, ResidentProbeTile>();
  /** The resident tiles in table order (null: to be listed again). */
  private listed: readonly ResidentProbeTile[] | null = [];
  /** Textures replaced, disposed once no frame can still bind them. */
  private retired: { texture: THREE.Texture; frames: number }[] = [];

  /** Tiles on the GPU. */
  get count(): number {
    return this.resident.size;
  }

  /** The resident tiles, in table order (scene, then the record's order; bricks as they came). */
  get tiles(): readonly ResidentProbeTile[] {
    return (this.listed ??= [...this.resident.values()]);
  }

  /** The index of the tiles that are not bricks. */
  get indexOf(): ProbeIndex {
    return this.tables.index;
  }

  /** The textures' bytes on the GPU. */
  get gpuBytes(): number {
    return (this.layout?.bytes() ?? 0) + this.tables.bytes;
  }

  /**
   * Hold `ready` (in table order) on the GPU and let go of every resident
   * tile not in `keep` (tiles still wanted stay while their replacement
   * loads). Uploads only what arrived. `shape`: the widest and deepest tile
   * that may come (the followed scenes' tiles), so a later one does not start
   * the texture again.
   */
  sync(ready: readonly ProbeTileForGpu[], keep: ReadonlySet<string>, renderer: ProbeUploadRenderer, budget: number, shape?: { columnWidth: number; depth: number }, maxEdge = PROBE_PACK_MAX_EDGE): ProbeSyncResult {
    const before = this.changes;
    for (const [key, t] of this.resident) if (!keep.has(key)) this.drop(t);
    // Columns as wide as the widest tile and as deep as the deepest; a wider or deeper one starts the texture again.
    let { columnWidth, depth } = shape ?? { columnWidth: 1, depth: 1 };
    for (const t of ready) {
      columnWidth = Math.max(columnWidth, t.packed.nx);
      depth = Math.max(depth, t.packed.depth);
    }
    const restarted = this.open(columnWidth, depth, maxEdge);
    let uploaded = 0;
    let uploadedBytes = 0;
    let unplaced = 0;
    for (const t of ready) {
      if (this.resident.has(t.key)) continue;
      const placed = this.place(t, renderer, budget);
      if (placed === null) {
        unplaced++;
        continue;
      }
      this.write(renderer, placed.at, t.packed);
      uploaded++;
      uploadedBytes += t.packed.data.byteLength;
    }
    this.unplaced = unplaced;
    if (this.changes !== before) this.relist(ready);
    if (this.resident.size === 0) this.close();
    this.flush(renderer);
    return { uploaded, uploadedBytes, unplaced, restarted };
  }

  /** Columns for tiles this wide and deep; where they are narrower than that every tile goes, and the texture is started again (true). */
  open(columnWidth: number, depth: number, maxEdge = PROBE_PACK_MAX_EDGE): boolean {
    const { layout } = this;
    if (layout !== null && columnWidth <= layout.columnWidth && depth <= layout.depth) return false;
    for (const t of this.resident.values()) this.drop(t);
    this.close();
    this.layout = new ProbeAtlasLayout(Math.max(columnWidth, layout?.columnWidth ?? 1), Math.max(depth, layout?.depth ?? 1), maxEdge);
    return true;
  }

  /** How large (m) the coarsest bricks to come are. */
  setCoarsest(side: number): void {
    this.tables.setCoarsest(side, this.tiles.filter((t) => t.brick));
  }

  /** Another renderer draws from now on, which has nothing of this: every tile goes, and the tables are sent whole. */
  anew(): void {
    for (const t of this.resident.values()) this.drop(t);
    this.relist([]);
    this.close();
    this.tables.anew();
  }

  /** Nothing is resident: the texture is given back ({@link open} begins another). */
  close(): void {
    if ((this.layout?.cols ?? 0) > 0) {
      this.retire(this.atlas);
      this.atlas = placeholderAtlas();
      this.revision++;
    }
    this.layout = null;
  }

  /** A place and a row for `t` (null: it does not fit the texture within `budget`); its probes are to be written there. */
  place(t: TileToPlace, renderer: ProbeUploadRenderer, budget: number): ResidentProbeTile | null {
    const layout = this.layout!;
    const { ny } = t.packed;
    let at = layout.place(ny);
    if (at === null && this.grow(ny, renderer, budget)) at = layout.place(ny);
    if (at === null) return null;
    const brick = t.brick === true;
    const row = this.tables.takeRow(probeTableRow(t.grid, at));
    if (brick) this.tables.putBrick(t.grid, row);
    else this.revision++;
    if (this.boxes.length < (row + 1) * 6) this.boxes = grownArray(this.boxes, grownCapacity(this.boxes.length, (row + 1) * 6));
    this.boxes.set(t.grid.min, row * 6);
    this.boxes.set(t.grid.max, row * 6 + 3);
    const placed: ResidentProbeTile = { key: t.key, sceneId: t.sceneId, grid: t.grid, validity: t.validity, row, at, brick };
    this.resident.set(t.key, placed);
    this.listed = null;
    this.changes++;
    return placed;
  }

  /** `t` is not drawn from here on: its place and row are another's. */
  drop(t: ResidentProbeTile): void {
    this.layout!.release(t.at, t.grid.resolution[1]);
    if (t.brick) this.tables.takeBrick(t.grid);
    else this.revision++;
    this.tables.giveRow(t.row);
    this.resident.delete(t.key);
    this.listed = null;
    this.changes++;
  }

  /** Room for `count` tiles of `ny` rows more, made at once: they come a few a frame, and each growth copies the texture. */
  reserve(count: number, ny: number, renderer: ProbeUploadRenderer, budget: number): void {
    const layout = this.layout!;
    this.tables.reserveRows(this.resident.size + count);
    const before = { cols: layout.cols, height: layout.height };
    while (layout.room(ny) < count && layout.grow(ny, budget));
    this.resized(before, renderer);
  }

  private grow(ny: number, renderer: ProbeUploadRenderer, budget: number): boolean {
    const layout = this.layout!;
    const before = { cols: layout.cols, height: layout.height };
    if (!layout.grow(ny, budget)) return false;
    this.resized(before, renderer);
    return true;
  }

  /** The texture at the layout's size now, the old one's contents copied in on the GPU. */
  private resized(before: { cols: number; height: number }, renderer: ProbeUploadRenderer): void {
    const layout = this.layout!;
    if (layout.cols === before.cols && layout.height === before.height) return;
    const next = gpuOnlyTexture(layout.width, layout.height, layout.depth);
    copyTextureInto(renderer, this.atlas, next, { width: before.cols * layout.columnWidth, height: before.height, depth: layout.depth });
    this.retire(this.atlas);
    this.atlas = next;
    this.revision++;
  }

  /** A tile's probes (or those of tiles one below the other, as one) into its place. */
  write(renderer: ProbeUploadRenderer, at: ProbePlace, tile: PackedProbeTile): void {
    uploadTextureRegion(renderer, this.atlas, tile.data, { x: at.x, y: at.y, z: 0, width: tile.nx, height: tile.ny, depth: tile.depth }, PROBE_TEXEL_BYTES);
  }

  /** The tiles in table order: `order`'s, then those no longer in it (kept while their replacement loads). The index is made for it. */
  private relist(order: readonly ProbeTileForGpu[]): void {
    const listed = new Set<ResidentProbeTile>();
    for (const t of order) {
      const r = this.resident.get(t.key);
      if (r !== undefined) listed.add(r);
    }
    for (const t of this.resident.values()) listed.add(t);
    this.listed = [...listed];
    this.tables.setIndex(this.listed.filter((t) => !t.brick).map((t) => ({ row: t.row, min: t.grid.min, max: t.grid.max, fade: probeFade(t.grid) })));
  }

  /** What changed in the tables goes to the GPU (after a frame's changes, before anything is drawn with them). */
  flush(renderer: ProbeUploadRenderer): void {
    const was = this.tables.flush(renderer);
    if (was === null) return;
    this.retire(was);
    this.revision++;
  }

  private retire(texture: THREE.Texture): void {
    this.retired.push({ texture, frames: 2 });
  }

  /** A frame was drawn: let go of textures no frame binds any more. */
  frameDrawn(): void {
    if (this.retired.length === 0) return;
    for (const r of this.retired) if (--r.frames <= 0) r.texture.dispose();
    this.retired = this.retired.filter((r) => r.frames > 0);
  }

  dispose(): void {
    for (const r of this.retired) r.texture.dispose();
    this.retired = [];
    this.atlas.dispose();
    this.tables.dispose();
  }
}
