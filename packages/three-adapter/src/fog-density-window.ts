/**
 * Fog's density window: a 3D texture of the gas round the camera, two bytes a
 * texel (`rg8unorm`: the density 0 … 1 over the full density, and a material
 * slot, 0 for no gas, read nearest), filled from the resident chunks' gas
 * parts (their per-cell densities, `@thirdlight/voxel` gas-window.ts) as
 * chunks arrive, change and leave. What the fog's march reads.
 *
 * - **Placement** is the shared camera window's (camera-window.ts, a box with
 *   `layers`): its origin snapped to whole steps of texels round the eye, in
 *   the view's grid cells, so a texel always holds the same cells. Its
 *   height is not the eye's alone: it follows the eye only as far as the gas
 *   under the window's square lets it (the gas chunks' span, a step past it
 *   each way), so an eye high over a bank (an editor camera, a cliff) still
 *   holds the bank, and an eye inside a bank taller than the window holds
 *   the part round it.
 * - **Toroidal**: a world texel t lies at t mod n in the texture on each
 *   axis, so when the window moves only the slabs it entered are read and
 *   sent (none of the rest is copied); the texture wraps (repeat), so a
 *   filtered read across the seam reads its true neighbour. Shaders take a
 *   point's texel through {@link FogDensityWindow.box} and
 *   {@link FogDensityWindow.phase}; {@link fogWindowTexel} is the CPU form.
 * - **Uploads** go through region-texture.ts, the box a change touched and
 *   never the whole texture: a chunk's box when its gas changed, a slab when
 *   the window moved, and zeros through the whole only when it jumped further
 *   than its own size.
 * - **Slots**: a gas material gets a slot (1 … 255) the first time the window
 *   meets it; {@link FogDensityWindow.slotMaterials} names each slot's
 *   material id, which indexes the surface's material table (`gasLook`,
 *   `gasLight`). When the byte's slots are all given and a new gas comes,
 *   the slots of gases no chunk the window knows holds any more are freed
 *   (`slotsFreed`) and every known chunk is read again, so a window that
 *   meets gases a few at a time never runs out; only more than a byte's gases
 *   held at once draws the rest as its last slot (`slotOverflow`).
 * - **Structure grids**: a texel whose middle lies in a grid's box (its
 *   structure's cells, in the grid's frame; the lowest id where boxes
 *   overlap) holds that grid's gas, resampled by the frame
 *   (`@thirdlight/voxel` gas-window-grid.ts), and none of the world's: a
 *   house's fog is its own. A grid's gas arriving, changing or leaving, or
 *   its place or box changing, reads only the texels round its box (the old
 *   box's too); a world chunk's read gives the grids' texels in it their
 *   grids' gas again.
 * - **Cost**: a chunk's box is read within the frame arbiter's `fogWindow`
 *   slice (at least one a frame); the slabs of a move are read whole on the
 *   frame it moves. Nothing is made for a world that never held gas: the view
 *   makes the window with its first gas part, and lets it go when its last
 *   gas chunk leaves.
 */
import * as THREE from 'three/webgpu';
import * as TSLTyped from 'three/tsl';
import { frameArbiter, residentBytes } from '@thirdlight/shared';
import { fillGasWindowBox, GAS_WINDOW_SLOTS, GAS_WINDOW_TEXEL_BYTES, gasBoxMeet, gasChunkBox, gasRun, gasWindowBoxTexels, GasWindowScratch, gridGasCells, gridWindowBox, overlayGridGas, VOXEL_SIZE_M, type CellBox, type GasPart, type GasWindowBox, type GasWindowChunk, type GasWindowGrid, type GridFrame, type GridGasCells } from '@thirdlight/voxel';

import { CameraWindow } from './camera-window';
import type { N } from './effects-tsl';
import { AIR_BLOCK_TEXELS, AIR_CELL_TEXELS, emptyAirTexture, FogEmptyAir } from './fog-empty-air';
import { freshTexture, uploadTextureRegion, type RegionTextureRenderer } from './region-texture';

const TSL: N = TSLTyped;

/** Texels the window's origin moves by at a time on each axis: a slab a move, not a texel. */
export const FOG_WINDOW_STEP_TEXELS = 4;

/** The window's shape: a texel's size and its texels (x, y, z; x and z equal: the camera window is square). */
export interface FogWindowShape {
  readonly windowCellM: number;
  readonly windowCells: readonly [number, number, number];
}

