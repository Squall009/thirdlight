/**
 * What a voxel world's two far field draws share (voxel-far-mesh.ts draws
 * nodes as meshes, voxel-far-bricks.ts ray marches them as distance
 * bricks): the depth they write past the camera's far plane, and the near
 * cover that hides them where the near field draws. Both draws write the
 * same depth for the same distance, so meshes, bricks and the near field
 * sort against each other wherever they meet.
 */
import * as THREE from 'three';
import * as TSLTyped from 'three/tsl';
import { COPY_LEVEL_FADE_S } from '@thirdlight/project-model';
import { NEAR_COVER_EDGE, NEAR_COVER_HIDDEN, NEAR_LEVEL_NONE, VOXEL_SIZE_M, type ChunkGrid, type FloatingOrigin, type NearCoverWire, type ViewPartWire } from '@thirdlight/voxel';

import { ditherThreshold } from './dither-fade';
import type { N } from './effects-tsl';
import { farClipZOf, farNdcDepthOf, pushedClipZ } from './far-depth';
import { freshTexture, uploadTextureRegion, type RegionUploadRenderer } from './region-texture';
import { texelTexture3D } from './texel-texture-node';
import { MOST_VIEWS } from './view-cull';
import { viewNumberOf } from './view-hidden';
import { ChunkFades, FADE_TICKS, FADE_TICKS_PER_S, fadeClock, fadeStamp, type ChunkAt } from './voxel-near-fades';
import { NearParts } from './voxel-near-parts';

const TSL: N = TSLTyped;
const { Fn, abs, cameraFar, cameraNear, cameraPosition, cameraProjectionMatrix, clamp, float, floor, int, ivec3, max, min, mod, positionView, positionWorld, renderGroup, select, step, uniform, vec2, vec3, vec4 } = TSL;

/** The camera's own normalized depth (NDC z) of a distance `x` along the view axis (standard, reversed and either range alike). */
function cameraNdc(x: N): N {
  const A = cameraProjectionMatrix.element(2).z;
  const B = cameraProjectionMatrix.element(3).z;
  return A.negate().add(B.div(x));
}

/** A far draw's normalized depth (NDC z) of a point `viewZ` metres along the view axis (negative in front): far-depth.ts. */
export function farNdcDepth(viewZ: N): N {
  return farNdcDepthOf(viewZ, cameraProjectionMatrix.element(2).z, cameraProjectionMatrix.element(3).z, cameraFar);
}

/**
 * A far draw's clip position (its material's `vertexNode`): the camera's
 * projection with {@link farNdcDepth} as its depth, so a far vertex is never
 * clipped by the camera's far plane.
 */
export function farClipPosition(cover?: FarCover): N {
  return Fn(() => {
    const clip = cameraProjectionMatrix.mul(vec4(positionView, 1)).toVar();
    const viewZ = cover === undefined ? positionView.z : cover.behindNear(positionWorld, positionView.z);
    return vec4(clip.x, clip.y, farClipZ(viewZ, clip.w), clip.w);
  })();
}

/** {@link farClipZOf} with the camera drawing now. */
function farClipZ(viewZ: N, w: N): N {
  return farClipZOf(viewZ, w, cameraProjectionMatrix.element(2).z, cameraProjectionMatrix.element(3).z, cameraFar);
}

/** How far behind its distance a far draw writes over ground the near field draws: a hair, so the near field's own water is in front where both are drawn. */
const OWN_DEPTH_PUSH = 1.0005;

/**
 * A far draw's clip position where some of it lies among what the near field draws: there (`onNear`, a bool node, the
 * same at a face's every corner) it writes the camera's own depth, a hair behind its place, and is hidden by the near
 * field's ground exactly where that stands in front of it; elsewhere {@link farClipPosition}'s, behind the near field
 * and level with the far one's.
 */
