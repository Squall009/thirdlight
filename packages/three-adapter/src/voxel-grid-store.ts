/**
 * Region stores: a 3D texture on the GPU whose cubes of `side`³ texels (regions) are handed out and given back, one a
 * chunk's shader grid, a far brick's samples or a far node's brick table.
 *
 * A store holds as many regions as it needs, so its texture changes size as a world comes and goes, and another size
 * is another texture the old one's texels are copied into (on the GPU: nothing is sent from the page again). Copied
 * in the frame that ran out of regions, that is tens to hundreds of megabytes in one frame. So a store changes its
 * size beside the frames ({@link StoresInStep.frame}): the larger texture is begun while a few regions are still free
 * and filled a few layers a frame, the old one drawn from until it is whole; what is written meanwhile goes into both
 * where the copy has passed. Only a store that runs out before that copies the rest at once.
 *
 * Regions are handed out from the oldest part of the texture first (the size it had before each growth), so what a
 * later growth added empties as its holders go; a trim then gives that part back, copied in the same way.
 */
import * as THREE from 'three/webgpu';

import { boxTexels, regionBoxes } from './region-boxes';
import { copyTextureCubes, copyTextureInto, freshTexture as fresh, uploadTextureRegion, type RegionMove, type RegionTextureRenderer } from './region-texture';

/** Largest edge of the grid texture (texels): WebGPU's default 3D texture limit, which WebGL 2 desktop GPUs meet too. */
export const VOXEL_GRID_MAX_EDGE = 2048;

/** What the grid store uploads and copies with (three's WebGPU renderer, either backend). */
export type VoxelGridRenderer = RegionTextureRenderer;

/** What a region store's texels are: their format, bytes a texel, and how they are filtered when sampled. */
export interface RegionTexels {
  readonly format: typeof THREE.RedFormat | typeof THREE.RGFormat | typeof THREE.RGBAFormat;
  readonly bytes: 1 | 2 | 4;
  readonly filter: typeof THREE.NearestFilter | typeof THREE.LinearFilter;
}

/** The shader grids' texels: an entry's two bytes, read texel by texel. */
const GRID_TEXELS: RegionTexels = { format: THREE.RGFormat, bytes: 2, filter: THREE.NearestFilter };

/** The share of a region store's smaller size that must stay free for a trim to shrink to it. */
export const GRID_TRIM_SLACK = 1 / 8;

/** A larger texture is begun with this share of the regions free or less: well under a trim's slack, so a store does not shrink and grow by turns. */
export const GRID_GROW_AT = 1 / 16;

/**
 * A trim moves regions still held past a smaller size only when that size is at most this share of the texture: a
 * jump's drop, not a flight's turnover (which gives its end back as it empties, with nothing moved).
 */
export const GRID_MOVE_SHARE = 1 / 2;

/**
 * Bytes a frame copies into the stores that change their size (the near fields' shader grids, the far fields' brick
 * atlases), all worlds together. Read and written they are 16 MiB of memory traffic: a third of a millisecond at a
 * floor GPU's 50 GB/s, and a far atlas of 90 MB is whole in a fifth of a second at 60 Hz.
 */
export const STORE_COPY_BYTES = 8 * 1024 * 1024;

/** Regions (or texels) along each axis. */
type Dims = readonly [number, number, number];

const volume = (d: Dims): number => d[0] * d[1] * d[2];

function gridTexture(width: number, height: number, depth: number, data: Uint8Array | null, texels: RegionTexels): THREE.Data3DTexture {
  const tex = new THREE.Data3DTexture(data, width, height, depth);
  tex.format = texels.format;
  tex.type = THREE.UnsignedByteType;
  tex.minFilter = texels.filter;
  tex.magFilter = texels.filter;
  tex.wrapS = tex.wrapT = tex.wrapR = THREE.ClampToEdgeWrapping;
  tex.generateMipmaps = false;
  tex.unpackAlignment = 1;
  // Allocated on the GPU without data: the grids are copied in.
  if (data === null) tex.source.dataReady = false;
  return fresh(tex);
}