/**
 * A structure grid standing in the window's world: its id, its frame (the window's cells' metres to its own), its
 * structure's box (its cells, inclusive), its chunks' gas parts and the chunks holding gas.
 */
export interface FogWindowGrid {
  readonly id: number;
  readonly frame: GridFrame;
  readonly box: CellBox;
  part(cx: number, cy: number, cz: number): GasPart | null;
  gasChunks(): Iterable<readonly [number, number, number]>;
}

/**
 * Where the window reads a chunk's gas part now (null: none), the view's chunk edge (cells), the structure grids standing
 * in it (absent: none), and whether a gas is so thin that a ray may take longer steps through it (absent: none is).
 */
export interface FogWindowSource {
  readonly chunkEdge: number;
  part(cx: number, cy: number, cz: number): GasPart | null;
  grids?(): readonly FogWindowGrid[];
  thin?(material: number): boolean;
}

/** What the window has done (counts; a test's and a page diagnostic's read). */
export interface FogWindowStats {
  /** Boxes sent to the GPU (each split where the texture wraps), texels and bytes in them. */
  regions: number;
  texels: number;
  bytes: number;
  /** Chunk boxes read, slabs read on a move, whole clears. */
  chunkReads: number;
  slabs: number;
  clears: number;
  /** Texels a gas past the slots' byte was drawn as the last slot in. */
  slotOverflow: number;
  /** Slots freed because no chunk the window knows held their gas any more. */
  slotsFreed: number;
  /** Grid boxes read (a grid's gas, place or box changed), and the texels the grids took in every read. */
  gridReads: number;
  gridTexels: number;
}

/** What an upload calls (three's renderer; a test's recorder). */
export type FogWindowRenderer = RegionTextureRenderer;

const ORIGIN = new THREE.Vector3();
const FAR_CORNER = new THREE.Vector3();
const WHOLE = new THREE.Box3();

const mod = (a: number, n: number): number => ((a % n) + n) % n;
const chunkKey = (cx: number, cy: number, cz: number): string => `${cx},${cy},${cz}`;

/**
 * The texel of the texture a point at `p` (view-root local metres) reads: its texel in the window (null outside) and
 * where that texel lies in the toroidal texture. `boxMin` and `phase` are the window's uniforms' values.
 */
export function fogWindowTexel(p: readonly number[], boxMin: readonly number[], phase: readonly number[], texelM: number, size: readonly number[]): { readonly window: [number, number, number]; readonly texture: [number, number, number] } | null {
  const w = [0, 1, 2].map((a) => Math.floor((p[a]! - boxMin[a]!) / texelM)) as [number, number, number];
  if (w.some((t, a) => t < 0 || t >= size[a]!)) return null;
  return { window: w, texture: w.map((t, a) => (t + phase[a]!) % size[a]!) as [number, number, number] };
}

export class FogDensityWindow {
  /** Cells a texel a side (1: 0.5 m, 2: 1 m, the mean of 2 × 2 × 2 cells). */
  readonly k: number;
  /** Texels (x, y, z). */
  readonly size: readonly [number, number, number];
  /** Metres a texel spans. */
  readonly texelM: number;
  /** The placement: in the view's grid cells (its cell `k` cells), a box `size[1]` texels up. */
  readonly place: CameraWindow;
  /** The texture (null until the first upload). */
  texture: THREE.Data3DTexture | null = null;
  /** Where the window holds no gas, and its texture (null: a window or chunks not whole blocks, or no upload yet): what the march steps over. */
  readonly air: FogEmptyAir | null;
  airTexture: THREE.Data3DTexture | null = null;
  /** Slot → gas material id (0: no gas). */
  readonly slotMaterials = new Uint16Array(GAS_WINDOW_SLOTS + 1);
  /** Bumped when a slot is given (a reader of {@link slotMaterials} uploads it again). */
  slotsVersion = 0;
  /** For shaders: the window's first corner in view-root local metres (x, y, z), w 1 when it holds gas to read. */
  readonly box: N = TSL.uniform(new THREE.Vector4()).setGroup(TSL.renderGroup);
  /** For shaders: where the first corner lies in the texture (texels x, y, z), w metres a texel. */
  readonly phase: N = TSL.uniform(new THREE.Vector4()).setGroup(TSL.renderGroup);
  /** The chunks holding gas met with the window, in view-root local metres (lo = hi: none): where a march may find gas. */
  private bounds: { lo: [number, number, number]; hi: [number, number, number] } = { lo: [0, 0, 0], hi: [0, 0, 0] };
  /** The eye of the last frame in view-root local metres (a page diagnostic's read: where the window was placed from). */
  readonly eyeM: [number, number, number] = [0, 0, 0];
  readonly stats: FogWindowStats = { regions: 0, texels: 0, bytes: 0, chunkReads: 0, slabs: 0, clears: 0, slotOverflow: 0, slotsFreed: 0, gridReads: 0, gridTexels: 0 };
  /** Chunks holding gas the window knows of (inside it or not), and chunks to read again. */
  private readonly chunks = new Map<string, readonly [number, number, number]>();
  private readonly dirty = new Map<string, readonly [number, number, number]>();
  private readonly slots = new Map<number, number>();
  /** By slot: 1 for a gas a ray needs short steps through ({@link FogWindowSource.thin}), as the empty air has noted it. */
  private readonly shortSlots = new Uint8Array(GAS_WINDOW_SLOTS + 1);
  private readonly scratch = new GasWindowScratch();
  /** Grids whose gas, place or box changed (their boxes read at the next frame), each grid's texels as last read, and its gas cells (made again when it changes). */
  private readonly gridsDue = new Set<number>();
  private readonly gridBoxes = new Map<number, GasWindowBox>();
  private readonly gridCells = new Map<number, GridGasCells>();
  private out = new Uint8Array(0);
  private sub = new Uint8Array(0);
  /** A whole clear is due before anything else is sent (the window jumped, or the texture already holds texels). */
  private clearDue = false;
  private written = false;
  private readonly unregister: () => void;

