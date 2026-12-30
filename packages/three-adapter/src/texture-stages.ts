/**
 * A streamed texture's change of levels, spread over frames.
 *
 * three makes a texture's storage once, so holding another level means another GPU texture; filled by three it is sent
 * whole in the frame that first draws it: tens of megabytes for an array of many layers, 21 for one picture of 4,096
 * texels a side. Here the larger texture is made beside the one drawn from, the new level written into it a few layers a
 * frame (a few rows of a layer that is more than a frame's share), the levels held already copied on the GPU, and the
 * finished texture exchanged for the old one between two frames (`texture-exchange.ts`, `region-texture.ts` `takeGpuTexture`).
 *
 * An array's levels are let go on the CPU once they are on the GPU; only its mip tail stays, so an array whose GPU
 * textures all went can start from it again. A plain texture keeps the data of what it holds: it is drawn by more than
 * the scene's materials, and what joins it or comes back is sent whole by three, as are the changes of a small one.
 *
 * Every user that samples a texture its own way has a GPU texture of its own (three's copies share only the image), so
 * a change fills one for each that is on the GPU; an array's that joins later is filled from another on the GPU.
 */
import { frameArbiter, giveBack } from '@thirdlight/shared';
import * as THREE from 'three';

import { initTextureGuarded, isOnGpu, takeGpuTexture, uploadTextureRegion, type TakeTextureRenderer, type TexelBlock } from './region-texture';
import { exchangeGpuTexture } from './texture-exchange';
import { formatBlock } from './voxel-slot-files';

/** Bytes of new levels written a frame: about 1 ms of copying on the floor machine's slow cores. */
export const STAGE_WRITE_BYTES_A_FRAME = 4 * 1024 * 1024;
/** Bytes of held levels copied on the GPU a frame. */
export const STAGE_COPY_BYTES_A_FRAME = 32 * 1024 * 1024;
/** Frames' shares that go in one while nobody sees them (`FrameArbiter.unseen`): one is drawn now and then only, and what loads then is waited for. */
const STAGE_UNSEEN_SHARES = 8;

/** One level: every layer's data in a row (null: on the GPU only), its size in texels. */
export interface StageLevel {
  readonly data: ArrayBufferView | null;
  readonly width: number;
  readonly height: number;
}

/** What a stream shows of itself to have its texture changed here. */
export interface StagedTexture {
  readonly root: THREE.Texture;
  readonly copies: ReadonlySet<THREE.Texture>;
  readonly layers: number;
  readonly format: number;
  /** The file's level sizes (0 = largest). */
  readonly sizes: readonly { readonly width: number; readonly height: number }[];
  /** The first level of the mip tail: from it down an array's data stays on the CPU. */
  readonly tail: number;
  readonly levels: (StageLevel | null)[];
  /** The largest level drawn from now. */
  resident: number;
}

/** A larger texture being filled for one of the stream's. */
interface Fill {
  readonly holder: THREE.Texture;
  readonly next: THREE.Texture;
  allocated: boolean;
  /** The file's level being filled, its first layer not filled yet, and of that the first row of blocks. */
  level: number;
  layer: number;
  row: number;
}

interface Job {
  readonly level: number;
  readonly fills: Fill[];
  readonly ended: (how: StageEnd, taken: ReadonlySet<THREE.Texture>) => void;
}

/** How a change ended: drawn from, given up, or the device had no room for it. */
export type StageEnd = 'drawn' | 'cancelled' | 'refused';

const EMPTY = new Uint8Array(0);
const NONE: ReadonlySet<THREE.Texture> = new Set();
const isArray = (t: THREE.Texture): boolean => (t as { isCompressedArrayTexture?: boolean }).isCompressedArrayTexture === true;
const holdersOf = (s: StagedTexture): THREE.Texture[] => [s.root, ...s.copies];

/** A level's blocks across and down. */
function blocksOf(z: { readonly width: number; readonly height: number }, block: TexelBlock): { readonly across: number; readonly down: number } {
  return { across: Math.ceil(z.width / block.width), down: Math.ceil(z.height / block.height) };
}