/** The texture of the size a store is changing to, filled beside the one it is drawn from. */
interface NextSize {
  readonly texture: THREE.Data3DTexture;
  readonly dims: Dims;
  /** The growths a trim keeps (0: this is a growth). */
  readonly growths: number;
  /** The regions both sizes hold, from the first one's corner, and how many of their layers (along z) are copied. */
  readonly keep: Dims;
  layers: number;
  /** A trim's regions held past the part it keeps, where they go, their index here by {@link VoxelShaderGrids.numberOf}, and how many are copied. */
  readonly moves: readonly RegionMove[];
  readonly moveOf: ReadonlyMap<number, number>;
  moved: number;
  /** Made on the GPU. */
  made: boolean;
}

/** A place a region's texels are written to. */
export interface RegionPlace {
  readonly texture: THREE.Data3DTexture;
  readonly at: THREE.Vector3;
}

/**
 * The resident chunks' shader grids on the GPU: one region of `side`³
 * texels a chunk, regions handed out and given back as chunks come and go.
 * Texel (x, y, z) of a region is grid cell (y, z, x)'s entry: the grid's
 * order (x, z, y with y fastest) is the texture's memory order, so a grid
 * uploads as it is. The same store with other texels (`texels`) keeps the
 * far field's distance bricks, a brick a region.
 */
export class VoxelShaderGrids {
  texture: THREE.Data3DTexture;
  /** Regions along each axis of the texture. */
  private dims: Dims = [0, 0, 0];
  /** The regions along each axis after each growth (the last is {@link dims}). */
  private steps: Dims[] = [];
  /** Free regions by the growth that added them, each handed out lowest first. */
  private free: Array<Array<[number, number, number]>> = [];
  /** Regions in use by the growth that added them. */
  private usedIn: number[] = [];
  private used = 0;
  private next: NextSize | null = null;
  private retired: { texture: THREE.Texture; frames: number }[] = [];
  /** Regions handed out since made. */
  handedOut = 0;
  /** Uploads since made, and their bytes. */
  uploads = 0;
  uploadedBytes = 0;
  /** Times the texture grew, and shrank. */
  grown = 0;
  shrunk = 0;
  private readonly uploadBox = { x: 0, y: 0, z: 0, width: 0, height: 0, depth: 0 };

  constructor(
    readonly layout: { readonly side: number },
    private readonly texels: RegionTexels = GRID_TEXELS,
  ) {
    // A one-texel stand-in until the first grid: a program binds a texture of the right kind from the start.
    this.texture = gridTexture(1, 1, 1, new Uint8Array(texels.bytes), texels);
  }

  /** Regions in use. */
  get count(): number {
    return this.used;
  }

  /** Regions along each axis of the texture now (a region's origin ÷ the side is its place along them). */
  get regionDims(): Dims {
    return this.dims;
  }

  /** Regions the texture holds. */
  get capacity(): number {
    return volume(this.dims);
  }

  /** Bytes the store holds on the GPU (both textures while its size changes). */
  get gpuBytes(): number {
    return (this.capacity + (this.next?.made === true ? volume(this.next.dims) : 0)) * this.regionBytes;
  }

  /** Bytes one region holds. */
  get regionBytes(): number {
    return this.layout.side ** 3 * this.texels.bytes;
  }

  /** What its size is doing: a larger or a smaller texture filled beside this one, or neither. */
  get changing(): 'grows' | 'shrinks' | null {
    return this.next === null ? null : this.next.growths === 0 ? 'grows' : 'shrinks';
  }

  /** Bytes still to copy before the texture filled beside this one can take its place (0: it is whole, or there is none). */
  get left(): number {
    const n = this.next;
    return n === null ? 0 : ((n.keep[2] - n.layers) * n.keep[0] * n.keep[1] + (n.moves.length - n.moved)) * this.regionBytes;
  }

  /** The texture filled beside this one is made and holds all it is to hold: it can take its place. */
  get whole(): boolean {
    return this.next?.made === true && this.left === 0;
  }

