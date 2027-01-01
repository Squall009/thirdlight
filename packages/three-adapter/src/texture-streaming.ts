/**
 * Texture mip streaming on a game page (Unity's mipmap streaming, Unreal's
 * texture streaming pool, Godot 4.8's streamed textures).
 *
 * A streamed texture is a KTX2 whose file the build cut into parts (the
 * head: metadata and the mip tail; then one part per larger level). The page
 * reads the head first and draws with the tail at once; the levels above
 * are read one at a time as the texture's size on screen asks for them,
 * inside the page's texture budget (`texture-budget.ts` decides which).
 * Streaming is presentation only: nothing here touches the simulation, and
 * what is drawn never feeds back into it.
 *
 * Mechanics, the same for both renderers (three's WebGPURenderer on
 * WebGPU and on WebGL 2):
 *
 * - The transcoder is always given a whole, valid KTX2: the tail as a
 *   smaller texture, a larger level as a one-level file (`buildKtx2Subset`).
 *   Each decoded level is kept (its transcoded GPU data) and the texture's
 *   `mipmaps` is the chain from its largest resident level down; on WebGPU
 *   only until it is on the GPU (`texture-stages.ts`), the tail apart.
 * - A change of resident levels is a new GPU texture of the new size: three
 *   allocates a texture's storage once (WebGL 2 `texStorage2D`, WebGPU
 *   `createTexture`) at the size and level count of its first upload, so the
 *   texture is let go on the GPU (its `dispose` event, which also drops the
 *   bind groups that pointed at it) and uploaded again with the new chain.
 *   A base/max-level window over a full-size allocation would keep the
 *   memory the budget is there to save, and WebGPU has no such window. On
 *   WebGPU the other texture is made beside the one that is drawn, from what
 *   is on the GPU and the one new level (over frames where that is more than
 *   a few megabytes), and exchanged for it when whole (`texture-stages.ts`).
 * - The decoded texture is shared by every user; users that sample it
 *   their own way draw with a copy (`clone`), and each copy is a GPU texture
 *   of its own in three's WebGPURenderer. A copy of a streamed texture
 *   joins its stream, so every copy changes level together, and the budget
 *   counts each copy.
 * - The level a texture needs is worked out from the meshes in view that draw
 *   with it (`texture-needs.ts`), a share of the scene a frame: a finer level
 *   is asked for in the frame its mesh is looked at, a coarser one once the
 *   whole scene was.
 * - A texture array (a KTX2 with layers) streams the same way: a level of
 *   the file holds that level of every layer, so a part is still one level,
 *   and the array's chain moves as one.
 * - A user may cap a texture's largest level (`limit`: a quality level's
 *   texel density): the plan never goes above it, and a lowered cap drops
 *   the levels above it at once.
 */
import * as THREE from 'three';
import { frameArbiter, giveBack } from '@thirdlight/shared';
import { buildKtx2Subset, ktx2LevelSize, planKtx2Parts, readKtx2Layout, TEXTURE_STREAM_TAIL_PX, type Ktx2Layout, type Ktx2Range } from '@thirdlight/project-model';

import { decodeKtx2, type TexelSize } from './ktx2';
import { planMipLevels, residentBytes, type MipCandidate } from './texture-budget';
import { updateSceneMatrices } from './scene-matrices';
import type { TakeTextureRenderer } from './region-texture';
import { exchangeable, exchangeGpuTexture } from './texture-exchange';
import { TextureNeeds, type AskedTexture, type SideBySide } from './texture-needs';
import { TextureReached, type ReachedLevels } from './texture-reached';
import { TextureStages, textureLike } from './texture-stages';
import type { ViewLens } from './view-eyes';

/** One part of a streamed texture's file (the catalog's `mipParts` row). */
export interface MipPartRef {
  readonly offset: number;
  readonly byteLength: number;
  /** Levels (0 = largest) whose data are in it; the first part holds the metadata and the tail. */
  readonly levels: readonly number[];
}

/** Where a streamed texture's parts come from (verified reads of the page's reader). */
export interface StreamSource {
  readonly parts: readonly MipPartRef[];
  /** What a read gives is made for its caller alone, who gives it back (`giveBack`) once it has what it needs of it. */
  readonly own?: boolean;
  /** The verified bytes of part `index`. */
  read(index: number): Promise<Uint8Array>;
}

interface Mip {
  readonly data: ArrayBufferView;
  readonly width: number;
  readonly height: number;
}

/** A streamed texture of any kind. */
export type AnyStreamed = StreamedTexture | StreamedDataTexture | StreamedArrayTexture;

