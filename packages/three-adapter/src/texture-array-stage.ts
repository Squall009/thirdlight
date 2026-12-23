/**
 * A streamed texture array's change of levels, spread over frames and kept off the CPU.
 *
 * three makes a texture's storage once, so holding another level means another GPU texture; filled by three it is sent
 * whole in the frame that first draws it. For an array of many layers that is tens of megabytes: a hitch for each
 * level, and the page must keep every level's data for the next change. Here the larger array is made beside the one
 * drawn from, the new level written into it a few layers a frame, the levels held already copied on the GPU, and the
 * finished array exchanged for the old one between two frames (`region-texture.ts` `takeGpuTexture`). Once a level is
 * on the GPU its data is let go; only the mip tail stays on the CPU, so an array whose GPU textures all went can start
 * from it again.
 *
 * Every user that samples an array its own way has a GPU texture of its own (three's copies share only the image), so
 * a change fills one for each that is on the GPU, and one that joins later is filled from another on the GPU.
 */
import * as THREE from 'three';

import { initTextureGuarded, isOnGpu, takeGpuTexture, uploadTextureRegion, type TakeTextureRenderer, type TexelBlock } from './region-texture';
import { formatBlock } from './voxel-slot-files';

/** Bytes of new levels written a frame: about 1 ms of copying on the floor machine's slow cores. */
export const ARRAY_WRITE_BYTES_A_FRAME = 4 * 1024 * 1024;
/** Bytes of held levels copied on the GPU a frame. */
export const ARRAY_COPY_BYTES_A_FRAME = 32 * 1024 * 1024;

/** One level of an array: every layer's data in a row (null: on the GPU only), its size in texels. */
export interface ArrayLevel {
  readonly data: ArrayBufferView | null;
  readonly width: number;
  readonly height: number;
}

/** What a stream shows of itself to have its array changed here. */
export interface StagedArray {
  readonly root: THREE.CompressedArrayTexture;
  readonly copies: ReadonlySet<THREE.Texture>;
  readonly layers: number;
  readonly format: number;
  /** The file's level sizes (0 = largest). */
  readonly sizes: readonly { readonly width: number; readonly height: number }[];
  /** The first level of the mip tail: from it down the data stays on the CPU. */
  readonly tail: number;
  readonly levels: (ArrayLevel | null)[];
  /** The largest level drawn from now. */
  resident: number;
}

/** A larger array being filled for one of the stream's textures. */
interface Fill {
  readonly holder: THREE.CompressedArrayTexture;
  readonly next: THREE.CompressedArrayTexture;
  allocated: boolean;
  /** The file's level being filled and its first layer not filled yet. */
  level: number;
  layer: number;
}

interface Job {
  readonly level: number;
  readonly fills: Fill[];
  readonly ended: (how: StageEnd) => void;
}

/** How a change ended: drawn from, given up, or the device had no room for it. */
export type StageEnd = 'drawn' | 'cancelled' | 'refused';

const EMPTY = new Uint8Array(0);
const holdersOf = (s: StagedArray): THREE.CompressedArrayTexture[] => [s.root, ...(s.copies as ReadonlySet<THREE.CompressedArrayTexture>)];

/** An array of `s` from `level` down with no data behind it, read as `like` reads it. */
function emptyArray(s: StagedArray, level: number, like: THREE.Texture): THREE.CompressedArrayTexture {
  const top = s.sizes[level]!;
  const t = new THREE.CompressedArrayTexture(emptyMips(s, level), top.width, top.height, s.layers, s.format as THREE.CompressedPixelFormat, like.type as THREE.TextureDataType);
  t.name = like.name;
  // The GPU format follows the colour space.
  t.colorSpace = like.colorSpace;
  t.generateMipmaps = false;
  t.flipY = false;
  t.source.dataReady = false;
  t.needsUpdate = true;
  return t;
}