/** A texture of `s` from `level` down with no data behind it (or with `data`, that of each level), of the kind `like` is and read as it is read. */
export function textureLike(s: Pick<StagedTexture, 'sizes' | 'format' | 'layers'>, level: number, like: THREE.Texture, data: THREE.CompressedTexture['mipmaps'] | null = null): THREE.Texture {
  const { width, height } = s.sizes[level]!;
  const mips = data ?? emptyMips(s, level);
  const format = s.format as THREE.CompressedPixelFormat;
  const type = like.type as THREE.TextureDataType;
  const t: THREE.Texture = isArray(like)
    ? new THREE.CompressedArrayTexture(mips, width, height, s.layers, format, type)
    : (like as { isDataTexture?: boolean }).isDataTexture === true
      ? new THREE.DataTexture((data?.[0]?.data ?? null) as THREE.TypedArray | null, width, height, s.format as THREE.PixelFormat, type)
      : new THREE.CompressedTexture(mips, width, height, format, type);
  t.mipmaps = mips;
  t.name = like.name;
  // The GPU format follows the colour space.
  t.colorSpace = like.colorSpace;
  t.generateMipmaps = false;
  t.flipY = false;
  t.source.dataReady = data !== null;
  t.needsUpdate = true;
  return t;
}

function emptyMips(s: Pick<StagedTexture, 'sizes'>, level: number): THREE.CompressedTexture['mipmaps'] {
  return s.sizes.slice(level).map((z) => ({ data: EMPTY, width: z.width, height: z.height })) as unknown as THREE.CompressedTexture['mipmaps'];
}

export class TextureStages {
  private readonly jobs = new Map<StagedTexture, Job>();
  /** Arrays drawn with no data on the CPU, and which of their textures are filled. */
  private readonly released = new Map<StagedTexture, Set<THREE.Texture>>();

  /**
   * Whether a change to `level` is one for several frames, `textures` of `s` having to change: an array's, or one that
   * sends more than a frame's share where three sends it (never in a GPU format that is not written by blocks here).
   */
  spreads(s: StagedTexture, level: number, textures: number): boolean {
    const block = formatBlock(s.format);
    if (block === null || isArray(s.root)) return block !== null;
    let bytes = 0;
    for (const z of s.sizes.slice(level)) {
      const { across, down } = blocksOf(z, block);
      bytes += across * down * block.bytes;
    }
    return textures * bytes > STAGE_WRITE_BYTES_A_FRAME;
  }

  /** Whether `s` changes to `level` here, over frames: beside what is drawn of it. */
  takes(renderer: TakeTextureRenderer, s: StagedTexture, level: number): boolean {
    const drawn = holdersOf(s).filter((t) => isOnGpu(renderer, t)).length;
    return drawn > 0 && this.spreads(s, level, drawn);
  }

  /**
   * Begin filling textures from `level` (its data in `s.levels`) down. `ended` is called once, when it is given up or
   * drawn from: then with those that are (the others a plain texture has are the caller's to give the new levels).
   */
  begin(renderer: TakeTextureRenderer, s: StagedTexture, level: number, ended: Job['ended']): void {
    const fills = this.fillsOf(renderer, s, level);
    const job: Job = { level, fills, ended };
    this.jobs.set(s, job);
    for (const f of fills) {
      initTextureGuarded(
        renderer,
        f.next,
        () => {
          if (this.jobs.get(s) === job) this.cancel(s, 'refused');
        },
        () => void (f.allocated = true),
      );
    }
  }

  private fillsOf(renderer: TakeTextureRenderer, s: StagedTexture, level: number): Fill[] {
    return holdersOf(s).filter((t) => isOnGpu(renderer, t)).map((holder) => ({ holder, next: textureLike(s, level, holder), allocated: false, level, layer: 0, row: 0 }));
  }

  /** Give up a change under way (what is drawn from stays). */
  cancel(s: StagedTexture, how: StageEnd = 'cancelled'): void {
    const job = this.jobs.get(s);
    if (job === undefined) return;
    this.jobs.delete(s);
    for (const f of job.fills) f.next.dispose();
    job.ended(how, NONE);
  }