export function farClipPositionBeside(onNear: N): N {
  return Fn(() => {
    const clip = cameraProjectionMatrix.mul(vec4(positionView, 1)).toVar();
    const own = pushedClipZ(clip.w, cameraProjectionMatrix.element(2).z, cameraProjectionMatrix.element(3).z, OWN_DEPTH_PUSH);
    return vec4(clip.x, clip.y, select(onNear, own, farClipZ(positionView.z, clip.w)), clip.w);
  })();
}

/**
 * {@link farNdcDepth} as a fragment's depth (window depth 0–1): WebGPU's NDC
 * depth is already 0–1, WebGL 2's runs −1–1 (told apart by the near plane's).
 */
export function farFragmentDepth(viewZ: N): N {
  const ndc = farNdcDepth(viewZ);
  return select(cameraNdc(cameraNear).lessThan(-0.5), ndc.mul(0.5).add(0.5), ndc);
}

/** The name a program gives the view z {@link FarCover.behindNear} answers: a program that holds it writes a depth pushed behind the near field. */
export const BEHIND_NEAR_NAME = 'farBehindNear';

/**
 * Chunks a view ray is followed through past a far hit in the near field's edge ring before the near cover's box ends
 * it instead. The ring is one chunk thick, so a ray from among the drawn chunks is out of it in one or two.
 */
const NEAR_RUN_CHUNKS = 5;

/**
 * Where a view ray leaves the near field: the ray from `eye` through `hit`, both in chunks from the near cover's corner,
 * followed from the chunk the hit lies in to the first one the near field does not draw or to the end of the cover's
 * `size` chunks. `drawn`: whether the near field draws a chunk (whole numbers from the corner; it may be asked for one
 * just past the cover, and answer either way). Answered as a multiple of the hit's distance, 1 or more: what the near
 * field draws on this ray from the hit's chunk on is nearer than that.
 *
 * One expression without a loop: the tests work out these nodes as the GPU does, and each step is made only where the
 * one before it stayed among the drawn chunks.
 */
export function nearRunEnd(eye: N, hit: N, size: N, drawn: (chunk: N) => N): N {
  const along = hit.sub(eye);
  // By axis: 1 where the ray goes up it, 0 where it goes down it.
  const up = step(vec3(0), along);
  const by = up.mul(2).sub(1);
  // An axis the ray keeps still on is given a hair of its own, so its borders lie past every other's.
  const perHit = float(1).div(along.add(by.mul(1e-6)));
  const least = (v: N): N => min(min(v.x, v.y), v.z);
  const boxEnd = least(up.mul(size).sub(eye).mul(perHit));
  let chunk = floor(hit);
  let border = chunk.add(up).sub(eye).mul(perHit);
  const left: { readonly at: N; readonly out: N }[] = [];
  for (let i = 0; i < NEAR_RUN_CHUNKS; i++) {
    const at = least(border);
    const crossed = step(border, vec3(at));
    chunk = chunk.add(by.mul(crossed));
    border = border.add(abs(perHit).mul(crossed));
    left.push({ at, out: drawn(chunk).not() });
  }
  return min(boxEnd, left.reduceRight((end, l) => select(l.out, l.at, end), boxEnd));
}

/**
 * Bytes of a chunk in the cover's texture: what the near field hides there, whether it draws it at level 0, and its
 * fade: when it began (`fadeStamp`; 0: none), and whether the chunk goes.
 */
export const COVER_TEXEL_BYTES = 4;

/**
 * How far in front of its own place a far hit is drawn over a chunk that fades: by as much as the two surfaces lie
 * apart across them (metres, about a cell of the far field's 1 m), which is more along a ray that grazes them, but by no
 * more than this share of the way there, so that what stands before the ground is hidden only close to it.
 */
const FAR_BESIDE_NEAR_M = 1;
const FAR_AHEAD_SHARE = 0.08;
/** How far under a far surface the chunk it belongs to is looked up (metres). */
const FADE_UNDER_M = 0.5;

/** The cover's texture is made in whole steps of this many chunks a side: a cover a chunk longer than the last still fits. */
const COVER_ROOM_CHUNKS = 8;