interface TextureStream extends AskedTexture {
  readonly id: string;
  readonly root: AnyStreamed;
  readonly copies: Set<AnyStreamed>;
  readonly layout: Ktx2Layout;
  /** Each level's size in texels (0 = largest). */
  readonly sizes: readonly TexelSize[];
  readonly source: StreamSource;
  /** The head part's bytes (metadata and tail; a few tens of KiB). */
  readonly head: Uint8Array;
  readonly tail: number;
  readonly levels: (Mip | null)[];
  readonly levelBytes: number[];
  readonly format: THREE.CompressedPixelFormat | THREE.PixelFormat;
  resident: number;
  /** The largest level its size on screen asks for, and how much (`MipCandidate`). */
  wanted: number;
  weight: number;
  loading: number | null;
  closed: boolean;
  /** Drawn by something other than a mesh's material (a sky, a cookie, a lightmap): wanted at full size. */
  pinned: boolean;
  /** Layers (1: a plain texture). */
  readonly layers: number;
  /** The largest level it may hold (`limit`; 0: no cap). */
  top: number;
  /** Its root is on the GPU for whoever comes, before anything draws with it. */
  ahead: boolean;
  /** A level failed to read or decode: no new load before this time (the page's clock). */
  retryAt: number;
  /** What the streamer hears of one of its textures: three has made its GPU texture, it leaves, its GPU texture was let go. */
  readonly hears: { made(s: TextureStream, t: AnyStreamed): void; leaves(s: TextureStream, t: AnyStreamed): void; gone(s: TextureStream): void };
}

/**
 * A decoded KTX2 whose mip levels stream. Its copies (made by `clone`, for
 * users that sample it their own way) belong to the same stream.
 */
export class StreamedTexture extends THREE.CompressedTexture {
  readonly isStreamedTexture = true;
  /** The stream this texture draws from (null once it is let go). */
  stream: TextureStream | null = null;

  override copy(source: THREE.CompressedTexture): this {
    super.copy(source);
    joinStream(this, source);
    return this;
  }

  override dispose(): void {
    leaveStream(this);
    super.dispose();
  }
}

/**
 * A streamed texture the transcoder wrote as plain RGBA (a GPU without a
 * compressed format): the same stream as a `DataTexture`, which both
 * renderers upload as data (a `CompressedTexture` of an uncompressed format
 * they cannot: see `uploadableKtx2Texture`).
 */
export class StreamedDataTexture extends THREE.DataTexture {
  readonly isStreamedTexture = true;
  /** The stream this texture draws from (null once it is let go). */
  stream: TextureStream | null = null;

  override copy(source: THREE.DataTexture): this {
    super.copy(source);
    joinStream(this, source);
    return this;
  }

  override dispose(): void {
    leaveStream(this);
    super.dispose();
  }
}

/**
 * A streamed texture array (a KTX2 with layers): each level's data holds every layer, as three's compressed array
 * upload reads it, on both renderers.
 */
export class StreamedArrayTexture extends THREE.CompressedArrayTexture {
  readonly isStreamedTexture = true;
  /** The stream this texture draws from (null once it is let go). */
  stream: TextureStream | null = null;

  override copy(source: THREE.CompressedArrayTexture): this {
    super.copy(source);
    joinStream(this, source);
    return this;
  }

  override dispose(): void {
    leaveStream(this);
    super.dispose();
  }
}

/** three has made the GPU texture of a streamed one, or sent it. */
function made(t: THREE.Texture): void {
  const s = (t as AnyStreamed).stream;
  s?.hears.made(s, t as AnyStreamed);
}

/** The GPU texture of a streamed one was let go. */
function gone(e: { readonly target: THREE.Texture }): void {
  const s = (e.target as AnyStreamed).stream;
  s?.hears.gone(s);
}

/** `t` draws from `stream`, which hears what becomes of it. */
function drawFrom(t: AnyStreamed, stream: TextureStream): void {
  t.stream = stream;
  t.onUpdate = made;
  t.addEventListener('dispose', gone);
}

/** A copy belongs to its source's stream. */
function joinStream(copy: AnyStreamed, source: THREE.Texture): void {
  const stream = (source as Partial<AnyStreamed>).stream ?? null;
  if (stream === null) return;
  drawFrom(copy, stream);
  if (!stream.closed) stream.copies.add(copy);
}

/** Let a texture go: the root closes its stream; a copy only leaves it. */
function leaveStream(t: AnyStreamed): void {
  const s = t.stream;
  if (s === null) return;
  t.stream = null;
  if (s.root === t) closeStream(s);
  else {
    s.copies.delete(t);
    s.hears.leaves(s, t);
  }
}

function closeStream(s: TextureStream): void {
  s.closed = true;
  s.copies.clear();
  s.levels.fill(null);
}