  constructor(
    shape: FogWindowShape,
    private readonly source: FogWindowSource,
  ) {
    const [x, y, z] = shape.windowCells;
    if (x !== z) throw new RangeError(`fog window: ${x} × ${z} texels across is not square`);
    this.k = Math.round(shape.windowCellM / VOXEL_SIZE_M);
    if (this.k < 1 || Math.abs(this.k * VOXEL_SIZE_M - shape.windowCellM) > 1e-9 || source.chunkEdge % this.k !== 0) throw new RangeError(`fog window: a ${shape.windowCellM} m texel is not whole cells dividing a chunk`);
    this.size = [x, y, z];
    this.texelM = shape.windowCellM;
    this.place = new CameraWindow({ texels: x, cellM: this.k, stepCells: FOG_WINDOW_STEP_TEXELS, layers: y });
    this.air = this.size.every((n) => n % AIR_BLOCK_TEXELS === 0) && (source.chunkEdge / this.k) % AIR_CELL_TEXELS === 0 ? new FogEmptyAir(this.size) : null;
    this.unregister = residentBytes.register('fogWindow', () => this.bytes());
  }

  /** Whether the window was made for this shape. */
  fits(shape: FogWindowShape): boolean {
    return shape.windowCellM === this.texelM && shape.windowCells[0] === this.size[0] && shape.windowCells[1] === this.size[1] && shape.windowCells[2] === this.size[2];
  }

  /** Hold what `from` (of this shape, over the same chunks) holds, where it lies: pictures that went off from the rest have this one from now on. */
  startFrom(renderer: FogWindowRenderer, from: FogDensityWindow): void {
    this.place.startFrom(from.place);
    for (const [mine, theirs] of [[this.chunks, from.chunks], [this.dirty, from.dirty], [this.slots, from.slots], [this.gridBoxes, from.gridBoxes], [this.gridCells, from.gridCells]] as unknown as [Map<unknown, unknown>, Map<unknown, unknown>][]) {
      mine.clear();
      for (const [key, held] of theirs) mine.set(key, held);
    }
    this.gridsDue.clear();
    for (const id of from.gridsDue) this.gridsDue.add(id);
    this.slotMaterials.set(from.slotMaterials);
    this.shortSlots.set(from.shortSlots);
    if (from.air !== null) this.air?.startFrom(from.air);
    this.slotsVersion++;
    if (from.texture === null) {
      this.clearDue = this.written;
      return;
    }
    // (Both lie at the same place, so a texel of the one is the same texel of the other.)
    this.clearDue = from.clearDue;
    this.written = from.written;
    this.texture ??= makeTexture(this.size);
    renderer.copyTextureToTexture(from.texture, this.texture, WHOLE.set(ORIGIN, FAR_CORNER.set(...this.size)), ORIGIN);
  }