/** Where one near field draws: the whole world's, or a view's part of it. */
class OwnCover {
  /**
   * Whether it has been sent yet. Before that it answers "nothing drawn here" everywhere, which is not a mask: read as
   * one, every stamped model and plant would be first seen with no place and fade in once the first cover came.
   */
  sent = false;
  /** Its corner (world chunks) and its size (chunks). */
  min: readonly [number, number, number] = [0, 0, 0];
  size: readonly [number, number, number] = [1, 1, 1];
  /** Its chunks as sent (the CPU's copy), and the level each is drawn at (`NearCoverWire.levels`). */
  cells: Uint8Array = new Uint8Array(1);
  levels: Uint8Array = Uint8Array.of(NEAR_LEVEL_NONE);
  /** The chunks it hides the far field in, and its edge ring's. */
  covered = 0;
  edge = 0;
  /** Its texels' slices in the texture: the first, and how many it has room for. */
  slice = 0;
  slices = 1;
  /** As a program reads it: its corner (metres) with its first slice, and its size (none before it is sent, so its slices are not read). */
  readonly at = new THREE.Vector4();
  readonly box = new THREE.Vector3();

  /** What was sent last (null: nothing yet), and the chunks of it that fade. */
  wire: NearCoverWire | null = null;
  readonly fades = new ChunkFades();

  /** `view`: whose part it is (null: everything there is). */
  constructor(readonly view: string | null) {}

  take(sent: NearCoverWire): void {
    this.sent = true;
    this.wire = sent;
    const c = withFades(sent, this.fades);
    this.min = [c.min[0], c.min[1], c.min[2]];
    this.size = [c.size[0], c.size[1], c.size[2]];
    this.cells = c.cells;
    this.levels = c.levels;
    this.box.set(c.size[0], c.size[1], c.size[2]);
    this.covered = this.edge = 0;
    for (let i = 0; i < c.cells.length; i++) {
      const cell = c.cells[i];
      if (cell === NEAR_COVER_HIDDEN) this.covered++;
      else if (cell === NEAR_COVER_EDGE) this.edge++;
    }
  }

  /** Its corner in metres from `origin`'s (a chunk is `edge` cells). */
  place(origin: { readonly x: number; readonly y: number; readonly z: number }, edge: number): void {
    this.at.set((this.min[0] * edge - origin.x) * VOXEL_SIZE_M, (this.min[1] * edge - origin.y) * VOXEL_SIZE_M, (this.min[2] * edge - origin.z) * VOXEL_SIZE_M, this.slice);
  }

  hides(lo: ArrayLike<number>, hi: ArrayLike<number>, chunkM: number): boolean {
    if (this.covered === 0) return false;
    const { size } = this;
    const from = [0, 0, 0];
    const to = [0, 0, 0];
    const origin = [this.at.x, this.at.y, this.at.z];
    for (let a = 0; a < 3; a++) {
      from[a] = Math.floor((lo[a]! - origin[a]!) / chunkM);
      // A box ending on a chunk's face reaches no further.
      to[a] = Math.ceil((hi[a]! - origin[a]!) / chunkM) - 1;
      if (from[a]! < 0 || to[a]! >= size[a]! || to[a]! < from[a]!) return false;
    }
    for (let z = from[2]!; z <= to[2]!; z++) for (let y = from[1]!; y <= to[1]!; y++) for (let x = from[0]!; x <= to[0]!; x++) if (this.cells[x + size[0] * (y + size[1] * z)] !== NEAR_COVER_HIDDEN) return false;
    return true;
  }

  reachFrom(x: number, y: number, z: number, chunkM: number): number | null {
    if (this.covered === 0 && this.edge === 0) return null;
    const { at, size } = this;
    const far = (p: number, lo: number, n: number): number => Math.max(Math.abs(p - lo), Math.abs(p - (lo + n * chunkM)));
    return Math.hypot(far(x, at.x, size[0]), far(y, at.y, size[1]), far(z, at.z, size[2]));
  }

