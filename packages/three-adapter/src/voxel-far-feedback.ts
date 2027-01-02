/**
 * The far field's visibility feedback on WebGPU: what its nodes were seen
 * at, for the far tree's selection where the world runs (far-seen.ts), read
 * back a frame or two late and never waited for.
 *
 * - **The reduction.** Right after the visibility pass (voxel-far-visibility.ts)
 *   has drawn its target, two compute dispatches in one pass: the first
 *   clears a storage buffer of two words a brick region of the atlas, the
 *   second reads the target a texel every {@link FAR_FEEDBACK_PIXEL_STEP}
 *   pixels a side and, where it holds a hit, adds one to its brick's count
 *   and keeps the nearest view depth (`atomicMin` on the depth's bits: a
 *   positive float orders as its bits). Per brick, not per node: the texel
 *   names the brick, and the region's node is known here, so the GPU needs
 *   no table of its own.
 * - **A round is a frame.** The pictures of a split screen draw their far
 *   fields one after the other into the one target, and each is reduced
 *   into the same buffer before the next is drawn: a node's pixels are those
 *   of all of them, its depth the nearest player's.
 * - **The readback.** The buffer is copied for reading in the same turn
 *   (three's `getArrayBufferAsync`: the copy is submitted when it is asked
 *   for, after the dispatches), and mapped whenever the GPU gets there. It is
 *   read where it is mapped, in one buffer kept for every round: a wide atlas
 *   has hundreds of kilobytes, and a new block of them for each round was the
 *   largest part of what a page had its browser clean up behind it. A
 *   round is made only while none is out, at most every
 *   {@link FAR_FEEDBACK_EVERY_FRAMES} frames. Nothing in the frame waits
 *   for it, nor for the passes' programs: no round is made before they are
 *   built, once for whatever target and size of the atlas come later.
 * - **Versions.** Regions change hands as nodes come and go. Each region's
 *   owner is stamped with the far view's version when it was given
 *   ({@link FarRegionOwners}); a round carries the version and the atlas's
 *   shape of the frame it reduced, and a region given since (or given
 *   back) is left out of it: a late result never speaks for a node drawn
 *   after it.
 */
import type * as THREE from 'three';
import * as TSLTyped from 'three/tsl';
import { ReadbackBuffer, StorageBufferAttribute } from 'three/webgpu';
import { DISTANCE_BRICK_SIDE, FAR_SEEN_STRIDE, mipNodeKey, VOXEL_SIZE_M, type FarSeenWire, type MipNode } from '@thirdlight/voxel';

import { dropPass, passesReady } from './compute-passes';
import { releaseReadback, releaseStorage } from './dispose';
import { readbackOwner } from './frame-parts';
import type { N } from './effects-tsl';
import { texelTexture } from './texel-texture-node';
import { FAR_VIS_FACE_SCALE, type FramePass } from './voxel-far-visibility';

const TSL: N = TSLTyped;

/** Frames between two rounds at most (at 30 Hz about 7 rounds a second, each a frame or two late). */
export const FAR_FEEDBACK_EVERY_FRAMES = 4;

/** Minimum milliseconds between two rounds (~8 Hz at high frame rates). */
export const FAR_FEEDBACK_MIN_MS = 125;

/**
 * Pixels a side one reduction thread stands for: a node that shows over a few pixels is met, and a quarter of
 * the threads and atomics of reading every pixel are spent.
 */
export const FAR_FEEDBACK_PIXEL_STEP = 2;

/** The page flag for comparisons: `?farFeedback=off` makes no rounds (the selection by screen error alone). */
export const FAR_FEEDBACK_URL_PARAM = 'farFeedback';

/** Whether a page's query string leaves the far field's visibility feedback on (anything but `off`). */
export function farFeedbackFromUrl(search: string): boolean {
  return new URLSearchParams(search).get(FAR_FEEDBACK_URL_PARAM) !== 'off';
}

/** A brick's nearest depth before anything was hit there: +infinity's bits (every depth's bits are below them). */
export const FAR_FEEDBACK_NO_DEPTH = 0x7f800000;

/** Threads a side of the reduction's workgroups, and of the clear's one row. */
const GROUP_SIDE = 8;
const CLEAR_GROUP = 64;