  /** GPU bytes held (0 before the first upload). */
  bytes(): number {
    return this.texture === null ? 0 : this.size[0] * this.size[1] * this.size[2] * GAS_WINDOW_TEXEL_BYTES + (this.airTexture === null ? 0 : this.air!.far.length);
  }

  /** Whether no chunk holds gas and none is to be read, and no grid holds gas: the window can go. */
  get empty(): boolean {
    return this.chunks.size === 0 && this.dirty.size === 0 && this.gridsDue.size === 0 && !this.gridGas();
  }

  /** Whether a grid standing in the window's world holds gas. */
  private gridGas(): boolean {
    return (this.source.grids?.() ?? []).some(holdsGas);
  }

  /** A grid's gas arrived, changed or left, or its place or box changed: its boxes (as last read and as it stands) are read again ({@link frame}). */
  touchGrid(id: number): void {
    this.gridsDue.add(id);
    this.gridCells.delete(id);
  }

  /** Chunks holding gas the window knows of. */
  get gasChunks(): number {
    return this.chunks.size;
  }

  /** Every chunk the window knows of: holding gas, or due to be read. */
  *known(): IterableIterator<readonly [number, number, number]> {
    yield* this.chunks.values();
    for (const [key, c] of this.dirty) if (!this.chunks.has(key)) yield c;
  }

  /** A chunk's gas changed, arrived or left: its part is read again ({@link frame}). */
  touch(cx: number, cy: number, cz: number): void {
    this.dirty.set(chunkKey(cx, cy, cz), [cx, cy, cz]);
  }

  /** The window's box now (absolute texels; empty before the first frame). */
  windowBox(): GasWindowBox {
    if (Number.isNaN(this.place.originX)) return { lo: [0, 0, 0], hi: [0, 0, 0] };
    const lo = [this.place.originX / this.k, this.place.originY / this.k, this.place.originZ / this.k] as const;
    return { lo, hi: [lo[0] + this.size[0], lo[1] + this.size[1], lo[2] + this.size[2]] };
  }

  /**
   * A frame: follow the eye (`eye`, the view's grid cells), read the slabs a move entered, then the chunks touched
   * within the `fogWindow` slice (`now`: a clock, ms; absent: every one). `origin`: the view's floating origin (cells),
   * for the uniforms. Nothing is done without a renderer (the chunks stay due).
   */
  frame(renderer: FogWindowRenderer | null, eye: readonly number[], origin: readonly number[], now?: () => number): void {
    if (renderer === null) return;
    this.lookAtGases();
    const moved = this.place.follow(eye[0]!, eye[2]!, this.heightFor(eye));
    if (this.texture === null) this.texture = makeTexture(this.size);
    const box = this.windowBox();
    if (moved) {
      const m = [this.place.moved[0], this.place.movedY, this.place.moved[1]];
      if (m.some((v, a) => Math.abs(v) >= this.size[a]!)) {
        // A jump past the window's size: everything in it is new.
        if (this.written) this.clearDue = true;
        this.readAllAgain();
      } else for (const slab of enteredSlabs(box, m)) this.readSlab(renderer, slab);
    }
    if (this.clearDue) this.clear(renderer);
    const t0 = now?.() ?? 0;
    const slice = now === undefined ? Infinity : this.dirty.size === 0 ? 0 : frameArbiter.grant('fogWindow');
    if (slice > 0) {
      for (const [key, c] of this.dirty) {
        this.dirty.delete(key);
        this.readChunk(renderer, box, c);
        if (now !== undefined && now() - t0 >= slice) break;
      }
      if (now !== undefined) frameArbiter.took('fogWindow', now() - t0);
    }
    this.readGrids(renderer, box);
    this.sendAir(renderer);
    this.bounds = this.gasMeet(box, origin);
    for (let a = 0; a < 3; a++) this.eyeM[a] = (eye[a]! - origin[a]!) * VOXEL_SIZE_M;
    const b = this.box.value as THREE.Vector4;
    b.set((box.lo[0] * this.k - origin[0]!) * VOXEL_SIZE_M, (box.lo[1] * this.k - origin[1]!) * VOXEL_SIZE_M, (box.lo[2] * this.k - origin[2]!) * VOXEL_SIZE_M, this.chunks.size > 0 || this.gridGas() ? 1 : 0);
    (this.phase.value as THREE.Vector4).set(mod(box.lo[0], this.size[0]), mod(box.lo[1], this.size[1]), mod(box.lo[2], this.size[2]), this.texelM);
  }