  /**
   * Hold only the levels from `level` down, now: smaller textures filled from the ones drawn, on the GPU alone. Answers
   * those drawn from (null: not changed here, see {@link takes}).
   */
  drop(renderer: TakeTextureRenderer, s: StagedTexture, level: number): ReadonlySet<THREE.Texture> | null {
    this.cancel(s);
    if (!this.takes(renderer, s, level)) return null;
    const fills = this.fillsOf(renderer, s, level);
    for (const f of fills) {
      renderer.initTexture(f.next);
      this.fill(renderer, s, f, { write: Infinity, copy: Infinity });
    }
    return this.take(renderer, s, level, fills);
  }

  /** A frame of the changes under way, oldest first, and the textures that joined an array with no data to send. */
  step(renderer: TakeTextureRenderer): void {
    const shares = frameArbiter.unseen ? STAGE_UNSEEN_SHARES : 1;
    const budget = { write: STAGE_WRITE_BYTES_A_FRAME * shares, copy: STAGE_COPY_BYTES_A_FRAME * shares };
    for (const [s, job] of [...this.jobs]) {
      if (budget.write <= 0 || budget.copy <= 0) break;
      let whole = true;
      for (const f of job.fills) {
        // One let go meanwhile is filled for nobody.
        if (isOnGpu(renderer, f.holder)) whole = this.fill(renderer, s, f, budget) && f.allocated && whole;
      }
      if (!whole) continue;
      this.jobs.delete(s);
      job.ended('drawn', this.take(renderer, s, job.level, job.fills));
    }
    for (const [s, filled] of this.released) this.fillJoined(renderer, s, filled);
  }

  /** Whether every GPU texture of an array with no data on the CPU is gone: it starts again from its tail (the caller's `apply`). */
  lost(renderer: TakeTextureRenderer, s: StagedTexture): boolean {
    const filled = this.released.get(s);
    if (filled === undefined) return false;
    for (const t of filled) if (!isOnGpu(renderer, t)) filled.delete(t);
    if (filled.size > 0) return false;
    this.forget(s);
    s.root.source.dataReady = true;
    return true;
  }

  /** A stream closed, or drawn from its own data again. */
  forget(s: StagedTexture): void {
    this.cancel(s);
    this.released.delete(s);
  }

  dispose(): void {
    for (const s of [...this.jobs.keys()]) this.cancel(s);
    this.released.clear();
  }

  /** Fill `f.next` within `budget`: true when every level of every layer is there. */
  private fill(renderer: TakeTextureRenderer, s: StagedTexture, f: Fill, budget: { write: number; copy: number }): boolean {
    const block = formatBlock(s.format)!;
    while (f.level < s.sizes.length) {
      // What is drawn from already is copied on the GPU; only a level above it is sent.
      const held = f.level >= s.resident;
      const spent = held ? this.copyLayers(renderer, s, f, block, budget.copy) : this.writePart(renderer, s, f, block, budget.write);
      if (spent === 0) return false;
      budget[held ? 'copy' : 'write'] -= spent;
      if (f.layer < s.layers) continue;
      f.layer = 0;
      f.level += 1;
    }
    return true;
  }

  private topOf(s: StagedTexture, t: THREE.Texture): number {
    return s.sizes.length - t.mipmaps!.length;
  }

  /** Sends what fits in `bytes` of the level `f` is at: whole layers, else rows of blocks of one. Answers the bytes sent. */
  private writePart(renderer: TakeTextureRenderer, s: StagedTexture, f: Fill, block: TexelBlock, bytes: number): number {
    const { across, down } = blocksOf(s.sizes[f.level]!, block);
    const rowBytes = across * block.bytes;
    const layerBytes = down * rowBytes;
    const layers = f.row > 0 ? 0 : Math.min(s.layers - f.layer, Math.floor(bytes / layerBytes));
    const rows = layers > 0 ? down : Math.min(down - f.row, Math.floor(bytes / rowBytes));
    const depth = Math.max(1, layers);
    const sent = depth * rows * rowBytes;
    if (sent === 0) return 0;
    const data = s.levels[f.level]!.data!;
    const part = new Uint8Array(data.buffer, data.byteOffset + f.layer * layerBytes + f.row * rowBytes, sent);
    const box = { x: 0, y: f.row * block.height, z: f.layer, width: across * block.width, height: rows * block.height, depth };
    uploadTextureRegion(renderer, f.next, part, box, 0, f.level - this.topOf(s, f.next), block);
    f.row += rows;
    if (f.row === down) {
      f.row = 0;
      f.layer += depth;
    }
    return sent;
  }