/** A brick region's place in the feedback buffer, from its place in the atlas (regions along each axis `dims`). */
export function farFeedbackIndex(b: readonly [number, number, number], dims: readonly [number, number, number]): number {
  return b[0] + dims[0] * (b[1] + dims[1] * b[2]);
}

/** A hit's brick (the visibility texel's first float, voxel-far-visibility.ts `farHitBrick`) to its atlas region in bricks (null: none held). */
export type FarHitRegion = (brick: number) => readonly [number, number, number] | null;

/**
 * The reduction on the CPU (what the compute pass does, for tests and the in-page check): per brick region two
 * words, the hit texels counted (one a {@link FAR_FEEDBACK_PIXEL_STEP} a side) and the nearest view depth's bits.
 * `texels` RGBA floats, row by row from the top; `into` the words of the frame's pictures before it.
 */
export function reduceFarVisibility(texels: Float32Array, width: number, height: number, dims: readonly [number, number, number], regionOf: FarHitRegion, step = FAR_FEEDBACK_PIXEL_STEP, into: Uint32Array | null = null): Uint32Array {
  const cap = dims[0] * dims[1] * dims[2];
  const out = into ?? new Uint32Array(cap * 2);
  if (into === null) for (let i = 0; i < cap; i++) out[i * 2 + 1] = FAR_FEEDBACK_NO_DEPTH;
  const bits = new Float32Array(1);
  const asUint = new Uint32Array(bits.buffer);
  for (let y = 0; y < height; y += step) for (let x = 0; x < width; x += step) {
    const o = (y * width + x) * 4;
    if (!(texels[o + 3]! >= FAR_VIS_FACE_SCALE - 0.5)) continue;
    const b = regionOf(Math.round(texels[o]!));
    if (b === null || b[0] >= dims[0] || b[1] >= dims[1] || b[2] >= dims[2]) continue;
    const k = farFeedbackIndex(b, dims);
    out[k * 2]!++;
    bits[0] = Math.max(0, -texels[o + 2]!);
    if (asUint[0]! < out[k * 2 + 1]!) out[k * 2 + 1] = asUint[0]!;
  }
  return out;
}

const _depthBits = new Uint32Array(1);
const _depthFloat = new Float32Array(_depthBits.buffer);

interface RegionOwner {
  readonly node: MipNode;
  readonly nodeId: number;
  readonly since: number;
  readonly bx: number;
  readonly by: number;
  readonly bz: number;
}

/**
 * Who holds each brick region of the atlas, and since which version of the far view: a round reduced at version
 * `v` speaks only for regions given at or before `v` and still held.
 */
export class FarRegionOwners {
  private readonly owners = new Map<number, RegionOwner>();
  private readonly nodeIds = new Map<string, number>();
  private readonly nodeRefs: MipNode[] = [];
  private flat: (RegionOwner | undefined)[] = [];
  private flatDx = 0;
  private flatDy = 0;
  private flatDz = 0;
  private accPass = new Uint32Array(64);
  private accPixels = new Uint32Array(64);
  private accNearest = new Float32Array(64);
  private readonly accOrder: number[] = [];
  private passId = 0;
  /** Bumped by the far view once a change of its nodes is applied. */
  version = 0;

  /** A node's regions (texel origins) are its from this version on. */
  give(node: MipNode, regions: readonly THREE.Vector3[]): void {
    const key = mipNodeKey(node);
    let nodeId = this.nodeIds.get(key);
    if (nodeId === undefined) {
      nodeId = this.nodeRefs.length;
      this.nodeIds.set(key, nodeId);
      this.nodeRefs.push(node);
    }
    const S = DISTANCE_BRICK_SIDE;
    const { owners, flat, flatDx, flatDy, flatDz, version } = this;
    for (let i = 0; i < regions.length; i++) {
      const r = regions[i]!;
      const bx = r.x / S;
      const by = r.y / S;
      const bz = r.z / S;
      const entry: RegionOwner = { node, nodeId, since: version, bx, by, bz };
      owners.set(bx + 256 * by + 65536 * bz, entry);
      if (bx >= 0 && bx < flatDx && by >= 0 && by < flatDy && bz >= 0 && bz < flatDz) {
        flat[bx + flatDx * (by + flatDy * bz)] = entry;
      }
    }
  }

