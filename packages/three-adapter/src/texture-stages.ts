/**
 * A streamed texture's changes of levels, made on the graphics card.
 *
 * three makes a texture's storage once, so holding another level means another GPU texture; filled by three it is sent
 * whole in the frame that first draws it: tens of megabytes for an array of many layers, 21 for one picture of 4,096
 * texels a side. Here the other texture is made beside the one drawn from: a new level is written into it, the levels
 * held already are copied on the GPU, and the finished texture is exchanged for the old one between two frames
 * (`texture-exchange.ts`, `region-texture.ts` `takeGpuTexture`). What is more than a frame's share is written over
 * frames, a few layers of an array each or a few rows of a layer.
 *
 * The levels are let go on the CPU once they are on the GPU, all but the mip tail: a browser counts what a page holds
 * there toward its next long clean-up, and the levels of a big level's textures are gigabytes. So one that joins or
 * comes back is filled on the GPU, from another there, when three has made it; the last to leave keeps its GPU texture
 * for who comes next; and one whose GPU textures all went starts again from its tail. (A plain texture that is drawn by
 * more than the scene's materials (`pin`), or whose levels are plain pixels, keeps their data: three sends it whole.)
 *
 * Every user that samples a texture its own way has a GPU texture of its own (three's copies share only the image), so
 * a change fills one for each that is on the GPU.
 */
import { frameArbiter, giveBack } from '@thirdlight/shared';
import * as THREE from 'three';

import { frameTextureBudget, initTextureGuarded, isOnGpu, LevelCopies, noteFrameTextureUpload, takeGpuTexture, uploadTextureRegion, type TakeTextureRenderer, type TexelBlock } from './region-texture';
import { exchangeGpuTexture } from './texture-exchange';
import { formatBlock } from './voxel-slot-files';

/** Bytes of new levels written a frame: about 1 ms of copying on the floor machine's slow cores. */
export const STAGE_WRITE_BYTES_A_FRAME = 4 * 1024 * 1024;
/** Bytes of held levels copied on the GPU a frame. */
export const STAGE_COPY_BYTES_A_FRAME = 32 * 1024 * 1024;
/** Frames' shares that go in one while nobody sees them (`FrameArbiter.unseen`): one is drawn now and then only, and what loads then is waited for. */
const STAGE_UNSEEN_SHARES = 8;
/** Maximum GPU texture exchanges per live frame so bind-group/bundle re-records stay spread out. */
export const STAGE_EXCHANGES_A_FRAME = 2;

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
  /** The first level of the mip tail: from it down the data stays on the CPU. */
  readonly tail: number;
  /** Drawn by something other than a mesh's material (a plain one keeps its data then). */
  readonly pinned: boolean;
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

/** Where the levels of a texture are whose data is let go. */
interface OnGpu {
  /** Its textures that have all of them, and the GPU texture each had then (three may have made it another since). */
  readonly filled: Map<THREE.Texture, object>;
  /** The GPU texture of the last that left, kept for who comes next. */
  kept: { destroy?(): void } | null;
}

export class TextureStages<S extends StagedTexture = StagedTexture> {
  private readonly jobs = new Map<S, Job>();
  private readonly released = new Map<S, OnGpu>();
  /** Those of them that lost a GPU texture since they were looked at. */
  private readonly lessened = new Set<S>();
  private readonly copies = new LevelCopies();
  /** While one takes another's GPU texture three makes a stand-in for it: nobody's to fill. */
  private taking = false;

  /**
   * Whether a change to `level` is one for several frames, `textures` of `s` having to change: an array's, or one that
   * sends more than a frame's share where three sends it (never in a GPU format that is not written by blocks here).
   */
  spreads(s: S, level: number, textures: number): boolean {
    const block = formatBlock(s.format);
    if (block === null || isArray(s.root)) return block !== null;
    let bytes = 0;
    for (const z of s.sizes.slice(level)) {
      const { across, down } = blocksOf(z, block);
      bytes += across * down * block.bytes;
    }
    return textures * bytes > STAGE_WRITE_BYTES_A_FRAME;
  }