function emptyMips(s: StagedArray, level: number): THREE.CompressedTexture['mipmaps'] {
  return s.sizes.slice(level).map((z) => ({ data: EMPTY, width: z.width, height: z.height })) as unknown as THREE.CompressedTexture['mipmaps'];
}

export class ArrayStages {
  private readonly jobs = new Map<StagedArray, Job>();
  /** Streams drawn from arrays with no data on the CPU, and which of their textures are filled. */
  private readonly released = new Map<StagedArray, Set<THREE.Texture>>();

  /** Whether `s` can change here: its GPU format is one written by blocks, and something draws it already. */
  ready(renderer: TakeTextureRenderer, s: StagedArray): boolean {
    return formatBlock(s.format) !== null && holdersOf(s).some((t) => isOnGpu(renderer, t));
  }

  /** Begin filling arrays from `level` (its data in `s.levels`) down; `ended` is called once, when it is drawn from or given up. */
  begin(renderer: TakeTextureRenderer, s: StagedArray, level: number, ended: (how: StageEnd) => void): void {
    const fills = holdersOf(s).filter((t) => isOnGpu(renderer, t)).map((holder): Fill => ({ holder, next: emptyArray(s, level, holder), allocated: false, level, layer: 0 }));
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

  /** Give up a change under way (the arrays drawn from stay). */
  cancel(s: StagedArray, how: StageEnd = 'cancelled'): void {
    const job = this.jobs.get(s);
    if (job === undefined) return;
    this.jobs.delete(s);
    for (const f of job.fills) f.next.dispose();
    job.ended(how);
  }

  /** Hold only the levels from `level` down, now: smaller arrays filled from the ones drawn, on the GPU alone. False: nothing of it is on the GPU. */
  drop(renderer: TakeTextureRenderer, s: StagedArray, level: number): boolean {
    this.cancel(s);
    if (!this.ready(renderer, s)) return false;
    const fills = holdersOf(s).filter((t) => isOnGpu(renderer, t)).map((holder): Fill => ({ holder, next: emptyArray(s, level, holder), allocated: true, level, layer: 0 }));
    for (const f of fills) {
      renderer.initTexture(f.next);
      this.fill(renderer, s, f, { write: Infinity, copy: Infinity });
    }
    this.take(renderer, s, level, fills);
    return true;
  }

  /** A frame of the changes under way, oldest first, and the textures that joined a stream with no data to send. */
  step(renderer: TakeTextureRenderer): void {
    const budget = { write: ARRAY_WRITE_BYTES_A_FRAME, copy: ARRAY_COPY_BYTES_A_FRAME };
    for (const [s, job] of [...this.jobs]) {
      if (budget.write <= 0 || budget.copy <= 0) break;
      let whole = true;
      for (const f of job.fills) {
        // One let go meanwhile is filled for nobody.
        if (isOnGpu(renderer, f.holder)) whole = this.fill(renderer, s, f, budget) && f.allocated && whole;
      }
      if (!whole) continue;
      this.jobs.delete(s);
      this.take(renderer, s, job.level, job.fills);
      job.ended('drawn');
    }
    for (const [s, filled] of this.released) this.fillJoined(renderer, s, filled);
  }

  /** Whether every GPU texture of a stream with no data on the CPU is gone: it starts again from its tail (the caller's `apply`). */
  lost(renderer: TakeTextureRenderer, s: StagedArray): boolean {
    const filled = this.released.get(s);
    if (filled === undefined) return false;
    for (const t of filled) if (!isOnGpu(renderer, t)) filled.delete(t);
    if (filled.size > 0) return false;
    this.forget(s);
    s.root.source.dataReady = true;
    return true;
  }

  /** A stream closed, or drawn from its own data again. */
  forget(s: StagedArray): void {
    this.cancel(s);
    this.released.delete(s);
  }

  dispose(): void {
    for (const s of [...this.jobs.keys()]) this.cancel(s);
    this.released.clear();
  }

  /** Fill `f.next` within `budget`: true when every level of every layer is there. */
  private fill(renderer: TakeTextureRenderer, s: StagedArray, f: Fill, budget: { write: number; copy: number }): boolean {
    const block = formatBlock(s.format)!;
    while (f.level < s.sizes.length) {
      const z = s.sizes[f.level]!;
      const w = Math.ceil(z.width / block.width);
      const h = Math.ceil(z.height / block.height);
      const layerBytes = w * h * block.bytes;
      // What is drawn from already is copied on the GPU; only a level above it is sent.
      const kind = f.level >= s.resident ? 'copy' : 'write';
      if (budget[kind] <= 0) return false;
      const layers = Math.min(s.layers - f.layer, Math.max(1, Math.floor(budget[kind] / layerBytes)));
      if (kind === 'copy') this.copy(renderer, f.holder, f.level - s.resident, f.next, f.level - this.topOf(s, f.next), w * block.width, h * block.height, f.layer, layers);
      else this.write(renderer, s, f, block, layerBytes, layers);
      budget[kind] -= layers * layerBytes;
      f.layer += layers;
      if (f.layer < s.layers) return false;
      f.layer = 0;
      f.level += 1;
    }
    return true;
  }

  private topOf(s: StagedArray, t: THREE.CompressedArrayTexture): number {
    return s.sizes.length - t.mipmaps.length;
  }

  private write(renderer: TakeTextureRenderer, s: StagedArray, f: Fill, block: TexelBlock, layerBytes: number, layers: number): void {
    const m = s.levels[f.level]!;
    const data = m.data!;
    const part = new Uint8Array(data.buffer, data.byteOffset + f.layer * layerBytes, layers * layerBytes);
    uploadTextureRegion(renderer, f.next, part, { x: 0, y: 0, z: f.layer, width: m.width, height: m.height, depth: layers }, 0, f.level - this.topOf(s, f.next), block);
  }

  private copy(renderer: TakeTextureRenderer, from: THREE.Texture, fromLevel: number, to: THREE.Texture, toLevel: number, width: number, height: number, layer: number, layers: number): void {
    renderer.copyTextureToTexture(from, to, new THREE.Box3(new THREE.Vector3(0, 0, layer), new THREE.Vector3(width, height, layer + layers)), new THREE.Vector3(0, 0, layer), fromLevel, toLevel);
  }

  /** Draw from the filled arrays, and let the data of the levels above the tail go. */
  private take(renderer: TakeTextureRenderer, s: StagedArray, level: number, fills: readonly Fill[]): void {
    const filled = new Set<THREE.Texture>();
    for (const f of fills) {
      if (!isOnGpu(renderer, f.holder)) {
        f.next.dispose();
        continue;
      }
      takeGpuTexture(renderer, f.holder, f.next);
      filled.add(f.holder);
    }
    s.resident = level;
    const top = s.sizes[level]!;
    const mips = emptyMips(s, level);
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
    for (let l = 0; l < s.tail; l++) s.levels[l] = null;
    this.released.set(s, filled);
  }

  /** A texture that joined since is made at the size drawn and filled from one that is. */
  private fillJoined(renderer: TakeTextureRenderer, s: StagedArray, filled: Set<THREE.Texture>): void {
    if (filled.size > s.copies.size) return;
    for (const t of holdersOf(s)) {
      // The shared original is drawn by few: it is filled only where something put it on the GPU.
      if (filled.has(t) || (t === s.root && !isOnGpu(renderer, t))) continue;
      const donor = [...filled].find((d) => isOnGpu(renderer, d));
      if (donor === undefined) return;
      renderer.initTexture(t);
      const block = formatBlock(s.format)!;
      for (let l = s.resident; l < s.sizes.length; l++) {
        const z = s.sizes[l]!;
        this.copy(renderer, donor, l - s.resident, t, l - s.resident, Math.ceil(z.width / block.width) * block.width, Math.ceil(z.height / block.height) * block.height, 0, s.layers);
      }
      filled.add(t);
    }
  }
}