  levelAt(x: number, y: number, z: number, chunkM: number): number | null {
    const { at, size } = this;
    const cx = Math.floor((x - at.x) / chunkM);
    const cy = Math.floor((y - at.y) / chunkM);
    const cz = Math.floor((z - at.z) / chunkM);
    if (cx < 0 || cy < 0 || cz < 0 || cx >= size[0] || cy >= size[1] || cz >= size[2]) return null;
    const v = this.levels[cx + size[0] * (cy + size[1] * cz)]!;
    return v === NEAR_LEVEL_NONE ? null : v;
  }
}

/**
 * A cover with the chunks that fade in it: the far field draws in each of them, as in the edge ring, and one on its way
 * out, which the message no longer holds, is there still (at no level: its models and its water are the far field's).
 */
function withFades(c: NearCoverWire, fades: ChunkFades): NearCoverWire {
  if (fades.size === 0) return c;
  const lo = [...c.min] as [number, number, number];
  const hi = [0, 1, 2].map((a) => c.min[a]! + c.size[a]!);
  for (const { at } of fades.values()) for (let a = 0; a < 3; a++) {
    lo[a] = Math.min(lo[a]!, at[a]!);
    hi[a] = Math.max(hi[a]!, at[a]! + 1);
  }
  const size = [hi[0]! - lo[0], hi[1]! - lo[1], hi[2]! - lo[2]] as const;
  const cells = new Uint8Array(size[0] * size[1] * size[2]);
  const levels = new Uint8Array(cells.length).fill(NEAR_LEVEL_NONE);
  const place = (x: number, y: number, z: number): number => x - lo[0] + size[0] * (y - lo[1] + size[1] * (z - lo[2]));
  for (let z = 0; z < c.size[2]; z++) for (let y = 0; y < c.size[1]; y++) {
    const from = c.size[0] * (y + c.size[1] * z);
    const to = place(c.min[0], y + c.min[1], z + c.min[2]);
    cells.set(c.cells.subarray(from, from + c.size[0]), to);
    levels.set(c.levels.subarray(from, from + c.size[0]), to);
  }
  for (const { at } of fades.values()) cells[place(...at)] = NEAR_COVER_EDGE;
  return { min: lo, size, cells, levels };
}

/** Nothing is drawn near: what a picture reads whose view has no part of the near field yet. */
const NOTHING_NEAR = new OwnCover(null);

/** What three hands a node's update of the render it is for. */
interface Frame {
  readonly camera: THREE.Camera;
}

/**
 * The near cover (where the near field draws, by storage chunk: hidden
 * inside, its edge ring apart): a small 3D texture and its corner and
 * size, which a far draw's fragments test their world position against.
 *
 * While ground streams in the cover changes nearly every frame, so its
 * texture is kept and written over in one piece: a new texture a cover
 * would have every program that reads it bound anew each time. It has room
 * for more chunks than the cover; what lies past the cover's size is an
 * earlier one's and is never read.
 *
 * Each picture of a split screen shows its view's part of the near field
 * ({@link NearParts}), and the far field gives way to that alone. So there is
 * a cover for each part, all in the one texture, each a run of its slices,
 * and a program reads the one of the picture it draws.
 */