  /** The regions are given back. */
  take(regions: readonly THREE.Vector3[]): void {
    const S = DISTANCE_BRICK_SIDE;
    const { owners, flat, flatDx, flatDy, flatDz } = this;
    for (let i = 0; i < regions.length; i++) {
      const r = regions[i]!;
      const bx = r.x / S;
      const by = r.y / S;
      const bz = r.z / S;
      owners.delete(bx + 256 * by + 65536 * bz);
      if (bx >= 0 && bx < flatDx && by >= 0 && by < flatDy && bz >= 0 && bz < flatDz) {
        flat[bx + flatDx * (by + flatDy * bz)] = undefined;
      }
    }
  }

  get size(): number {
    return this.owners.size;
  }

  private syncFlat(dx: number, dy: number, dz: number): void {
    if (dx === this.flatDx && dy === this.flatDy && dz === this.flatDz) return;
    const flat = new Array<RegionOwner | undefined>(dx * dy * dz);
    for (const o of this.owners.values()) {
      if (o.bx >= 0 && o.bx < dx && o.by >= 0 && o.by < dy && o.bz >= 0 && o.bz < dz) {
        flat[o.bx + dx * (o.by + dy * o.bz)] = o;
      }
    }
    this.flat = flat;
    this.flatDx = dx;
    this.flatDy = dy;
    this.flatDz = dz;
  }

  private ensureAcc(count: number): void {
    if (this.accPass.length >= count) return;
    let size = this.accPass.length;
    while (size < count) size *= 2;
    this.accPass = new Uint32Array(size);
    this.accPixels = new Uint32Array(size);
    this.accNearest = new Float32Array(size);
    this.passId = 0;
  }

  /**
   * A reduced buffer (two words a region, {@link reduceFarVisibility}'s layout) as the far field's round: each node
   * its pixels (the counted texels × the step's square) and its nearest depth in cells; regions given after
   * `version` or no longer held are left out (`stale` counts them).
   */
  round(data: Uint32Array, dims: readonly [number, number, number], version: number, step: number, round: number, farSeq: number): { wire: FarSeenWire; stale: number; bricks: number } {
    const dx = dims[0];
    const dy = dims[1];
    const dz = dims[2];
    const cap = Math.min(Math.floor(data.length / 2), dx * dy * dz);
    this.syncFlat(dx, dy, dz);
    this.ensureAcc(this.nodeRefs.length);
    if (this.passId === 0xffffffff) {
      this.accPass.fill(0);
      this.passId = 0;
    }
    const pass = ++this.passId;
    const { flat, accPass, accPixels, accNearest, accOrder } = this;
    accOrder.length = 0;
    const step2 = step * step;
    let stale = 0;
    let bricks = 0;
    for (let k = 0, i = 0; k < cap; k++, i += 2) {
      const n = data[i]!;
      if (n === 0) continue;
      const o = flat[k];
      if (o === undefined || o.since > version) {
        stale++;
        continue;
      }
      bricks++;
      _depthBits[0] = data[i + 1]!;
      const d = _depthFloat[0]!;
      const id = o.nodeId;
      const px = n * step2;
      if (accPass[id] !== pass) {
        accPass[id] = pass;
        accPixels[id] = px;
        accNearest[id] = d;
        accOrder.push(id);
      } else {
        accPixels[id] = accPixels[id]! + px;
        if (d < accNearest[id]!) accNearest[id] = d;
      }
    }
    const flatOut = new Array<number>(accOrder.length * FAR_SEEN_STRIDE);
    for (let j = 0, w = 0; j < accOrder.length; j++, w += FAR_SEEN_STRIDE) {
      const id = accOrder[j]!;
      const node = this.nodeRefs[id]!;
      flatOut[w] = node.level;
      flatOut[w + 1] = node.nx;
      flatOut[w + 2] = node.ny;
      flatOut[w + 3] = node.nz;
      flatOut[w + 4] = accPixels[id]!;
      flatOut[w + 5] = accNearest[id]! / VOXEL_SIZE_M;
    }
    if (flatOut.length !== accOrder.length * FAR_SEEN_STRIDE) throw new Error('far feedback: a node took the wrong number of words');
    return { wire: { round, farSeq, nodes: flatOut }, stale, bricks };
  }
}