  /**
   * The height (cells) the window centres on for an eye at `eye`: the eye's, held within the span of the gas chunks
   * under the window's square (a step past it each way, so neither the snap nor the edge fade cuts the gas). A span
   * the window's height holds is held whole; a taller one, the part nearest the eye. No gas known: the eye's.
   */
  private heightFor(eye: readonly number[]): number {
    const [x0, z0] = this.place.originFor(eye[0]!, eye[2]!);
    const side = this.place.side;
    const e = this.source.chunkEdge;
    let lo = Infinity;
    let hi = -Infinity;
    const meet = (c: readonly [number, number, number]): void => {
      if ((c[0] + 1) * e <= x0 || c[0] * e >= x0 + side || (c[2] + 1) * e <= z0 || c[2] * e >= z0 + side) return;
      lo = Math.min(lo, c[1] * e);
      hi = Math.max(hi, (c[1] + 1) * e);
    };
    for (const c of this.chunks.values()) meet(c);
    for (const [key, c] of this.dirty) {
      if (this.chunks.has(key)) continue;
      const part = this.source.part(c[0], c[1], c[2]);
      if (part !== null && part.runCount > 0) meet(c);
    }
    for (const g of this.gasGridBoxes()) {
      if (g.hi[0] * this.k <= x0 || g.lo[0] * this.k >= x0 + side || g.hi[2] * this.k <= z0 || g.lo[2] * this.k >= z0 + side) continue;
      lo = Math.min(lo, g.lo[1] * this.k);
      hi = Math.max(hi, g.hi[1] * this.k);
    }
    if (!(lo < hi)) return eye[1]!;
    const pad = FOG_WINDOW_STEP_TEXELS * this.k;
    const half = (this.size[1] * this.k) / 2;
    const a = hi + pad - half;
    const b = lo - pad + half;
    return Math.min(Math.max(eye[1]!, Math.min(a, b)), Math.max(a, b));
  }

  /** Where the gas the window holds may be ({@link frame}'s; view-root local metres; lo = hi: none). */
  gasBounds(): { readonly lo: readonly [number, number, number]; readonly hi: readonly [number, number, number] } {
    return this.bounds;
  }

  /** The chunks holding gas, each met with the window's `box`, as one box in view-root local metres. */
  private gasMeet(box: GasWindowBox, origin: readonly number[]): { lo: [number, number, number]; hi: [number, number, number] } {
    const lo = [Infinity, Infinity, Infinity];
    const hi = [-Infinity, -Infinity, -Infinity];
    const boxes = [...[...this.chunks.values()].map((c) => gasChunkBox(c[0], c[1], c[2], this.source.chunkEdge, this.k)), ...this.gasGridBoxes()];
    for (const at of boxes) {
      const m = gasBoxMeet(at, box);
      if (gasWindowBoxTexels(m) === 0) continue;
      for (let a = 0; a < 3; a++) {
        lo[a] = Math.min(lo[a]!, m.lo[a]!);
        hi[a] = Math.max(hi[a]!, m.hi[a]!);
      }
    }
    if (!(lo[0]! < hi[0]!)) return { lo: [0, 0, 0], hi: [0, 0, 0] };
    const metres = (t: number, a: number): number => (t * this.k - origin[a]!) * VOXEL_SIZE_M;
    return { lo: [metres(lo[0]!, 0), metres(lo[1]!, 1), metres(lo[2]!, 2)], hi: [metres(hi[0]!, 0), metres(hi[1]!, 1), metres(hi[2]!, 2)] };
  }

  /** A gas material's slot (given the first time; all given: those of gases no known chunk holds freed; past the byte, the last slot). */
  private readonly slotOf = (material: number): number => {
    const s = this.slots.get(material);
    if (s !== undefined) return s;
    if (this.slots.size >= GAS_WINDOW_SLOTS) this.freeSlots();
    if (this.slots.size >= GAS_WINDOW_SLOTS) {
      this.stats.slotOverflow++;
      return GAS_WINDOW_SLOTS;
    }
    let slot = 1;
    while (this.slotMaterials[slot] !== 0) slot++;
    this.slots.set(material, slot);
    this.slotMaterials[slot] = material;
    this.shortSlots[slot] = this.needsShort(material);
    this.slotsVersion++;
    return slot;
  };

  private needsShort(material: number): 0 | 1 {
    return this.source.thin?.(material) === true ? 0 : 1;
  }