  /** Copies what `bytes` allow, a layer at least, of the level `f` is at from the texture drawn. Answers their bytes. */
  private copyLayers(renderer: TakeTextureRenderer, s: StagedTexture, f: Fill, block: TexelBlock, bytes: number): number {
    if (bytes <= 0) return 0;
    const { across, down } = blocksOf(s.sizes[f.level]!, block);
    const layerBytes = across * down * block.bytes;
    const layers = Math.min(s.layers - f.layer, Math.max(1, Math.floor(bytes / layerBytes)));
    this.copy(renderer, f.holder, f.level - s.resident, f.next, f.level - this.topOf(s, f.next), across * block.width, down * block.height, f.layer, layers);
    f.layer += layers;
    return layers * layerBytes;
  }

  private copy(renderer: TakeTextureRenderer, from: THREE.Texture, fromLevel: number, to: THREE.Texture, toLevel: number, width: number, height: number, layer: number, layers: number): void {
    renderer.copyTextureToTexture(from, to, new THREE.Box3(new THREE.Vector3(0, 0, layer), new THREE.Vector3(width, height, layer + layers)), new THREE.Vector3(0, 0, layer), fromLevel, toLevel);
  }

  /** Draw from the filled textures (answered: those of `s` that are on the GPU still). */
  private take(renderer: TakeTextureRenderer, s: StagedTexture, level: number, fills: readonly Fill[]): ReadonlySet<THREE.Texture> {
    const taken = new Set<THREE.Texture>();
    for (const f of fills) {
      if (!isOnGpu(renderer, f.holder)) {
        f.next.dispose();
        continue;
      }
      if (!exchangeGpuTexture(renderer, f.holder, f.next)) takeGpuTexture(renderer, f.holder, f.next);
      taken.add(f.holder);
    }
    s.resident = level;
    if (isArray(s.root)) this.letGo(renderer, s, taken);
    return taken;
  }

  /** An array drawn from `filled`: the data of its levels above the tail goes. */
  private letGo(renderer: TakeTextureRenderer, s: StagedTexture, filled: Set<THREE.Texture>): void {
    const top = s.sizes[s.resident]!;
    const mips = emptyMips(s, s.resident);
    s.root.source.dataReady = false;
    // The image is the source's, which every copy shares.
    s.root.image = { width: top.width, height: top.height, depth: s.layers };
    for (const t of holdersOf(s)) {
      t.mipmaps = mips;
      // One that joined while the arrays filled has the old size: made again, and filled with those that join later.
      if (filled.has(t) || !isOnGpu(renderer, t)) continue;
      t.dispatchEvent({ type: 'dispose' });
      t.needsUpdate = true;
    }
    for (let l = 0; l < s.tail; l++) {
      const data = s.levels[l]?.data;
      if (data !== null && data !== undefined) giveBack(data);
      s.levels[l] = null;
    }
    this.released.set(s, filled);
  }

  /** A texture that joined an array since is made at the size drawn and filled from one that is. */
  private fillJoined(renderer: TakeTextureRenderer, s: StagedTexture, filled: Set<THREE.Texture>): void {
    if (filled.size > s.copies.size) return;
    for (const t of holdersOf(s)) {
      // The shared original is drawn by few: it is filled only where something put it on the GPU.
      if (filled.has(t) || (t === s.root && !isOnGpu(renderer, t))) continue;
      const donor = [...filled].find((d) => isOnGpu(renderer, d));
      if (donor === undefined) return;
      renderer.initTexture(t);
      const block = formatBlock(s.format)!;
      for (let l = s.resident; l < s.sizes.length; l++) {
        const { across, down } = blocksOf(s.sizes[l]!, block);
        this.copy(renderer, donor, l - s.resident, t, l - s.resident, across * block.width, down * block.height, 0, s.layers);
      }
      filled.add(t);
    }
  }
}