/** A region's origin (texels) as the texel's packed brick. */

/** What the feedback dispatches and reads back with (three's WebGPU renderer). */
export interface FarFeedbackRenderer {
  compute(nodes: unknown): unknown;
  getArrayBufferAsync(attribute: unknown, target: unknown, offset?: number, count?: number): Promise<unknown>;
  readRenderTargetPixelsAsync?(target: THREE.RenderTarget, x: number, y: number, width: number, height: number): Promise<ArrayBufferView>;
}

/** The atlas as a round needs it: its regions along each axis and the far view's version. */
export interface FarFeedbackAtlas {
  readonly dims: readonly [number, number, number];
  readonly version: number;
  /** The far view's last applied far event ({@link FarSeenWire.farSeq}). */
  readonly farSeq: number;
  /** A hit's brick to its region, as the page stores hold it now (the in-page check's CPU reduction). */
  readonly regionOf: FarHitRegion;
}

/** A round read back: the buffer as reduced and what it was reduced at (the in-page check adds the CPU's reduction). */
export interface FarFeedbackResult {
  readonly round: number;
  /** Where it is mapped: gone once the round was taken. */
  readonly data: Uint32Array;
  readonly atlas: FarFeedbackAtlas;
  /** Frames drawn between the dispatch and the readback. */
  readonly frames: number;
  readonly ms: number;
  /** The CPU's reduction of the same target (only when a check was asked for). */
  readonly cpu?: Uint32Array;
}

/** A round whose frame is still being drawn. */
interface OpenRound {
  readonly at: FarFeedbackAtlas;
  readonly regions: number;
  /** The targets reduced so far, read back beside it (null: no check was asked for). */
  readonly targets: Promise<{ readonly texels: Float32Array; readonly width: number; readonly height: number }>[] | null;
}

/** A frame of one picture. */
const WHOLE_FRAME: FramePass = { first: true, last: true };

/** The reduction and its readback for one far view's visibility target. */
export class FarFeedback {
  private buffer: StorageBufferAttribute | null = null;
  private words = 0;
  /** What every round is read back in (null: none since the buffer has its size). */
  private answer: ReadbackBuffer | null = null;
  /** What the passes write and read, as they bind it. */
  private counts: N = null;
  private seen: N = null;
  private clearPass: N = null;
  private reducePass: N = null;
  private readonly size = { width: TSL.uniform(1, 'uint'), height: TSL.uniform(1, 'uint'), dimX: TSL.uniform(1, 'uint'), dimY: TSL.uniform(1, 'uint'), regions: TSL.uniform(0, 'uint') };
  private out = false;
  private open: OpenRound | null = null;
  private frames = 0;
  private round = 0;
  private lastRoundAt = Number.NEGATIVE_INFINITY;
  /** Ask for the target's own pixels beside the next round (an e2e compares the GPU's reduction with the CPU's). */
  checkNext = false;
  readonly stats = { rounds: 0, readBack: 0, failed: 0, lastFrames: 0, lastMs: 0 };

  /**
   * `hitRegion` reads a hit's region on the GPU (TSL): its brick (the texel's first float) to its region in bricks
   * and whether one is held (`FarBrickTextures.hitRegion`).
   */
  constructor(
    private readonly onResult: (r: FarFeedbackResult) => void,
    private readonly hitRegion: (brick: N) => { region: N; held: N },
    readonly step = FAR_FEEDBACK_PIXEL_STEP,
    private readonly minIntervalMs = 0,
    private readonly now: () => number = () => performance.now(),
  ) {}

  /** GPU bytes of the buffer. */
  get gpuBytes(): number {
    return this.words * 4;
  }

  /** After a visibility pass into `target` (its size the picture's), which of its frame's: a round when one is due and none is out. */
  frame(renderer: FarFeedbackRenderer, target: THREE.RenderTarget, atlas: FarFeedbackAtlas, of: FramePass = WHOLE_FRAME): void {
    if (of.first) {
      // (The last frame's last picture was not drawn: what the others saw is a round too.)
      this.send(renderer);
      this.frames++;
      this.begin(renderer, target, atlas);
    }
    if (this.open === null) return;
    this.reduce(renderer, target, this.open, of.first);
    if (of.last) this.send(renderer);
  }