  /** A free region's origin (texels); with none left the texture is grown now, whatever of the larger one is not copied yet copied at once. */
  allocate(renderer: VoxelGridRenderer): THREE.Vector3 {
    this.dropTrim();
    let g = this.free.findIndex((f) => f.length > 0);
    if (g < 0) {
      this.grow(renderer);
      g = this.free.length - 1;
    }
    const [x, y, z] = this.free[g]!.pop()!;
    this.usedIn[g]!++;
    this.used++;
    this.handedOut++;
    const s = this.layout.side;
    return new THREE.Vector3(x * s, y * s, z * s);
  }

  /** Gives a region back. */
  release(origin: THREE.Vector3): void {
    this.dropTrim();
    this.giveBack(origin);
    this.used--;
  }

  private giveBack(origin: THREE.Vector3): void {
    const s = this.layout.side;
    const r: [number, number, number] = [origin.x / s, origin.y / s, origin.z / s];
    const g = this.stepOf(r);
    this.free[g]!.push(r);
    this.usedIn[g]!--;
  }

  /** The growth that added a region: the first size that holds it. */
  private stepOf(r: Dims): number {
    const g = this.steps.findIndex((d) => r[0] < d[0] && r[1] < d[1] && r[2] < d[2]);
    if (g < 0) throw new Error(`voxel grid texture: region ${r.join(', ')} is not one of its regions`);
    return g;
  }

  /** A region as one number, by its place in the texture now. */
  private numberOf(x: number, y: number, z: number): number {
    return (z * this.dims[1] + y) * this.dims[0] + x;
  }

  /** The larger texture begun, not whole yet. False: its size is changing already, or no larger one is within the device's limit. */
  beginGrow(): boolean {
    if (this.next !== null) return false;
    const dims = this.larger();
    if (dims === null) return false;
    this.begin(dims, 0, this.dims, []);
    return true;
  }

  /** Grown by a quarter along the shortest axis (at least one; the first grid makes 4³): small steps, so little of the texture stands empty. Null: no room past this size. */
  private larger(): Dims | null {
    if (this.dims[0] === 0) return [4, 4, 4];
    const d: [number, number, number] = [...this.dims];
    const axis = [2, 1, 0].reduce((best, a) => (d[a]! < d[best]! ? a : best), 2);
    const to = Math.min(Math.floor(VOXEL_GRID_MAX_EDGE / this.layout.side), d[axis]! + Math.max(1, Math.floor(d[axis]! / 4)));
    if (to === d[axis]) return null;
    d[axis] = to;
    return d;
  }

  /**
   * Begins giving back the part of the texture later growths added once none of its regions is in use (the regions in
   * use keep their origins), as long as a share ({@link GRID_TRIM_SLACK}) of the smaller texture stays free, so a
   * store at its size does not shrink and grow again by turns. False: nothing to give back, or its size is changing.
   *
   * With `moving`, the smallest size that holds the regions in use with that share free is taken even where later
   * growths still hold some, when it is at most {@link GRID_MOVE_SHARE} of the texture: those are copied into free
   * regions of the kept part ({@link take} says where: their holders must take the new origins), so a store a jump
   * left spread over its end comes back to what it holds.
   *
   * A region handed out or given back before it is whole ends the trim: it was planned for the regions held now.
   */
  beginTrim(moving: boolean): boolean {
    if (this.next !== null) return false;
    const last = this.steps.length - 1;
    const fits = (g: number): boolean => this.used <= volume(this.steps[g]!) * (1 - GRID_TRIM_SLACK);
    let k = last;
    while (k > 0 && this.usedIn[k] === 0 && fits(k - 1)) k--;
    // Regions still held past a smaller size need not keep the texture large: they move into its free regions.
    let m = 0;
    while (m < last && !fits(m)) m++;
    const move = moving && m < k && volume(this.steps[m]!) <= volume(this.steps[last]!) * GRID_MOVE_SHARE;
    if (move) k = m;
    if (k === last) return false;
    this.begin(this.steps[k]!, k + 1, this.steps[k]!, move ? this.moveDown(k) : []);
    return true;
  }