/** Bytes of one level of a compressed format (4×4 blocks) or of RGBA8 (the transcoder's fallback). */
function levelByteSize(format: THREE.PixelFormat | THREE.CompressedPixelFormat, blockBytes: number, width: number, height: number): number {
  if (format === THREE.RGBAFormat) return width * height * 4;
  return Math.ceil(width / 4) * Math.ceil(height / 4) * blockBytes;
}

/** What the streamer reports (resident bytes against the budget, each streamed texture's levels). */
export interface TextureStreamingObservation {
  readonly budgetBytes: number;
  /** Streamed textures (every copy) and `fixedBytes`. */
  readonly residentBytes: number;
  readonly streamedBytes: number;
  /** Textures that do not stream (counted against the budget, never dropped). */
  readonly fixedBytes: number;
  /** The resident bytes are above the budget (the tails and the textures that do not stream alone exceed it). */
  readonly over: boolean;
  readonly loading: number;
  readonly upgrades: number;
  readonly drops: number;
  readonly textures: readonly {
    readonly id: string;
    readonly width: number;
    readonly height: number;
    readonly levels: number;
    readonly tail: number;
    /** Layers (1: a plain texture). */
    readonly layers: number;
    /** The largest level it may hold (its cap; 0: none). */
    readonly top: number;
    /** The largest level resident (0: full size). */
    readonly resident: number;
    /** The largest level its size on screen asks for (`tail` when not seen). */
    readonly wanted: number;
    readonly copies: number;
    readonly bytes: number;
  }[];
}

export interface TextureStreamerOptions {
  /** The texture budget (bytes; at most `boundBytes`). */
  readonly budgetBytes: number;
  /** The project's upper bound on the budget (`texture_budget_mb`, bytes; absent or null: none): {@link TextureStreamer.setBudget} never passes it. */
  readonly boundBytes?: number | null;
  /**
   * Bytes of every decoded texture of the page, streamed ones counted once
   * at their resident size (the resource manager's `texture` total, kept in
   * step through `onResize`, and the images inside model files); what is not
   * the streamer's own is fixed.
   */
  readonly textureBytes?: () => number;
  /** A streamed texture's resident bytes (one copy) changed (the resource manager's entry). */
  readonly onResize?: (id: string, texture: AnyStreamed, bytes: number) => void;
  /** Level reads and decodes at once. */
  readonly inFlight?: number;
  /**
   * Hold every texture opened at its full size while the budget has room, and not only what the scene shows of it: once
   * nothing seen waits for a level, the others' are read one at a time, a new picture's worth never behind them, and
   * none behind a loading screen. Default false.
   */
  readonly fill?: boolean;
  /**
   * The levels textures reached when this game was played before. They are read ahead of the need while the budget has
   * room and nothing seen waits, behind a loading screen too: what a player comes to is there before they do.
   */
  readonly reached?: ReachedLevels;
  /** Largest edge (texels) reached textures preload ahead of need (absent: no cap). Textures seen close up still load full size on demand. */
  readonly aheadMaxEdge?: number;
  /** How often the needs are worked out again (ms): the frames in between look at a share of the scene each. */
  readonly intervalMs?: number;
  readonly now?: () => number;
  /**
   * Transcode a whole KTX2 (absent: the page's loader, `decodeKtx2`), to one format for every file asked for with the
   * same `sizes`: those the GPU texture its levels go to is made at.
   */
  readonly decode?: (bytes: Uint8Array, sizes: readonly TexelSize[]) => Promise<THREE.CompressedTexture | THREE.DataTexture>;
}

export interface TextureStreamer {
  /** Open a streamed texture: reads its head and decodes the tail. */
  open(id: string, source: StreamSource): Promise<AnyStreamed>;
  /**
   * Keep a streamed texture at full size (a user whose need is not a mesh's
   * size on screen: a sky, a light's cookie, a lightmap). It still counts
   * against the budget, first in line.
   */
  pin(texture: THREE.Texture): void;
  /**
   * The largest level `texture` may hold from now on (0: full size again): the plan never asks for more, and levels
   * above it go at once. Clamped to the texture's tail.
   */
  limit(texture: THREE.Texture, level: number): void;
  /**
   * Work out what the meshes some view of the frame sees need, and move
   * towards it (call before drawing a frame). `also`: meshes drawn through a batch outside the
   * scene's children (each is measured where it is; the batch's own mesh,
   * `userData.tlBatch`, is not). `renderer`: what draws the frame; with it
   * large changes are spread over frames (WebGPU), so call it every frame. `batches`: the scene's batches with where
   * their members are (those need not be among `also`).
   */
  update(scene: THREE.Object3D, views: readonly ViewLens[], force?: boolean, also?: Iterable<THREE.Object3D>, renderer?: unknown, batches?: SideBySide): void;
  /** The budget (bytes): the quality level's on the page's machine, under the project's bound. */
  setBudget(bytes: number): void;
  observe(): TextureStreamingObservation;
  /** Levels loads in flight or waiting (tests wait for them). */
  pending(): number;
  dispose(): void;
}