  /** A round for the frame that begins now, when one is due and may be made. */
  private begin(renderer: FarFeedbackRenderer, target: THREE.RenderTarget, atlas: FarFeedbackAtlas): void {
    if (this.out || this.frames % FAR_FEEDBACK_EVERY_FRAMES !== 0) return;
    const t = this.now();
    if (this.minIntervalMs > 0 && t - this.lastRoundAt < this.minIntervalMs) return;
    const regions = atlas.dims[0] * atlas.dims[1] * atlas.dims[2];
    if (regions === 0) return;
    if (regions * 2 > this.words) this.allocate(renderer, regions * 2);
    if (this.reducePass === null) this.makePasses(target.texture);
    if (!passesReady(renderer, [this.clearPass, this.reducePass])) return;
    this.lastRoundAt = t;
    this.size.dimX.value = atlas.dims[0];
    this.size.dimY.value = atlas.dims[1];
    this.size.regions.value = regions;
    this.clearPass.dispatchSize = [Math.ceil((regions * 2) / CLEAR_GROUP), 1, 1];
    const at = { dims: [atlas.dims[0], atlas.dims[1], atlas.dims[2]] as const, version: atlas.version, farSeq: atlas.farSeq, regionOf: atlas.regionOf };
    this.open = { at, regions, targets: this.checkNext && renderer.readRenderTargetPixelsAsync !== undefined ? [] : null };
    this.checkNext = false;
  }

  /** A picture's hits into the round (`clear`: its first). */
  private reduce(renderer: FarFeedbackRenderer, target: THREE.RenderTarget, open: OpenRound, clear: boolean): void {
    const { width, height } = target;
    this.seen.value = target.texture;
    this.size.width.value = width;
    this.size.height.value = height;
    this.reducePass.dispatchSize = [Math.ceil(Math.ceil(width / this.step) / GROUP_SIDE), Math.ceil(Math.ceil(height / this.step) / GROUP_SIDE), 1];
    void renderer.compute(clear ? [this.clearPass, this.reducePass] : [this.reducePass]);
    // (The copy is submitted now: the next picture is drawn over it.)
    open.targets?.push(
      readbackOwner('farFeedback', () => renderer.readRenderTargetPixelsAsync!(target, 0, 0, width, height)).then((px) => ({ texels: new Float32Array(px.buffer, px.byteOffset, width * height * 4), width, height })),
    );
  }

  /** The frame's pictures are all in: the round is read back. */
  private send(renderer: FarFeedbackRenderer): void {
    if (this.open === null) return;
    const { at, regions, targets } = this.open;
    this.open = null;
    const buffer = this.buffer!;
    const round = ++this.round;
    const t0 = performance.now();
    const f0 = this.frames;
    this.out = true;
    this.stats.rounds++;
    const answer = (this.answer ??= new ReadbackBuffer(this.words * 4));
    // The copy is submitted now, in the queue after the dispatches and before the next frame.
    const read = readbackOwner('farFeedback', () => renderer.getArrayBufferAsync(buffer, answer, 0, regions * 2 * 4));
    Promise.all([read, targets === null ? null : Promise.all(targets)]).then(
      ([, seen]) => {
        this.out = false;
        // (Let go of meanwhile.)
        if (answer.buffer === null) return;
        this.stats.readBack++;
        this.stats.lastFrames = this.frames - f0;
        this.stats.lastMs = performance.now() - t0;
        const cpu = seen?.reduce<Uint32Array | null>((into, { texels, width, height }) => reduceFarVisibility(texels, width, height, at.dims, at.regionOf, this.step, into), null) ?? undefined;
        this.onResult({ round, data: new Uint32Array(answer.buffer, 0, regions * 2), atlas: at, frames: this.stats.lastFrames, ms: this.stats.lastMs, ...(cpu !== undefined ? { cpu } : {}) });
        answer.release();
      },
      () => {
        this.out = false;
        this.stats.failed++;
        // It may still wait for what will not come: the next round takes another.
        this.letGo(answer);
      },
    );
  }