  private begin(dims: Dims, growths: number, keep: Dims, moves: readonly RegionMove[]): void {
    const s = this.layout.side;
    const moveOf = new Map(moves.map((m, i) => [this.numberOf(m.from.x / s, m.from.y / s, m.from.z / s), i]));
    this.next = { texture: gridTexture(dims[0] * s, dims[1] * s, dims[2] * s, null, this.texels), dims, growths, keep, layers: 0, moves, moveOf, moved: 0, made: false };
  }

  /** A trim under way is given up: the regions its moves were given go back as they were taken, the last first. */
  private dropTrim(): void {
    const n = this.next;
    if (n === null || n.growths === 0) return;
    this.next = null;
    n.texture.dispose();
    for (let i = n.moves.length - 1; i >= 0; i--) this.giveBack(n.moves[i]!.to);
  }

  /**
   * The regions in use past growth `k` handed new places among the free regions of growths up to `k` (oldest first),
   * in a fixed order: stores that hand out and give back alike move alike.
   */
  private moveDown(k: number): RegionMove[] {
    const free = new Set<number>();
    for (let g = k + 1; g < this.free.length; g++) for (const [x, y, z] of this.free[g]!) free.add(this.numberOf(x, y, z));
    const keep = this.steps[k]!;
    const s = this.layout.side;
    const out: RegionMove[] = [];
    let g = 0;
    for (let z = 0; z < this.dims[2]; z++) for (let y = 0; y < this.dims[1]; y++) for (let x = 0; x < this.dims[0]; x++) {
      if ((x < keep[0] && y < keep[1] && z < keep[2]) || free.has(this.numberOf(x, y, z))) continue;
      while (this.free[g]!.length === 0) g++;
      const [tx, ty, tz] = this.free[g]!.pop()!;
      this.usedIn[g]!++;
      out.push({ from: new THREE.Vector3(x * s, y * s, z * s), to: new THREE.Vector3(tx * s, ty * s, tz * s) });
    }
    return out;
  }

  /** Copies about `bytes` more into the texture filled beside this one (whole layers of regions, then a trim's moves; one at least); the bytes copied. */
  fill(renderer: VoxelGridRenderer, bytes: number): number {
    const n = this.next;
    if (n === null) return 0;
    const s = this.layout.side;
    if (!n.made) {
      renderer.initTexture(n.texture);
      n.made = true;
    }
    let done = 0;
    const layer = n.keep[0] * n.keep[1] * this.regionBytes;
    if (n.layers < n.keep[2]) {
      const layers = Math.min(n.keep[2] - n.layers, Math.max(1, Math.floor(bytes / layer)));
      copyTextureInto(renderer, this.texture, n.texture, { z: n.layers * s, width: n.keep[0] * s, height: n.keep[1] * s, depth: layers * s });
      n.layers += layers;
      done = layers * layer;
    }
    if (n.layers === n.keep[2] && n.moved < n.moves.length && (done === 0 || done < bytes)) {
      const moves = n.moves.slice(n.moved, n.moved + Math.max(1, Math.floor((bytes - done) / this.regionBytes)));
      copyTextureCubes(renderer, this.texture, n.texture, s, moves);
      n.moved += moves.length;
      done += moves.length * this.regionBytes;
    }
    return done;
  }

  /** The texture filled beside this one takes its place (it is whole); the regions a trim moved, by their origins before and now. */
  take(): readonly RegionMove[] {
    const n = this.next;
    if (n === null || !this.whole) throw new Error('voxel grid texture: its next size is not whole yet');
    if (n.growths > 0) {
      this.steps.length = this.free.length = this.usedIn.length = n.growths;
      this.shrunk++;
    } else {
      // The new regions, handed out lowest first.
      const [ox, oy, oz] = this.dims;
      const added: Array<[number, number, number]> = [];
      for (let z = n.dims[2] - 1; z >= 0; z--) for (let y = n.dims[1] - 1; y >= 0; y--) for (let x = n.dims[0] - 1; x >= 0; x--) {
        if (x < ox && y < oy && z < oz) continue;
        added.push([x, y, z]);
      }
      this.free.push(added);
      this.usedIn.push(0);
      this.steps.push(n.dims);
      this.grown++;
    }
    this.retired.push({ texture: this.texture, frames: 2 });
    this.texture = n.texture;
    this.dims = n.dims;
    this.next = null;
    this.onTexture?.(n.texture);
    return n.moves;
  }