/** The sizes a stream's GPU texture is made at: any of its levels down to the tail may be the largest one it holds. */
const madeAt = (sizes: readonly TexelSize[], tail: number): readonly TexelSize[] => sizes.slice(0, tail + 1);

/** The page's renderer where textures can be filled a part at a time (WebGPU). */
function fillingRenderer(renderer: unknown): TakeTextureRenderer | null {
  const b = (renderer as { backend?: { isWebGLBackend?: boolean; device?: unknown; has?: unknown } } | null | undefined)?.backend;
  return b != null && b.isWebGLBackend !== true && b.device != null && typeof b.has === 'function' ? (renderer as TakeTextureRenderer) : null;
}

/** Whether a stream is of an array. */
const isArray = (s: TextureStream): boolean => s.root instanceof StreamedArrayTexture;

/** How long (ms) the scene is looked through once: about what a level takes to be read. */
const INTERVAL_MS = 200;
/** The least of the scene looked at in a frame, however soon it follows the one before (a share). */
const LEAST_SHARE = 1 / 60;
/** After a level failed to read or decode, the texture waits this long before the next try (a lost connection is not hammered). */
const LEVEL_RETRY_MS = 2000;
/** Level reads and decodes at once behind a loading screen, where no frame waits for them. */
const UNSEEN_LOADS = 6;
/** Levels `first..last` of a stream, decoded from its head and the `parts` read (by their index). */
async function decodeLevels(decode: NonNullable<TextureStreamerOptions['decode']>, s: TextureStream, first: number, last: number, parts: ReadonlyMap<number, Uint8Array>): Promise<Mip[]> {
  const read = (range: Ktx2Range): Uint8Array => {
    if (range.offset + range.length <= s.head.length) return s.head.subarray(range.offset, range.offset + range.length);
    for (const [i, bytes] of parts) {
      const p = s.source.parts[i]!;
      if (range.offset >= p.offset && range.offset + range.length <= p.offset + p.byteLength) return bytes.subarray(range.offset - p.offset, range.offset - p.offset + range.length);
    }
    throw new RangeError(`bytes ${range.offset}+${range.length} of ${s.id} are in no part read`);
  };
  const t = await decode(buildKtx2Subset(s.layout, first, last, read), madeAt(s.sizes, s.tail));
  try {
    if (t.format !== s.format) throw new Error(`${s.id}: level ${first} transcoded to another format`);
    // As large as the file says: the loader rounds a single level up to whole blocks.
    return (t.mipmaps as unknown as Mip[]).slice(0, last - first + 1).map((m, i) => ({ data: m.data, ...s.sizes[first + i]! }));
  } finally {
    t.dispose();
  }
}

/** Bytes of one of its GPU textures from `level` down. */
const bytesOf = (s: TextureStream, level: number): number => residentBytes({ levelBytes: s.levelBytes, copies: 1 }, level);
/** Its GPU textures: one for each user that samples it its own way. */
const copiesOf = (s: TextureStream): number => Math.max(1, s.copies.size);

/** The streams a level is to be read for, in order: what the scene asks for (the furthest below what it needs, then the larger on screen), and what is only asked for while there is room (ahead of the need, or `fill`). */
function waitingOf(target: ReadonlyMap<TextureStream, number>, at: number): { readonly needed: TextureStream[]; readonly spare: TextureStream[] } {
  const needed: TextureStream[] = [];
  const spare: TextureStream[] = [];
  for (const [s, t] of target) if (!s.closed && s.loading === null && t < s.resident && at >= s.retryAt) (s.resident > s.wanted ? needed : spare).push(s);
  needed.sort((a, b) => b.resident - b.wanted - (a.resident - a.wanted) || b.weight - a.weight);
  spare.sort((a, b) => (a.levelBytes[a.resident - 1] ?? 0) - (b.levelBytes[b.resident - 1] ?? 0) || b.weight - a.weight);
  return { needed, spare };
}

/** What the round has found so far is asked for (`whole`: it is through, so what it did not find no longer is); whether that asks for more than before. */
function heed(streams: Iterable<TextureStream>, whole: boolean): boolean {
  let more = false;
  for (const s of streams) {
    if (s.pinned) {
      s.wanted = 0;
      s.weight = Number.MAX_SAFE_INTEGER;
      continue;
    }
    more ||= s.asked < s.wanted;
    s.wanted = whole ? s.asked : Math.min(s.wanted, s.asked);
    s.weight = whole ? s.askedWeight : Math.max(s.weight, s.askedWeight);
  }
  return more;
}