  /** `answer` is read back into no more. */
  private letGo(answer: ReadbackBuffer | null): void {
    if (this.answer === answer) this.answer = null;
    if (answer !== null) releaseReadback(answer);
  }

  private allocate(renderer: FarFeedbackRenderer, words: number): void {
    if (this.buffer !== null) releaseStorage(renderer, [this.buffer]);
    this.letGo(this.answer);
    // Room for the atlas to grow a while.
    this.words = Math.max(1024, 2 ** Math.ceil(Math.log2(words)));
    this.buffer = new StorageBufferAttribute(new Uint32Array(this.words), 1);
    if (this.counts === null) this.counts = TSL.storage(this.buffer, 'uint', this.words).toAtomic();
    else this.counts.value = this.buffer;
  }

  private makePasses(texture: THREE.Texture): void {
    const { counts } = this;
    const { width, height, dimX, dimY, regions } = this.size;
    this.clearPass = TSL.Fn(() => {
      const i = TSL.workgroupId.x.mul(CLEAR_GROUP).add(TSL.localId.x);
      TSL.If(i.lessThan(regions.mul(2)), () => {
        TSL.atomicStore(counts.element(i), TSL.select(i.bitAnd(1).equal(1), TSL.uint(FAR_FEEDBACK_NO_DEPTH), TSL.uint(0)));
      });
    })().compute([1, 1, 1], [CLEAR_GROUP]).setName('tl-far-feedback-clear');
    const vis: N = (this.seen = texelTexture(texture));
    const step = this.step;
    this.reducePass = TSL.Fn(() => {
      const x = TSL.workgroupId.x.mul(GROUP_SIDE).add(TSL.localId.x).mul(step);
      const y = TSL.workgroupId.y.mul(GROUP_SIDE).add(TSL.localId.y).mul(step);
      TSL.If(x.lessThan(width).and(y.lessThan(height)), () => {
        const t = vis.load(TSL.ivec2(TSL.int(x), TSL.int(y))).toVar();
        TSL.If(t.w.greaterThanEqual(FAR_VIS_FACE_SCALE - 0.5), () => {
          const hit = this.hitRegion(t.x);
          const r = TSL.uvec3(hit.region).toVar();
          const bx = r.x;
          const by = r.y;
          const k = bx.add(dimX.mul(by.add(dimY.mul(r.z)))).toVar();
          TSL.If(hit.held.and(bx.lessThan(dimX)).and(by.lessThan(dimY)).and(k.lessThan(regions)), () => {
            TSL.atomicAdd(counts.element(k.mul(2)), TSL.uint(1));
            TSL.atomicMin(counts.element(k.mul(2).add(1)), TSL.floatBitsToUint(TSL.max(t.z.negate(), 0)));
          });
        });
      });
    })().compute([1, 1, 1], [GROUP_SIDE, GROUP_SIDE]).setName('tl-far-feedback');
  }

  dispose(renderer: FarFeedbackRenderer): void {
    dropPass(this.clearPass);
    dropPass(this.reducePass);
    this.clearPass = this.reducePass = this.counts = this.seen = null;
    if (this.buffer !== null) releaseStorage(renderer, [this.buffer]);
    this.letGo(this.answer);
    this.buffer = null;
    this.words = 0;
    this.open = null;
  }
}

/** A round's texels the GPU and the CPU reduction disagree on (the in-page check; 0 is the pass). */
export function farFeedbackMismatch(gpu: Uint32Array, cpu: Uint32Array): { regions: number; hits: number; cpuHits: number; differ: number } {
  let hits = 0;
  let cpuHits = 0;
  let differ = 0;
  const n = Math.min(gpu.length, cpu.length) / 2;
  for (let k = 0; k < n; k++) {
    hits += gpu[k * 2]!;
    cpuHits += cpu[k * 2]!;
    if (gpu[k * 2] !== cpu[k * 2] || (cpu[k * 2]! > 0 && gpu[k * 2 + 1] !== cpu[k * 2 + 1])) differ++;
  }
  return { regions: n, hits, cpuHits, differ };
}