  /** Whether some texture of `s` is on the GPU. */
  drawn(renderer: TakeTextureRenderer, s: S): boolean {
    return isOnGpu(renderer, s.root) || [...s.copies].some((t) => isOnGpu(renderer, t));
  }

  /** Whether `s` changes to `level` here over frames: beside what is drawn of it. */
  takes(renderer: TakeTextureRenderer, s: S, level: number): boolean {
    const drawn = holdersOf(s).filter((t) => isOnGpu(renderer, t)).length;
    return drawn > 0 && this.spreads(s, level, drawn);
  }

  /** Whether the levels of `s` above its tail are on the GPU alone. */
  holds(s: S): boolean {
    return this.released.has(s);
  }

  /** Whether the data of `s` goes once it is on the GPU. */
  private lets(s: S): boolean {
    return isArray(s.root) || this.released.has(s) || (!s.pinned && (s.root as { isCompressedTexture?: boolean }).isCompressedTexture === true);
  }

  /**
   * Begin filling textures from `level` (its data in `s.levels`) down. `ended` is called once, when it is given up or
   * drawn from: then with those that are (the others of one that keeps its data are the caller's to give the new levels).
   */
  begin(renderer: TakeTextureRenderer, s: S, level: number, ended: Job['ended']): void {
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

  private fillsOf(renderer: TakeTextureRenderer, s: S, level: number): Fill[] {
    return holdersOf(s).filter((t) => isOnGpu(renderer, t)).map((holder) => ({ holder, next: textureLike(s, level, holder), allocated: false, level, layer: 0, row: 0 }));
  }

  /** Give up a change under way (what is drawn from stays). */
  cancel(s: S, how: StageEnd = 'cancelled'): void {
    const job = this.jobs.get(s);
    if (job === undefined) return;
    this.jobs.delete(s);
    for (const f of job.fills) f.next.dispose();
    job.ended(how, NONE);
  }

  /**
   * Hold the levels from `level` down, now: a smaller texture, or one a level larger whose data is in `s.levels` and is
   * no more than a frame's share. Answers those drawn from (null: nothing of it is on the GPU, and the caller gives `s`
   * its levels from what data there is: its tail's where they were only kept for who comes next).
   */
  change(renderer: TakeTextureRenderer, s: S, level: number): ReadonlySet<THREE.Texture> | null {
    this.cancel(s);
    const fills = this.fillsOf(renderer, s, level);
    if (fills.length === 0) this.startOver(s);
    if (fills.length === 0 || formatBlock(s.format) === null) return null;
    const budget = { write: Number.MAX_SAFE_INTEGER, copy: Infinity };
    for (const f of fills) {
      renderer.initTexture(f.next);
      this.fill(renderer, s, f, budget);
    }
    const wrote = Number.MAX_SAFE_INTEGER - budget.write;
    if (wrote > 0) noteFrameTextureUpload(renderer, 'stages', wrote);
    this.copies.send(renderer);
    return this.take(renderer, s, level, fills);
  }

  /** A frame of the changes under way, oldest first. */
  step(renderer: TakeTextureRenderer): void {
    if (this.jobs.size === 0) return;
    const unseen = frameArbiter.unseen;
    const shares = unseen ? STAGE_UNSEEN_SHARES : 1;
    const writeBudget = unseen
      ? STAGE_WRITE_BYTES_A_FRAME * shares
      : frameTextureBudget(renderer, 'stages', STAGE_WRITE_BYTES_A_FRAME, STAGE_WRITE_BYTES_A_FRAME);
    const budget = { write: writeBudget, copy: STAGE_COPY_BYTES_A_FRAME * shares };
    const whole: S[] = [];
    for (const [s, job] of this.jobs) {
      let all = true;
      for (const f of job.fills) {
        // One let go meanwhile is filled for nobody.
        if (isOnGpu(renderer, f.holder)) all = this.fill(renderer, s, f, budget) && f.allocated && all;
      }
      if (all) whole.push(s);
    }
    const wrote = writeBudget - budget.write;
    if (wrote > 0) noteFrameTextureUpload(renderer, 'stages', wrote);
    this.copies.send(renderer);
    const maxExchanges = unseen ? Infinity : STAGE_EXCHANGES_A_FRAME;
    let exchanged = 0;
    for (const s of whole) {
      const job = this.jobs.get(s)!;
      // With nobody left to draw it, it would be let go with nothing to start from but the tail.
      if (!job.fills.some((f) => isOnGpu(renderer, f.holder))) {
        this.cancel(s);
        continue;
      }
      if (exchanged >= maxExchanges) continue;
      exchanged += 1;
      this.jobs.delete(s);
      job.ended('drawn', this.take(renderer, s, job.level, job.fills));
    }
  }

  /**
   * three has made a GPU texture for `t` of `s`, and sent what data there was: with none it is filled from another here,
   * before anything draws from it; and what was sent is let go.
   */
  made(renderer: TakeTextureRenderer, s: S, t: THREE.Texture): void {
    // (Another renderer of the page may have made one for itself.)
    if (this.taking || !isOnGpu(renderer, t)) return;
    const at = this.released.get(s);
    if (at === undefined) {
      if (s.resident < s.tail && s.root.source.dataReady && this.lets(s)) this.letGo(renderer, s, new Set([t]));
      return;
    }
    const own = renderer.backend.get(t).texture as object;
    if (at.filled.get(t) === own) return;
    const from = at.kept ?? [...at.filled].find(([d, had]) => d !== t && renderer.backend.get(d).texture === had)?.[1];
    if (from === undefined) return;
    const block = formatBlock(s.format)!;
    for (let l = s.resident; l < s.sizes.length; l++) {
      const { across, down } = blocksOf(s.sizes[l]!, block);
      this.copies.add(renderer, from, l - s.resident, own, l - s.resident, across * block.width, down * block.height, 0, s.layers);
    }
    this.copies.send(renderer);
    at.filled.set(t, own);
    at.kept?.destroy?.();
    at.kept = null;
  }

  /** `t` leaves `s`, and its GPU texture goes: unless it is the last that has the levels, which stay for who comes next. */
  leaves(renderer: TakeTextureRenderer, s: S, t: THREE.Texture): void {
    const at = this.released.get(s);
    const had = at?.filled.get(t);
    if (at === undefined || had === undefined) return;
    at.filled.delete(t);
    const own = renderer.backend.get(t);
    if (own.texture !== had || this.live(renderer, at)) return;
    // (Out of three's record it outlives `t`.)
    own.texture = undefined;
    at.kept = had;
  }

  /** A GPU texture of `s` was let go by somebody else. */
  lessens(s: S): void {
    if (this.released.has(s)) this.lessened.add(s);
  }

  /** Those whose GPU textures are all gone since this was asked last: they start again from their tail (the caller's `apply`). */
  lost(renderer: TakeTextureRenderer): S[] {
    if (this.lessened.size === 0) return [];
    const gone = [...this.lessened].filter((s) => {
      const at = this.released.get(s);
      return at !== undefined && at.kept === null && !this.live(renderer, at);
    });
    this.lessened.clear();
    for (const s of gone) this.startOver(s);
    return gone;
  }

  /** Whether one of the textures filled still has its GPU texture. */
  private live(renderer: TakeTextureRenderer, at: OnGpu): boolean {
    for (const [t, had] of at.filled) {
      if (isOnGpu(renderer, t) && renderer.backend.get(t).texture === had) return true;
      at.filled.delete(t);
    }
    return false;
  }

  /** `s` is drawn from the data it has, its tail's, from here on. */
  private startOver(s: S): void {
    if (!this.released.has(s)) return;
    this.forget(s);
    s.root.source.dataReady = true;
  }

  /** A stream closed, or drawn from its own data again. */
  forget(s: S): void {
    this.cancel(s);
    this.released.get(s)?.kept?.destroy?.();
    this.released.delete(s);
    this.lessened.delete(s);
  }

  dispose(): void {
    for (const s of [...this.jobs.keys(), ...this.released.keys()]) this.forget(s);
  }

  /** Fill `f.next` within `budget`: true when every level of every layer is there. */
  private fill(renderer: TakeTextureRenderer, s: S, f: Fill, budget: { write: number; copy: number }): boolean {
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

  private topOf(s: S, t: THREE.Texture): number {
    return s.sizes.length - t.mipmaps!.length;
  }

  /** Sends what fits in `bytes` of the level `f` is at: whole layers, else rows of blocks of one. Answers the bytes sent. */
  private writePart(renderer: TakeTextureRenderer, s: S, f: Fill, block: TexelBlock, bytes: number): number {
    if (bytes <= 0) return 0;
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
  private copyLayers(renderer: TakeTextureRenderer, s: S, f: Fill, block: TexelBlock, bytes: number): number {
    if (bytes <= 0) return 0;
    const { across, down } = blocksOf(s.sizes[f.level]!, block);
    const layerBytes = across * down * block.bytes;
    const layers = Math.min(s.layers - f.layer, Math.max(1, Math.floor(bytes / layerBytes)));
    const [from, to] = [renderer.backend.get(f.holder).texture as object, renderer.backend.get(f.next).texture as object];
    this.copies.add(renderer, from, f.level - s.resident, to, f.level - this.topOf(s, f.next), across * block.width, down * block.height, f.layer, layers);
    f.layer += layers;
    return layers * layerBytes;
  }

  /** Draw from the filled textures (answered: those of `s` that are on the GPU still). */
  private take(renderer: TakeTextureRenderer, s: S, level: number, fills: readonly Fill[]): ReadonlySet<THREE.Texture> {
    const taken = new Set<THREE.Texture>();
    this.taking = true;
    try {
      for (const f of fills) {
        if (!isOnGpu(renderer, f.holder)) {
          f.next.dispose();
          continue;
        }
        if (!exchangeGpuTexture(renderer, f.holder, f.next)) takeGpuTexture(renderer, f.holder, f.next);
        taken.add(f.holder);
      }
    } finally {
      this.taking = false;
    }
    s.resident = level;
    if (this.lets(s)) this.letGo(renderer, s, taken);
    return taken;
  }

  /** `s` is drawn from what `filled` have on the GPU: the data of its levels above the tail goes. */
  private letGo(renderer: TakeTextureRenderer, s: S, filled: ReadonlySet<THREE.Texture>): void {
    const { width, height } = s.sizes[s.resident]!;
    const mips = emptyMips(s, s.resident);
    s.root.source.dataReady = false;
    // The image is the source's, which every copy shares.
    s.root.image = isArray(s.root) ? { width, height, depth: s.layers } : { width, height };
    for (const t of holdersOf(s)) {
      t.mipmaps = mips;
      // One that joined while the others filled has the old size: made again and filled when it is drawn next.
      if (filled.has(t) || !isOnGpu(renderer, t)) continue;
      t.dispatchEvent({ type: 'dispose' });
      t.needsUpdate = true;
    }
    for (let l = 0; l < s.tail; l++) {
      const data = s.levels[l]?.data;
      if (data !== null && data !== undefined) giveBack(data);
      s.levels[l] = null;
    }
    this.released.get(s)?.kept?.destroy?.();
    this.released.set(s, { filled: new Map([...filled].map((t) => [t, renderer.backend.get(t).texture as object])), kept: null });
  }
}