/** The coarsest level within `maxEdge` that is no coarser than what `reached` asked for (clamped to `s.tail`). */
function aheadLevel(s: TextureStream, reached: number, maxEdge: number): number {
  let l = Math.min(s.tail, reached);
  while (l < s.tail && Math.max(s.sizes[l]!.width, s.sizes[l]!.height) > maxEdge) l += 1;
  return l;
}

export function createTextureStreamer(options: TextureStreamerOptions): TextureStreamer {
  const bound = options.boundBytes ?? Infinity;
  let budget = Math.max(0, Math.min(bound, options.budgetBytes));
  const now = options.now ?? (() => (typeof performance !== 'undefined' ? performance.now() : Date.now()));
  const inFlight = Math.max(1, options.inFlight ?? 2);
  const interval = options.intervalMs ?? INTERVAL_MS;
  const fill = options.fill === true;
  const aheadMaxEdge = options.aheadMaxEdge ?? Infinity;
  const reached = new TextureReached(options.reached, now, () => (lastUpdate = -Infinity));
  let refusedAt = Infinity; // What the textures held when the device refused one more: the budget goes no higher.
  const streams = new Set<TextureStream>();
  /** When the scene was measured last (−Infinity: it is to be at its next frame, whatever the time). */
  let lastUpdate = -Infinity;
  let loads = 0;
  let upgrades = 0;
  let drops = 0;
  let target = new Map<TextureStream, number>();
  let disposed = false;
  const decode = options.decode ?? ((bytes: Uint8Array, sizes: readonly TexelSize[]) => decodeKtx2(bytes, { give: true, sizes }));
  const stages = new TextureStages<TextureStream>();
  /** The renderer of the frame, where large changes are spread over frames (null: every change is a whole upload). */
  let gpu: TakeTextureRenderer | null = null;

  const hears: TextureStream['hears'] = {
    made: (s, t) => {
      if (gpu === null || s.closed) return;
      stages.made(gpu, s, t);
      // The one made ahead of any user has handed its levels on: only what is drawn stays on the GPU.
      if (t === s.root || !s.ahead) return;
      s.ahead = false;
      s.root.dispatchEvent({ type: 'dispose' });
    },
    leaves: (s, t) => {
      if (gpu !== null && !s.closed) stages.leaves(gpu, s, t);
    },
    gone: (s) => stages.lessens(s),
  };

  /** Textures that do not stream: the page's texture bytes without the streamed ones. */
  const fixedBytes = (): number => {
    if (options.textureBytes === undefined) return 0;
    let own = 0;
    for (const s of streams) if (!s.closed) own += bytesOf(s, s.resident);
    return Math.max(0, options.textureBytes() - own);
  };
  const held = (): number => [...streams].reduce((n, s) => (s.closed ? n : n + bytesOf(s, s.resident) * copiesOf(s)), fixedBytes()); // Bytes every texture holds now.

  const changed = (s: TextureStream): void => options.onResize?.(s.id, s.root, bytesOf(s, s.resident));

  /**
   * Every user's texture gets the chain from the resident level down, as a new GPU texture of that size (`taken`: those
   * that have theirs).
   */
  const apply = (s: TextureStream, taken?: ReadonlySet<THREE.Texture>): void => {
    const mips: Mip[] = [];
    for (let l = s.resident; l < s.levels.length; l++) {
      const m = s.levels[l];
      if (m === null || m === undefined) break;
      mips.push(m);
    }
    const top = mips[0];
    if (top === undefined) return;
    // The source (its image) is shared by the texture and every copy; a data texture's image holds its top level.
    s.root.image = s.root instanceof StreamedDataTexture ? { data: top.data as Uint8Array, width: top.width, height: top.height } : isArray(s) ? { width: top.width, height: top.height, depth: s.layers } : { width: top.width, height: top.height };
    s.root.source.dataReady = true;
    for (const t of [s.root, ...s.copies]) {
      t.mipmaps = mips as unknown as THREE.CompressedTexture['mipmaps'];
      if (taken?.has(t) === true) continue;
      if (gpu !== null && !isArray(s) && exchangeable(gpu, t)) {
        // Sent whole beside it, and exchanged for it: what draws with it stays as it is.
        const next = textureLike(s, s.resident, t, t.mipmaps as THREE.CompressedTexture['mipmaps']);
        gpu.initTexture(next);
        exchangeGpuTexture(gpu, t, next);
        continue;
      }
      // Let the GPU texture go (and the bind groups using it); the next draw uploads the new chain.
      t.dispatchEvent({ type: 'dispose' });
      t.needsUpdate = true;
    }
    changed(s);
  };

  /** `s` is drawn from what was made on the GPU (`taken`: those that are); one that keeps its data sends the others theirs. */
  const drawn = (s: TextureStream, taken: ReadonlySet<THREE.Texture>): void => (stages.holds(s) ? changed(s) : apply(s, taken));

  const partOf = (s: TextureStream, level: number): number => s.source.parts.findIndex((p) => p.levels.includes(level));

  /** Read and decode the next larger level of `s` (one level at a time). */
  const loadNext = (s: TextureStream): void => {
    const level = s.resident - 1;
    if (level < 0 || s.loading !== null || s.closed) return;
    s.loading = level;
    loads += 1;
    const index = partOf(s, level);
    const finish = (): void => {
      s.loading = null;
      loads -= 1;
      if (!disposed) pump();
    };
    void (async () => {
      let staged = false;
      try {
        if (index < 0) throw new Error(`${s.id}: no part holds level ${level}`);
        const bytes = await s.source.read(index);
        const decoding = s.closed || disposed ? null : decodeLevels(decode, s, level, level, new Map([[index, bytes]]));
        // (The decoder has a file of its own, made of them.)
        if (s.source.own === true) giveBack(bytes);
        const mip = (await decoding)?.[0];
        if (mip === undefined) return;
        // Still wanted at this size (the plan may have moved on while it loaded).
        const t = target.get(s);
        if (s.closed || disposed || t === undefined || t > level || s.resident !== level + 1) {
          giveBack(mip.data);
          return;
        }
        if (gpu !== null && stages.takes(gpu, s, level)) {
          s.levels[level] = mip;
          staged = true;
          stages.begin(gpu, s, level, (how, taken) => {
            if (how === 'drawn') {
              upgrades += 1;
              drawn(s, taken);
            } else {
              s.levels[level] = null;
              giveBack(mip.data);
              // The device has no room for this size: the plan asks for no more of it.
              if (how === 'refused') {
                s.top = Math.max(s.top, level + 1);
                refusedAt = Math.min(refusedAt, held());
              }
            }
            finish();
          });
          return;
        }
        if (!canLoad(s)) {
          giveBack(mip.data);
          return;
        }
        s.levels[level] = mip;
        upgrades += 1;
        const taken = gpu === null ? null : stages.change(gpu, s, level);
        s.resident = level;
        if (taken === null) apply(s);
        else drawn(s, taken);
      } catch {
        // A level that cannot be read or decoded leaves the texture as it is (its tail still draws); tried again later.
        s.retryAt = now() + LEVEL_RETRY_MS;
      } finally {
        if (!staged) finish();
      }
    })();
  };

  /**
   * Whether a larger level of `s` can be taken now: it is made beside what is drawn, so it waits until something of it
   * is. One small enough goes to three whole where nothing was drawn yet (and what is pinned, which is not drawn every
   * frame).
   */
  const canLoad = (s: TextureStream): boolean => {
    if (gpu === null || stages.drawn(gpu, s)) return true;
    return !stages.holds(s) && ((s.pinned && !isArray(s)) || !stages.spreads(s, s.resident - 1, copiesOf(s)));
  };

  /** Start the loads the plan asks for (neediest first), up to the in-flight limit. */
  const pump = (): void => {
    const most = frameArbiter.unseen ? Math.max(inFlight, UNSEEN_LOADS) : inFlight;
    if (loads >= most) return;
    const at = now();
    const { needed, spare } = waitingOf(target, at);
    for (const s of needed.filter(canLoad)) {
      if (loads >= most) break;
      loadNext(s);
    }
    // What was reached before comes with what is needed, in what that leaves free; the rest (`fill`) one at a time.
    loadSpare(spare.filter((s) => s.resident > aheadLevel(s, reached.of(s.id), aheadMaxEdge)), frameArbiter.unseen ? most : 1);
    if (!frameArbiter.unseen) loadSpare(spare, 1);
  };

  /** Levels nothing seen asks for, until `most` load. One never drawn has its tail made on the GPU first: the level is made beside it. */
  const loadSpare = (spare: readonly TextureStream[], most: number): void => {
    // (Drawn on WebGL a texture's data stay in the page's memory too: gigabytes of what nobody looks at.)
    if (gpu === null) return;
    for (const s of spare) {
      if (loads >= most) return;
      if (!stages.holds(s) && !stages.drawn(gpu, s)) {
        s.ahead = s.copies.size === 0;
        for (const t of s.ahead ? [s.root] : s.copies) gpu.initTexture(t);
      }
      if (canLoad(s)) loadNext(s);
    }
  };

  /** What the scene asks for, and when it was last looked at. */
  const needs = new TextureNeeds();
  let looked = -Infinity;

  const plan = (): void => {
    reached.asked(streams);
    const candidates: MipCandidate[] = [];
    const byId = new Map<string, TextureStream>();
    let i = 0;
    for (const s of streams) {
      const id = `${i++}`;
      byId.set(id, s);
      candidates.push({ id, levelBytes: s.levelBytes, tail: s.tail, resident: s.resident, wanted: s.wanted, copies: copiesOf(s), weight: s.weight, top: s.top, ahead: fill ? 0 : aheadLevel(s, reached.of(s.id), aheadMaxEdge) });
    }
    const p = planMipLevels(candidates, Math.min(budget, refusedAt), fixedBytes());
    target = new Map();
    for (const [id, t] of p.target) target.set(byId.get(id)!, t);
    // Drops at once (the budget holds before any load lands); loads one level at a time.
    for (const [s, t] of target) {
      if (t <= s.resident) continue;
      drops += 1;
      const from = s.resident;
      const taken = gpu !== null ? stages.change(gpu, s, t) : null;
      // (One nobody draws has the data of its tail alone where it was drawn before.)
      let to = t;
      while (taken === null && to < s.tail && s.levels[to] === null) to += 1;
      if (to !== t) target.set(s, to);
      const rest = s.levels.slice(from, to);
      s.levels.fill(null, from, to);
      s.resident = to;
      if (taken !== null) drawn(s, taken);
      else apply(s);
      // Its textures have the levels left, all of them: nothing sends the others any more.
      for (const m of rest) if (m !== null) giveBack(m.data);
    }
    pump();
  };

  return {
    async open(id, source) {
      if (disposed) throw new Error('the texture streamer is closed');
      const headPart = source.parts[0];
      const last = source.parts[source.parts.length - 1];
      if (headPart === undefined || last === undefined) throw new Error(`${id}: a streamed texture has no parts`);
      const head = await source.read(0);
      const fileLength = last.offset + last.byteLength;
      const r = readKtx2Layout(head, fileLength);
      if (!r.ok) throw new Error(`${id}: ${r.message}`);
      const layout = r.layout;
      const n = layout.levels.length;
      const tail = Math.min(...headPart.levels);
      if (!(tail >= 1 && tail < n)) throw new Error(`${id}: its head holds no mip tail`);
      const sizes = layout.levels.map((_, l) => ktx2LevelSize(layout, l));
      const decoded = await decode(buildKtx2Subset(layout, tail, n - 1, (range) => head.subarray(range.offset, range.offset + range.length)), madeAt(sizes, tail));
      const mips = decoded.mipmaps as unknown as Mip[];
      const top = mips[0];
      if (top === undefined) throw new Error(`${id}: its tail decoded to nothing`);
      const layers = Math.max(1, layout.layers);
      const blocks = Math.ceil(top.width / 4) * Math.ceil(top.height / 4) * layers;
      const blockBytes = blocks > 0 ? top.data.byteLength / blocks : 16;
      const levels: (Mip | null)[] = new Array<Mip | null>(n).fill(null);
      const levelBytes: number[] = [];
      for (let l = 0; l < n; l++) {
        if (l >= tail) {
          levels[l] = mips[l - tail] ?? null;
          levelBytes.push(mips[l - tail]?.data.byteLength ?? 0);
        } else levelBytes.push(layers * levelByteSize(decoded.format, blockBytes, sizes[l]!.width, sizes[l]!.height));
      }
      // An array streams as a compressed array (three uploads its levels, RGBA ones too, every layer at once on both
      // renderers); plain RGBA (no compressed format on this GPU) as data; anything else as compressed levels.
      const root: AnyStreamed =
        (decoded as { isCompressedArrayTexture?: boolean }).isCompressedArrayTexture === true
          ? new StreamedArrayTexture(mips as unknown as THREE.CompressedTexture['mipmaps'], top.width, top.height, layers, decoded.format as THREE.CompressedPixelFormat, decoded.type)
          : (decoded.format as number) === THREE.RGBAFormat
            ? new StreamedDataTexture(top.data as Uint8Array, top.width, top.height, THREE.RGBAFormat, decoded.type)
            : new StreamedTexture(mips as unknown as THREE.CompressedTexture['mipmaps'], top.width, top.height, decoded.format as THREE.CompressedPixelFormat, decoded.type);
      root.mipmaps = mips as unknown as THREE.CompressedTexture['mipmaps'];
      root.colorSpace = decoded.colorSpace;
      root.premultiplyAlpha = decoded.premultiplyAlpha;
      root.minFilter = decoded.minFilter;
      root.magFilter = decoded.magFilter;
      root.generateMipmaps = false;
      root.flipY = false;
      root.needsUpdate = true;
      decoded.dispose();
      const stream: TextureStream = {
        id,
        root,
        copies: new Set(),
        layout,
        sizes,
        source,
        head,
        tail,
        levels,
        levelBytes,
        format: decoded.format,
        resident: tail,
        wanted: tail,
        weight: 0,
        asked: tail,
        askedWeight: 0,
        lastSeen: now(),
        loading: null,
        closed: false,
        pinned: false,
        ahead: false,
        retryAt: 0,
        layers,
        top: 0,
        hears,
      };
      drawFrom(root, stream);
      streams.add(stream);
      return root;
    },

    update(scene, views, force = false, also, renderer, batches) {
      if (disposed) return;
      gpu = fillingRenderer(renderer);
      for (const s of streams) {
        if (!s.closed) continue;
        streams.delete(s);
        stages.forget(s);
      }
      if (streams.size === 0) return;
      if (gpu !== null) {
        for (const s of stages.lost(gpu)) {
          s.resident = s.tail;
          apply(s);
        }
        stages.step(gpu);
      }
      const t = now();
      // At once where that is asked for, and where what the plan goes by was changed; else a share of the scene a frame.
      const whole = force || lastUpdate === -Infinity || interval <= 0;
      const share = whole ? 1 : Math.max(LEAST_SHARE, (t - looked) / interval);
      looked = t;
      if (whole || !needs.going) {
        if (!whole && t - lastUpdate < interval) return;
        lastUpdate = t;
        for (const s of streams) {
          s.asked = s.tail;
          s.askedWeight = -1 - (t - s.lastSeen) / 1000;
        }
        // World matrices as the draw will see them: an object added or moved this
        // frame still holds its old (or identity) matrix until the renderer's own
        // update, and a stale one measures it at the wrong distance — a far
        // object placed at the origin asks for a large level it will keep.
        updateSceneMatrices(scene);
        needs.begin(scene, also, batches);
      }
      const through = needs.look(views, share, t);
      if (heed(streams, through) || through) plan();
    },

    pin(texture) {
      const s = isStreamedTexture(texture) ? texture.stream : null;
      if (s === null || s.closed) return;
      s.pinned = true;
      lastUpdate = -Infinity;
    },

    limit(texture, level) {
      const s = isStreamedTexture(texture) ? texture.stream : null;
      if (s === null || s.closed) return;
      const top = Math.max(0, Math.min(s.tail, Math.floor(level)));
      if (top === s.top) return;
      s.top = top;
      lastUpdate = -Infinity;
    },

    setBudget(bytes) {
      const next = Math.max(0, Math.min(bound, bytes));
      if (next === budget) return;
      budget = next;
      lastUpdate = -Infinity;
    },

    observe() {
      let streamed = 0;
      const textures = [...streams]
        .filter((s) => !s.closed)
        .map((s) => {
          const bytes = bytesOf(s, s.resident) * copiesOf(s);
          streamed += bytes;
          return { id: s.id, width: s.layout.width, height: s.layout.height || 1, levels: s.levels.length, tail: s.tail, layers: s.layers, top: s.top, resident: s.resident, wanted: s.wanted, copies: copiesOf(s), bytes };
        });
      const fixed = fixedBytes();
      return { budgetBytes: budget, residentBytes: streamed + fixed, streamedBytes: streamed, fixedBytes: fixed, over: streamed + fixed > budget, loading: loads, upgrades, drops, textures };
    },

    pending() {
      let n = loads;
      for (const [s, t] of target) if (!s.closed && t < s.resident && s.loading === null) n += 1;
      return n;
    },

    dispose() {
      disposed = true;
      stages.dispose();
      for (const s of streams) closeStream(s);
      streams.clear();
      target.clear();
    },
  };
}

/** Whether a texture is a streamed one (its size changes as levels stream). */
export function isStreamedTexture(t: unknown): t is AnyStreamed {
  return t instanceof StreamedTexture || t instanceof StreamedDataTexture || t instanceof StreamedArrayTexture;
}

/**
 * A stream source over a whole KTX2 already in memory: its parts as a build cuts them, so the GPU holds only the levels
 * the plan keeps. Null when the file has nothing to stream (one level, every level in the tail, not a KTX2).
 */
export function wholeKtx2Source(bytes: Uint8Array): StreamSource | null {
  const r = readKtx2Layout(bytes);
  if (!r.ok) return null;
  const parts = planKtx2Parts(r.layout, bytes.length, TEXTURE_STREAM_TAIL_PX);
  if (parts === null) return null;
  return { parts: parts.map((p) => ({ offset: p.offset, byteLength: p.length, levels: p.levels })), read: (i) => Promise.resolve(bytes.subarray(parts[i]!.offset, parts[i]!.offset + parts[i]!.length)) };
}