export class FarCover {
  /** By chunk from a cover's corner: red what is hidden there (1, the edge ring ½), green 1 where level 0 draws (its liquid with it), blue when its fade began (0: none), alpha 1 where it goes. */
  private texture = coverTexture([1, 1, 1]);
  /** One node for every draw that tests the cover (its texture is the covers'). */
  private readonly node: N = texelTexture3D(this.texture);
  /** A cover's texels as last written, packed to its size (kept for the next one written). */
  private texels = new Uint8Array(COVER_TEXEL_BYTES);
  /** The cover of everything, or one for each part told, in their order. */
  private covers: readonly OwnCover[] = [new OwnCover(null)];
  private readonly at: N = uniform(this.covers[0]!.at).setGroup(renderGroup).onRenderUpdate((f: Frame) => this.seenBy(f.camera).at);
  private readonly size: N = uniform(this.covers[0]!.box).setGroup(renderGroup).onRenderUpdate((f: Frame) => this.seenBy(f.camera).box);
  private readonly clock: N = uniform(0).setGroup(renderGroup).onRenderUpdate(() => fadeClock(this.now()));
  /** Changes when a cover or its place changes, or another picture reads it (what {@link hides} answers may have). */
  version = 0;
  /** Moved when the texture was replaced by a larger one: a draw binds it when it is refreshed in full. */
  revision = 0;

  /** `renderer`: what the texture is written through (absent: a cover only the CPU asks). `parts`: which of the parts each picture shows. */
  constructor(
    private readonly grid: ChunkGrid,
    private readonly origin: FloatingOrigin,
    private readonly renderer?: RegionUploadRenderer,
    private readonly parts: NearParts = new NearParts(),
    /** Whether chunks fade in and out, and the page's clock (seconds) they do by. */
    readonly fading = false,
    private readonly now: () => number = () => performance.now() / 1000,
  ) {}

  /**
   * The near field draws here from now on, and every picture shows all of it. What it draws anew fades in, but for the
   * chunks that are to come `whole`; `kept`: the chunks it draws no more whose draws stay until they have faded out.
   */
  set(c: NearCoverWire, kept: Iterable<ChunkAt> = [], whole: (at: ChunkAt) => boolean = () => false): void {
    if (this.covers.length !== 1 || this.covers[0]!.view !== null) this.covers = [new OwnCover(null)];
    const own = this.covers[0]!;
    // (The first one is a world that opens: there was nothing before it.)
    if (this.fading && own.wire !== null) own.fades.change(own.wire, c, kept, whole, this.now());
    this.write(own, c);
    this.version++;
  }

  /** The one cover everything is in, as last sent (null: none yet, or each view has its own: then nothing fades). */
  get last(): NearCoverWire | null {
    return this.covers.length === 1 && this.covers[0]!.view === null ? this.covers[0]!.wire : null;
  }

  /** Whether the chunk of this key (`chunkAtKey`) is on its way out. */
  leaves(key: string): boolean {
    return this.covers.length === 1 && this.covers[0]!.fades.leaves(key);
  }

  /** Once a frame: the fades that are done end. Whether any goes on (a host that draws on demand draws again). */
  fadeFrame(): boolean {
    const own = this.covers[0];
    if (own === undefined || own.wire === null || own.fades.size === 0) return false;
    if (own.fades.finish(this.now())) {
      this.write(own, own.wire);
      this.version++;
    }
    return own.fades.size > 0;
  }

  /** The views' parts of the near field from now on, in the order {@link NearParts} was told them, each with where it draws if that changed. */
  setParts(parts: readonly ViewPartWire[]): void {
    this.covers = parts.map((p) => this.covers.find((c) => c.view === p.view) ?? new OwnCover(p.view));
    parts.forEach((p, i) => p.nearCover !== undefined && this.write(this.covers[i]!, p.nearCover));
    this.version++;
  }

  /** Other pictures show the world from now on, or other parts of it. */
  seated(): void {
    this.version++;
  }

  /** What picture `slot` reads. */
  private seen(slot: number): OwnCover {
    const part = this.parts.of(slot);
    return part === null ? NOTHING_NEAR : (this.covers[part] ?? NOTHING_NEAR);
  }

  private seenBy(camera: THREE.Camera): OwnCover {
    return this.seen(viewNumberOf(camera));
  }

  /** Whether where the near field draws has been told, for one view at least. */
  get sent(): boolean {
    return this.covers.some((c) => c.sent);
  }

  /** Whether it has been told for every view that has a part: the last of a near field's draws came with it. */
  get whole(): boolean {
    return this.covers.every((c) => c.sent);
  }