  /** A gas's look may have changed: where it now needs short steps and did not (or the other way) the empty air is noted anew. */
  private lookAtGases(): void {
    let other = false;
    for (const [material, slot] of this.slots) {
      const short = this.needsShort(material);
      if (this.shortSlots[slot] === short) continue;
      this.shortSlots[slot] = short;
      other = true;
    }
    if (other) this.readAllAgain();
  }

  /** Every known chunk and grid is due to be read. */
  private readAllAgain(): void {
    for (const [key, c] of this.chunks) this.dirty.set(key, c);
    for (const g of this.source.grids?.() ?? []) this.gridsDue.add(g.id);
  }

  /**
   * Frees the slots of gases no chunk the window knows holds now, and has every known chunk read again: a texel sent
   * before with a freed slot (a chunk whose gas changed and is not read yet) is written again before the slot is
   * seen as another gas for long.
   */
  private freeSlots(): void {
    const held = new Set<number>();
    for (const c of this.known()) {
      const part = this.source.part(c[0], c[1], c[2]);
      for (let k = 0; k < (part?.runCount ?? 0); k++) held.add(gasRun(part!, k).material);
    }
    for (const g of this.source.grids?.() ?? [])
      for (const c of g.gasChunks()) {
        const part = g.part(c[0], c[1], c[2]);
        for (let k = 0; k < (part?.runCount ?? 0); k++) held.add(gasRun(part!, k).material);
      }
    let freed = 0;
    for (const [material, slot] of this.slots) {
      if (held.has(material)) continue;
      this.slots.delete(material);
      this.slotMaterials[slot] = 0;
      freed++;
    }
    if (freed === 0) return;
    this.stats.slotsFreed += freed;
    this.slotsVersion++;
    this.readAllAgain();
  }

  private readChunk(renderer: FogWindowRenderer, box: GasWindowBox, c: readonly [number, number, number]): void {
    const part = this.source.part(c[0], c[1], c[2]);
    const key = chunkKey(c[0], c[1], c[2]);
    if (part !== null && part.runCount > 0) this.chunks.set(key, c);
    else this.chunks.delete(key);
    const meet = gasBoxMeet(gasChunkBox(c[0], c[1], c[2], this.source.chunkEdge, this.k), box);
    if (gasWindowBoxTexels(meet) === 0) return;
    this.stats.chunkReads++;
    this.fillAndSend(renderer, meet, part !== null && part.runCount > 0 ? [{ cx: c[0], cy: c[1], cz: c[2], part }] : []);
  }

  private readSlab(renderer: FogWindowRenderer, slab: GasWindowBox): void {
    this.stats.slabs++;
    const edge = this.source.chunkEdge;
    const inside: GasWindowChunk[] = [];
    for (const [, c] of this.chunks) {
      if (gasWindowBoxTexels(gasBoxMeet(gasChunkBox(c[0], c[1], c[2], edge, this.k), slab)) === 0) continue;
      const part = this.source.part(c[0], c[1], c[2]);
      if (part !== null && part.runCount > 0) inside.push({ cx: c[0], cy: c[1], cz: c[2], part });
    }
    this.fillAndSend(renderer, slab, inside);
  }

  /** Fills a box (inside the window) from `chunks` and sends it, split where the texture wraps. */
  private fillAndSend(renderer: FogWindowRenderer, b: GasWindowBox, chunks: GasWindowChunk[]): void {
    const texels = gasWindowBoxTexels(b);
    if (this.out.length < texels * GAS_WINDOW_TEXEL_BYTES) this.out = new Uint8Array(texels * GAS_WINDOW_TEXEL_BYTES);
    fillGasWindowBox(this.out, b, this.k, this.source.chunkEdge, chunks, this.slotOf, this.scratch);
    this.stats.gridTexels += overlayGridGas(this.out, b, this.k, VOXEL_SIZE_M, this.windowGrids(b), this.slotOf);
    this.air?.filled(this.out, b, this.shortSlots);
    const w = b.hi[0] - b.lo[0];
    const h = b.hi[1] - b.lo[1];
    const segs = [0, 1, 2].map((a) => wrapSegments(b.lo[a]!, b.hi[a]!, this.size[a]!));
    for (const sx of segs[0]!) for (const sy of segs[1]!) for (const sz of segs[2]!) {
      const whole = sx.len === w && sy.len === h && sz.len === b.hi[2] - b.lo[2];
      let data: Uint8Array;
      if (whole) data = this.out.subarray(0, texels * GAS_WINDOW_TEXEL_BYTES);
      else {
        const n = sx.len * sy.len * sz.len * GAS_WINDOW_TEXEL_BYTES;
        if (this.sub.length < n) this.sub = new Uint8Array(n);
        data = this.sub.subarray(0, n);
        const row = sx.len * GAS_WINDOW_TEXEL_BYTES;
        for (let z = 0; z < sz.len; z++) for (let y = 0; y < sy.len; y++) {
          const from = (sx.from + w * (sy.from + y + h * (sz.from + z))) * GAS_WINDOW_TEXEL_BYTES;
          data.set(this.out.subarray(from, from + row), (y + sy.len * z) * row);
        }
      }
      this.send(renderer, data, { x: sx.at, y: sy.at, z: sz.at, width: sx.len, height: sy.len, depth: sz.len });
    }
  }