  /**
   * The texture replaced by the larger one now, whatever is not copied yet copied at once (no region is free; a check
   * calls it at will: draws made before the replacement must read the new texture once the old one is disposed).
   */
  grow(renderer: VoxelGridRenderer): void {
    this.dropTrim();
    if (this.next === null && !this.beginGrow()) throw new Error(`voxel grid texture: no room past ${this.dims.join(' × ')} regions`);
    this.fill(renderer, Infinity);
    this.take();
  }

  /** Where a region's texels go when it is written: its place in the texture, and in the one filled beside it where the copy has passed it. */
  placesOf(origin: THREE.Vector3): readonly RegionPlace[] {
    const here = { texture: this.texture, at: origin };
    const n = this.next;
    if (n === null) return [here];
    const s = this.layout.side;
    const [x, y, z] = [origin.x / s, origin.y / s, origin.z / s];
    if (x < n.keep[0] && y < n.keep[1] && z < n.keep[2]) return z < n.layers ? [here, { texture: n.texture, at: origin }] : [here];
    const i = n.moveOf.get(this.numberOf(x, y, z));
    return i !== undefined && i < n.moved ? [here, { texture: n.texture, at: n.moves[i]!.to }] : [here];
  }

  /** Uploads a grid (side³ entries, grid order; or side³ texels of the store's own) into its region. */
  upload(renderer: VoxelGridRenderer, origin: THREE.Vector3, entries: Uint16Array | Uint8Array): void {
    const s = this.layout.side;
    const t = this.texels.bytes;
    const len = s * s * s * t;
    const bytes = entries instanceof Uint8Array && entries.byteLength === len ? entries : new Uint8Array(entries.buffer, entries.byteOffset, len);
    const box = this.uploadBox;
    box.width = s;
    box.height = s;
    box.depth = s;
    for (const p of this.placesOf(origin)) {
      box.x = p.at.x;
      box.y = p.at.y;
      box.z = p.at.z;
      this.uploadedBytes += uploadTextureRegion(renderer, p.texture, bytes, box, t);
    }
    this.uploads++;
  }

  /** Uploads regions one after the other in `data` (each side³ texels) into theirs: those that lie side by side in one write (`region-boxes.ts`). */
  uploadAll(renderer: VoxelGridRenderer, origins: readonly THREE.Vector3[], data: Uint8Array): void {
    const s = this.layout.side;
    const t = this.texels.bytes;
    const box = this.uploadBox;
    const write = (texture: THREE.Data3DTexture, at: readonly THREE.Vector3[], bytes: Uint8Array): void => {
      for (const b of regionBoxes(at, s)) {
        box.x = b.at.x;
        box.y = b.at.y;
        box.z = b.at.z;
        box.width = b.across * s;
        box.height = b.down * s;
        box.depth = b.deep * s;
        this.uploadedBytes += uploadTextureRegion(renderer, texture, boxTexels(b, bytes, s, t), box, t);
      }
    };
    write(this.texture, origins, data);
    this.uploads += origins.length;
    const n = this.next;
    if (n === null) return;
    // Those the copy has passed are written into the texture filled beside it as well.
    for (let i = 0; i < origins.length; i++) {
      const also = this.placesOf(origins[i]!)[1];
      if (also !== undefined) write(also.texture, [also.at], data.subarray(i * this.regionBytes, (i + 1) * this.regionBytes));
    }
  }