  /** Whether every picture has the near field round its own view: one just added has none at first. (A structure grid's is only ever of the views it is near.) */
  get everywhere(): boolean {
    return this.whole && this.parts.complete;
  }

  /** The first cover now: its corner and size (chunks), the chunks it hides the far field in, and its edge ring's. */
  get state(): { readonly min: readonly number[]; readonly size: readonly number[]; readonly covered: number; readonly edge: number } {
    const { min, size, covered, edge } = this.covers[0] ?? NOTHING_NEAR;
    return { min, size, covered, edge };
  }

  private write(cover: OwnCover, c: NearCoverWire): void {
    cover.take(c);
    if (this.renderer !== undefined) {
      const room = this.texture.image as { readonly width: number; readonly height: number };
      // (Its own size: chunks that fade out lie past the message's box.)
      if (cover.size[0] > room.width || cover.size[1] > room.height || cover.size[2] > cover.slices || !this.held(cover)) this.layOut(this.renderer);
      else this.upload(this.renderer, cover);
    }
    cover.place(this.origin.origin, this.grid.edge);
  }

  /** Whether the texture has slices that are `cover`'s own. */
  private held(cover: OwnCover): boolean {
    const { depth } = this.texture.image as { readonly depth: number };
    return cover.slice + cover.slices <= depth && this.covers.every((c) => c === cover || c.slice + c.slices <= cover.slice || cover.slice + cover.slices <= c.slice);
  }

  /** Every cover's slices given out again, in a larger texture where they need one, and all of their texels sent. */
  private layOut(renderer: RegionUploadRenderer): void {
    const room = this.texture.image as { readonly width: number; readonly height: number; readonly depth: number };
    const rounded = (n: number): number => Math.ceil(n / COVER_ROOM_CHUNKS) * COVER_ROOM_CHUNKS;
    let depth = 0;
    for (const c of this.covers) {
      c.slice = depth;
      c.slices = rounded(c.size[2]);
      depth += c.slices;
      c.place(this.origin.origin, this.grid.edge);
    }
    const widest = (axis: 0 | 1): number => this.covers.reduce((n, c) => Math.max(n, rounded(c.size[axis])), 0);
    const [width, height] = [widest(0), widest(1)];
    if (width > room.width || height > room.height || depth > room.depth) {
      const old = this.texture;
      this.texture = coverTexture([Math.max(room.width, width), Math.max(room.height, height), Math.max(room.depth, depth)]);
      (this.node as unknown as { value: THREE.Texture }).value = this.texture;
      this.revision++;
      old.dispose();
    }
    for (const c of this.covers) this.upload(renderer, c);
  }

  private upload(renderer: RegionUploadRenderer, { cells, levels, min, size, slice, fades }: OwnCover): void {
    const n = cells.length;
    if (this.texels.length < n * COVER_TEXEL_BYTES) this.texels = new Uint8Array(n * COVER_TEXEL_BYTES);
    for (let i = 0; i < n; i++) {
      // Read normalized: 255 is 1 and 128 is ½.
      this.texels[i * COVER_TEXEL_BYTES] = cells[i] === NEAR_COVER_HIDDEN ? 255 : cells[i] === NEAR_COVER_EDGE ? 128 : 0;
      this.texels[i * COVER_TEXEL_BYTES + 1] = levels[i] === 0 ? 255 : 0;
      this.texels[i * COVER_TEXEL_BYTES + 2] = this.texels[i * COVER_TEXEL_BYTES + 3] = 0;
    }
    for (const { at, since, leaving } of fades.values()) {
      const i = at[0] - min[0] + size[0] * (at[1] - min[1] + size[1] * (at[2] - min[2]));
      this.texels[i * COVER_TEXEL_BYTES + 2] = fadeStamp(since);
      this.texels[i * COVER_TEXEL_BYTES + 3] = leaving ? 255 : 0;
    }
    uploadTextureRegion(renderer, this.texture, this.texels, { x: 0, y: 0, z: slice, width: size[0], height: size[1], depth: size[2] }, COVER_TEXEL_BYTES);
  }