  private send(renderer: FogWindowRenderer, data: Uint8Array, at: { x: number; y: number; z: number; width: number; height: number; depth: number }): void {
    const n = uploadTextureRegion(renderer, this.texture!, data, at, GAS_WINDOW_TEXEL_BYTES);
    this.stats.regions++;
    this.stats.texels += at.width * at.height * at.depth;
    this.stats.bytes += n;
    this.written = true;
  }

  /** Where there is no gas now, whole, when that is another than was sent. */
  private sendAir(renderer: FogWindowRenderer): void {
    if (this.air === null || !this.air.settle()) return;
    const [width, height, depth] = this.air.blocks;
    this.airTexture ??= emptyAirTexture(this.air.blocks);
    uploadTextureRegion(renderer, this.airTexture, this.air.far, { x: 0, y: 0, z: 0, width, height, depth }, 1);
  }

  /** Zeros through the whole texture, a layer of z at a time. */
  private clear(renderer: FogWindowRenderer): void {
    this.clearDue = false;
    this.air?.clear();
    this.stats.clears++;
    const [x, y, z] = this.size;
    const layer = new Uint8Array(x * y * GAS_WINDOW_TEXEL_BYTES);
    for (let k = 0; k < z; k++) this.send(renderer, layer, { x: 0, y: 0, z: k, width: x, height: y, depth: 1 });
  }

  /** The texels a grid's box may reach where it stands now. */
  private gridBox(g: FogWindowGrid): GasWindowBox {
    return gridWindowBox(g.box, g.frame, this.k, VOXEL_SIZE_M);
  }

  /** The texel boxes of the grids holding gas (where a march may find theirs). */
  private gasGridBoxes(): GasWindowBox[] {
    const out: GasWindowBox[] = [];
    for (const g of this.source.grids?.() ?? []) if (holdsGas(g)) out.push(this.gridBox(g));
    return out;
  }

  /** The grids whose boxes meet window box `b`, each with its gas cells (made once, until it changes). */
  private windowGrids(b: GasWindowBox): GasWindowGrid[] {
    const out: GasWindowGrid[] = [];
    for (const g of this.source.grids?.() ?? []) {
      if (gasWindowBoxTexels(gasBoxMeet(this.gridBox(g), b)) === 0) continue;
      let cells = this.gridCells.get(g.id);
      if (cells === undefined) {
        const parts: GasWindowChunk[] = [];
        for (const c of g.gasChunks()) {
          const part = g.part(c[0], c[1], c[2]);
          if (part !== null && part.runCount > 0) parts.push({ cx: c[0], cy: c[1], cz: c[2], part });
        }
        cells = gridGasCells(g.box, this.source.chunkEdge, parts);
        this.gridCells.set(g.id, cells);
      }
      out.push({ frame: g.frame, box: g.box, cells });
    }
    return out;
  }

  /** Reads the boxes of the grids due (each as last read and as it stands now), the world's gas and the grids' in them. */
  private readGrids(renderer: FogWindowRenderer, box: GasWindowBox): void {
    if (this.gridsDue.size === 0) return;
    const grids = new Map((this.source.grids?.() ?? []).map((g) => [g.id, g]));
    const boxes: GasWindowBox[] = [];
    for (const id of this.gridsDue) {
      const was = this.gridBoxes.get(id);
      if (was !== undefined) boxes.push(was);
      const g = grids.get(id);
      if (g === undefined) this.gridBoxes.delete(id);
      else {
        const now = this.gridBox(g);
        this.gridBoxes.set(id, now);
        if (was === undefined || now.lo.some((v, a) => v !== was.lo[a]) || now.hi.some((v, a) => v !== was.hi[a])) boxes.push(now);
      }
    }
    this.gridsDue.clear();
    const edge = this.source.chunkEdge;
    for (const at of boxes) {
      const meet = gasBoxMeet(wholeCells(at), box);
      if (gasWindowBoxTexels(meet) === 0) continue;
      this.stats.gridReads++;
      const inside: GasWindowChunk[] = [];
      for (const c of this.chunks.values()) {
        if (gasWindowBoxTexels(gasBoxMeet(gasChunkBox(c[0], c[1], c[2], edge, this.k), meet)) === 0) continue;
        const part = this.source.part(c[0], c[1], c[2]);
        if (part !== null && part.runCount > 0) inside.push({ cx: c[0], cy: c[1], cz: c[2], part });
      }
      this.fillAndSend(renderer, meet, inside);
    }
  }