  /** Call once a frame: textures replaced two frames ago are disposed (no frame binds them any more). */
  frame(): void {
    if (this.retired.length === 0) return;
    this.retired = this.retired.filter((r) => {
      if (--r.frames > 0) return true;
      r.texture.dispose();
      return false;
    });
  }

  dispose(): void {
    for (const r of this.retired) r.texture.dispose();
    this.retired = [];
    this.next?.texture.dispose();
    this.next = null;
    this.texture.dispose();
  }

  /** Told when the texture is replaced (the material binds the new one). */
  onTexture: ((tex: THREE.Data3DTexture) => void) | null = null;
}

/** What a step of a change of size did: the bytes it copied, and the regions a trim that took its place moved (null: none did). */
export interface StoreStep {
  readonly bytes: number;
  readonly trimmed: readonly RegionMove[] | null;
}

const NO_STEP: StoreStep = Object.freeze({ bytes: 0, trimmed: null });

/**
 * Stores that hand out and give back alike, so what they hold of one thing has one origin in all of them (a far
 * brick's distances, colours and glows; a store by itself): they change their size together, their textures taken in
 * one frame.
 */
export class StoresInStep {
  /** Regions they had handed out at the last {@link frame}. */
  private seen = 0;

  constructor(private readonly stores: readonly VoxelShaderGrids[]) {}

  private get first(): VoxelShaderGrids {
    return this.stores[0]!;
  }

  /** What every store answers, the same from each. */
  private alike<T>(ask: (s: VoxelShaderGrids) => T, same: (a: T, b: T) => boolean = Object.is): T {
    const [a, ...others] = this.stores.map(ask);
    for (const b of others) if (!same(a!, b)) throw new Error('region stores in step: they parted');
    return a!;
  }

  /** A free region's origin, the same in each store. */
  allocate(renderer: VoxelGridRenderer): THREE.Vector3 {
    return this.alike((s) => s.allocate(renderer), (a, b) => a.equals(b));
  }

  release(origin: THREE.Vector3): void {
    for (const s of this.stores) s.release(origin);
  }

  /** Whether a smaller or larger size is being filled. */
  get changing(): boolean {
    return this.first.changing !== null;
  }

  /** Room no longer used begun to be given back ({@link VoxelShaderGrids.beginTrim}); false: nothing to give back now. */
  beginTrim(moving: boolean): boolean {
    return this.alike((s) => s.beginTrim(moving));
  }

  /**
   * Once a frame: a larger size begun once few regions are free, and about `bytes` copied into the size being changed
   * to (one store after the other: a texture made is one the GPU clears first), more where the regions would run out
   * before the copy is done; taken by every store in the frame the last is whole. Textures replaced two frames ago
   * are disposed (`renderer` null: only that).
   */
  frame(renderer: VoxelGridRenderer | null, bytes: number): StoreStep {
    for (const s of this.stores) s.frame();
    const first = this.first;
    const taken = first.handedOut - this.seen;
    this.seen = first.handedOut;
    if (renderer === null) return NO_STEP;
    const free = first.capacity - first.count;
    if (first.changing === null) {
      if (first.count === 0 || free > first.capacity * GRID_GROW_AT) return NO_STEP;
      if (!this.alike((s) => s.beginGrow())) return NO_STEP;
    }
    const total = this.stores.reduce((n, s) => n + s.left, 0);
    const share = Math.max(bytes, first.changing === 'grows' ? total * Math.min(1, taken / Math.max(1, free)) : 0);
    if (share <= 0) return NO_STEP;
    let done = 0;
    for (const s of this.stores) {
      if (done > 0 && done >= share) break;
      done += s.fill(renderer, share - done);
    }
    if (this.stores.some((s) => !s.whole)) return { bytes: done, trimmed: null };
    const shrinks = first.changing === 'shrinks';
    const moves = this.alike((s) => s.take(), (a, b) => a.length === b.length && a.every((m, i) => m.from.equals(b[i]!.from) && m.to.equals(b[i]!.to)));
    return { bytes: done, trimmed: shrinks ? moves : null };
  }
}