  /** After a floating-origin re-base: the covers' corners again. */
  place(): void {
    for (const c of this.covers) c.place(this.origin.origin, this.grid.edge);
    this.version++;
  }

  private get chunkM(): number {
    return this.grid.edge * VOXEL_SIZE_M;
  }

  /**
   * The pictures (bits by their numbers) in which a world box (metres, min xyz and max xyz) lies wholly in chunks where
   * the near field hides the far field: every far fragment of a node in it would be discarded there (the CPU twin of
   * {@link covered}). {@link EVERY_VIEW}: in all there are.
   */
  hides(lo: ArrayLike<number>, hi: ArrayLike<number>): number {
    let parts = 0;
    for (let i = 0; i < this.covers.length; i++) if (this.covers[i]!.hides(lo, hi, this.chunkM)) parts |= 1 << i;
    if (parts === 0) return 0;
    let bits = this.parts.empty;
    for (let slot = 0; slot < MOST_VIEWS; slot++) {
      const part = this.parts.of(slot);
      if (part !== null && (parts & (1 << part)) !== 0) bits |= 1 << slot;
    }
    return bits;
  }

  /**
   * The farthest the near field a picture shows draws from a position in the cover's own frame (metres; its view's,
   * which for a structure grid is the grid's, not the page's): the cover's farthest corner from it; null before a
   * cover with chunks in it is sent.
   */
  reachFrom(x: number, y: number, z: number, slot = 0): number | null {
    return this.seen(slot).reachFrom(x, y, z, this.chunkM);
  }

  /**
   * The level picture `slot` shows the chunk at a page position (metres) at, as last sent: 0, 1, 2, …, or null where it
   * shows none (outside its box, or a chunk the far field draws). The CPU twin of what {@link drawn} reads.
   */
  levelIn(slot: number, x: number, y: number, z: number): number | null {
    return this.seen(slot).levelAt(x, y, z, this.chunkM);
  }

  /** The finest level any picture shows the chunk there at ({@link levelIn}), for what is drawn instead of a chunk's cells: a stamped object's model. */
  levelAt(x: number, y: number, z: number): number | null {
    let least: number | null = null;
    for (let i = 0; i < this.covers.length; i++) {
      const v = this.covers[i]!.levelAt(x, y, z, this.chunkM);
      if (v !== null && (least === null || v < least)) least = v;
    }
    return least;
  }

  /** A world position (metres) in chunks from the cover's corner. */
  private chunks(world: N): N {
    return world.sub(this.at.xyz).div(float(this.chunkM));
  }

  /** The cover's texel of a chunk (whole numbers from its corner), the nearest one's outside it: red ½ in the edge ring and 1 where the far field is hidden, green 1 where level 0 draws, blue and alpha its fade. */
  private nearest(chunk: N): N {
    const at = clamp(chunk, vec3(0), this.size.sub(1));
    return this.node.load(ivec3(int(at.x), int(at.y), int(at.z.add(this.at.w))));
  }

  /** The cover's texel at a place in chunks from its corner ({@link nearest}), 0 outside it. */
  private texel(place: N): N {
    const c = floor(place).toVar();
    const inside = c.x.greaterThanEqual(0).and(c.y.greaterThanEqual(0)).and(c.z.greaterThanEqual(0)).and(c.x.lessThan(this.size.x)).and(c.y.lessThan(this.size.y)).and(c.z.lessThan(this.size.z));
    return select(inside, this.nearest(c), vec4(0));
  }

  /**
   * What the near field draws of the chunk a world position (metres) lies in, told by one read (bool nodes; called
   * inside an `Fn`, before any branch on them): its ground, at any level and in its edge ring too, and its liquid,
   * which it draws at level 0 alone.
   */
  drawn(world: N): { readonly ground: N; readonly liquid: N } {
    const texel = this.texel(this.chunks(world)).toVar();
    return { ground: texel.r.greaterThan(0.25), liquid: texel.g.greaterThan(0.75) };
  }