  dispose(): void {
    this.texture?.dispose();
    this.texture = null;
    this.airTexture?.dispose();
    this.airTexture = null;
    this.unregister();
  }
}

/** Box `b` widened to whole cells of the window's empty air (the window's own box is whole cells: its origin moves by as many texels). */
const wholeCells = (b: GasWindowBox): GasWindowBox => {
  const n = AIR_CELL_TEXELS;
  return { lo: [Math.floor(b.lo[0] / n) * n, Math.floor(b.lo[1] / n) * n, Math.floor(b.lo[2] / n) * n], hi: [Math.ceil(b.hi[0] / n) * n, Math.ceil(b.hi[1] / n) * n, Math.ceil(b.hi[2] / n) * n] };
};

/** Whether a grid holds gas in any chunk. */
const holdsGas = (g: FogWindowGrid): boolean => g.gasChunks()[Symbol.iterator]().next().done !== true;

/** A texture of `size` texels, two bytes each, made on the GPU with no data (zeros) and written a box at a time. */
function makeTexture(size: readonly [number, number, number]): THREE.Data3DTexture {
  const t = new THREE.Data3DTexture(null, size[0], size[1], size[2]);
  t.format = THREE.RGFormat;
  t.type = THREE.UnsignedByteType;
  // The density is read filtered; the slot is read with a load (nearest) by the march.
  t.minFilter = THREE.LinearFilter;
  t.magFilter = THREE.LinearFilter;
  t.wrapS = t.wrapT = t.wrapR = THREE.RepeatWrapping;
  t.generateMipmaps = false;
  t.unpackAlignment = 1;
  t.name = 'fog density window';
  t.source.dataReady = false;
  return freshTexture(t);
}

/** Where [lo, hi) (absolute texels, at most `n` long) lies in a texture wrapping every `n`: one or two runs (`from`: offset in the box). */
function wrapSegments(lo: number, hi: number, n: number): Array<{ from: number; at: number; len: number }> {
  const len = hi - lo;
  const at = mod(lo, n);
  if (at + len <= n) return [{ from: 0, at, len }];
  return [
    { from: 0, at, len: n - at },
    { from: n - at, at: 0, len: len - (n - at) },
  ];
}

/**
 * The boxes a window entered when it moved by `m` texels (x, y, z) into `box` (absolute texels): a slab across x,
 * then one across z outside it, then one across y outside both, so no texel is read twice.
 */
export function enteredSlabs(box: GasWindowBox, m: readonly number[]): GasWindowBox[] {
  const lo = box.lo;
  const hi = box.hi;
  // On each axis: the entered range, and the range left of the window outside it.
  const entered = (a: number): [number, number] => (m[a]! > 0 ? [hi[a]! - m[a]!, hi[a]!] : m[a]! < 0 ? [lo[a]!, lo[a]! - m[a]!] : [lo[a]!, lo[a]!]);
  const rest = (a: number): [number, number] => (m[a]! > 0 ? [lo[a]!, hi[a]! - m[a]!] : m[a]! < 0 ? [lo[a]! - m[a]!, hi[a]!] : [lo[a]!, hi[a]!]);
  const [ex, ey, ez] = [entered(0), entered(1), entered(2)];
  const [rx, rz] = [rest(0), rest(2)];
  const out: GasWindowBox[] = [
    { lo: [ex[0], lo[1], lo[2]], hi: [ex[1], hi[1], hi[2]] },
    { lo: [rx[0], lo[1], ez[0]], hi: [rx[1], hi[1], ez[1]] },
    { lo: [rx[0], ey[0], rz[0]], hi: [rx[1], ey[1], rz[1]] },
  ];
  return out.filter((b) => gasWindowBoxTexels(b) > 0);
}