  /** Whether a piece of ground (metres, its corners' world x and z) reaches into the cover's box (a bool node). */
  meets(lo: N, hi: N): N {
    const end = this.at.xyz.add(this.size.mul(float(this.chunkM)));
    return hi.x.greaterThan(this.at.x).and(hi.y.greaterThan(this.at.z)).and(lo.x.lessThan(end.x)).and(lo.y.lessThan(end.z));
  }

  /** Whether a world position (metres) lies where the near field hides the far field (a bool node). */
  covered(world: N): N {
    return this.texel(this.chunks(world)).r.greaterThan(0.75);
  }

  /**
   * A far point's view z (negative in front) for its depth: in the near field's edge ring, as far as the pixel's ray
   * runs on among the chunks the near field draws ({@link nearRunEnd}), so every near fragment there is in front of it
   * and the far field shows only through a gap, though its coarser surface may lie above the near one. No farther than
   * that: what stands behind the near field (the open sea, water, a model) stays behind the far ground in the gap. Only
   * for a depth the near field is tested against (the frame's): a depth that sorts far hits among themselves takes a
   * hit's own, as the far ground behind the edge ring does.
   *
   * `normal` (a fragment's: the far surface's, world space): where the chunk there fades, the hit is drawn in front of it
   * at the pixels of the dither that are the far field's still, or again. The chunk is the one under the surface: ground
   * and walls often lie in the very border of two chunks, where a hit falls into the empty one as often as not.
   */
  behindNear(world: N, viewZ: N, normal: N | null = null): N {
    const hit = this.chunks(world).toVar();
    const v = this.texel(hit).r;
    const end = nearRunEnd(this.chunks(cameraPosition), hit, this.size, (chunk) => this.nearest(chunk).r.greaterThan(0.25));
    const behind = select(v.greaterThan(0.25).and(v.lessThan(0.75)), viewZ.mul(end), viewZ);
    if (normal === null || !this.fading) return behind.toVar(BEHIND_NEAR_NAME);
    const facing = abs(normal.dot(world.sub(cameraPosition).normalize()));
    const ahead = viewZ.add(min(float(FAR_BESIDE_NEAR_M).div(max(facing, 0.01)), viewZ.negate().mul(FAR_AHEAD_SHARE)));
    const under = this.texel(this.chunks(world.sub(normal.mul(FADE_UNDER_M)))).toVar();
    return select(ditherThreshold.lessThan(this.farShare(under)), ahead, behind).toVar(BEHIND_NEAR_NAME);
  }

  /** How much of a chunk's place is the far field's in front of it, by its texel: 0 where it does not fade (the shader's twin of `ChunkFades.farShare`). */
  private farShare(texel: N): N {
    const stamp = texel.b.mul(255).round();
    const age = mod(this.clock.sub(stamp.sub(1)).add(FADE_TICKS), FADE_TICKS).div(FADE_TICKS_PER_S);
    const run = clamp(age.div(COPY_LEVEL_FADE_S), 0, 1);
    return select(stamp.lessThan(0.5), float(0), select(texel.a.greaterThan(0.5), run, run.oneMinus()));
  }

  dispose(): void {
    this.texture.dispose();
  }
}

/** A cover's texture with room for `size` chunks, made on the GPU with no data (zeros) and written a cover at a time. */
function coverTexture(size: readonly [number, number, number]): THREE.Data3DTexture {
  const t = new THREE.Data3DTexture(null, size[0], size[1], size[2]);
  t.format = THREE.RGBAFormat;
  t.type = THREE.UnsignedByteType;
  t.minFilter = t.magFilter = THREE.NearestFilter;
  t.unpackAlignment = 1;
  t.generateMipmaps = false;
  t.name = 'near cover';
  t.source.dataReady = false;
  return freshTexture(t);
}
