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
 *   `mipmaps` is the chain from its largest resident level down.
 * - A change of resident levels is a new GPU texture of the new size: three
 *   allocates a texture's storage once (WebGL 2 `texStorage2D`, WebGPU
 *   `createTexture`) at the size and level count of its first upload, so the
 *   texture is let go on the GPU (its `dispose` event, which also drops the
 *   bind groups that pointed at it) and uploaded again with the new chain.
 *   A base/max-level window over a full-size allocation would keep the
 *   memory the budget is there to save, and WebGPU has no such window. A
 *   change of more than a few megabytes (an array's, a large picture's) is
 *   filled over frames on WebGPU and exchanged when whole
 *   (`texture-stages.ts`).
 * - The decoded texture is shared by every user; users that sample it
 *   their own way draw with a copy (`clone`), and each copy is a GPU texture
 *   of its own in three's WebGPURenderer. A copy of a streamed texture
 *   joins its stream, so every copy changes level together, and the budget
 *   counts each copy.
 * - The level a texture needs is worked out from each visible mesh that
 *   draws with it: the mesh's UV density (UV units per unit of its surface,
 *   measured once per geometry, as Unity's mesh UV distribution metric) with
 *   the texture's size and tiling gives texels per world unit; the camera's
 *   pixels per world unit at the mesh's distance (its bounding sphere's
 *   nearest point) turn that into texels per pixel, and the level is its
 *   base-2 logarithm. Of several scenes (a split screen draws one a player)
 *   the one that needs the most decides. A material that samples textures in world space
 *   (triplanar or on a build grid, without UVs) names them with their tile
 *   ({@link WORLD_MAPPED_TEXTURES_KEY}): their texels per world unit are the
 *   texture's edge over the tile.
 * - A texture array (a KTX2 with layers) streams the same way: a level of
 *   the file holds that level of every layer, so a part is still one level,
 *   and the array's chain moves as one.
 * - A user may cap a texture's largest level (`limit`: a quality level's
 *   texel density): the plan never goes above it, and a lowered cap drops
 *   the levels above it at once.
 */
import * as THREE from 'three';
import { frameArbiter } from '@thirdlight/shared';
import { buildKtx2Subset, ktx2LevelSize, planKtx2Parts, readKtx2Layout, TEXTURE_STREAM_TAIL_PX, type Ktx2Layout, type Ktx2Range } from '@thirdlight/project-model';

import { decodeKtx2, type TexelSize } from './ktx2';
import { texturesOf } from './material-textures';
import { planMipLevels, residentBytes, type MipCandidate } from './texture-budget';
import { updateSceneMatrices } from './scene-matrices';
import type { TakeTextureRenderer } from './region-texture';
import { TextureStages } from './texture-stages';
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
  /** The verified bytes of part `index`. */
  read(index: number): Promise<Uint8Array>;
}

/**
 * Material user data key: textures the material samples in world space, one repeat every `tileMetres` world units
 * ({@link WorldMappedTextures}); the streamer measures their need from that instead of a UV set.
 */
export const WORLD_MAPPED_TEXTURES_KEY = 'worldMappedTextures';

/** What a material lists under {@link WORLD_MAPPED_TEXTURES_KEY}. */
export interface WorldMappedTextures {
  readonly textures: readonly THREE.Texture[];
  /** World units one repeat of the textures spans (the finest tile any of its surfaces draws them at). */
  readonly tileMetres: number;
}

interface Mip {
  readonly data: ArrayBufferView;
  readonly width: number;
  readonly height: number;
}

/** A streamed texture of any kind. */
export type AnyStreamed = StreamedTexture | StreamedDataTexture | StreamedArrayTexture;

interface TextureStream {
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
  wanted: number;
  weight: number;
  lastSeen: number;
  loading: number | null;
  closed: boolean;
  /** Drawn by something other than a mesh's material (a sky, a cookie, a lightmap): wanted at full size. */
  pinned: boolean;
  /** Layers (1: a plain texture). */
  readonly layers: number;
  /** The largest level it may hold (`limit`; 0: no cap). */
  top: number;
  /** A level failed to read or decode: no new load before this time (the page's clock). */
  retryAt: number;
}

/** How long a scene that is drawn no more keeps the levels it asked for (ms). */
const VIEW_REST_MS = 2000;

/** What a scene drawn asks for: when it was measured, whether it is to be measured at its next frame whatever the time, and each texture it shows. */
interface SceneWants {
  at: number;
  due: boolean;
  readonly of: Map<TextureStream, { level: number; weight: number }>;
}

/** The scenes drawn (a split screen draws one a player), each with what it asked for when it was measured last. */
class StreamWants {
  private readonly scenes = new Map<THREE.Object3D, SceneWants>();
  private now: SceneWants | null = null;

  /** Whether `scene` is to be measured at `t` (at least `interval` after the last time, or when it is due); what is needed from then on is needed there. */
  begin(scene: THREE.Object3D, t: number, interval: number, force: boolean): boolean {
    let s = this.scenes.get(scene);
    if (s === undefined) this.scenes.set(scene, (s = { at: t, due: true, of: new Map() }));
    if (!force && !s.due && t - s.at < interval) return false;
    s.at = t;
    s.due = false;
    s.of.clear();
    this.now = s;
    return true;
  }

  /** The scene that is measured shows `s`: the largest level any of its meshes needs, and the largest of them on screen. */
  need(s: TextureStream, level: number, weight: number): void {
    const { of } = this.now!;
    const w = of.get(s);
    if (w === undefined) of.set(s, { level, weight });
    else {
      w.level = Math.min(w.level, level);
      w.weight = Math.max(w.weight, weight);
    }
  }

  /** What each stream is wanted at, over all the scenes. */
  settle(streams: Iterable<TextureStream>, t: number): void {
    for (const [scene, s] of this.scenes) if (t - s.at > VIEW_REST_MS) this.scenes.delete(scene);
    for (const s of streams) {
      s.wanted = s.pinned ? 0 : s.tail;
      s.weight = s.pinned ? Number.MAX_SAFE_INTEGER : -1 - (t - s.lastSeen) / 1000;
      if (s.pinned) continue;
      for (const { of } of this.scenes.values()) {
        const w = of.get(s);
        if (w === undefined) continue;
        s.wanted = Math.min(s.wanted, w.level);
        s.weight = Math.max(s.weight, w.weight);
      }
    }
  }

  /** Every scene is measured at its next frame. */
  again(): void {
    for (const s of this.scenes.values()) s.due = true;
  }

  clear(): void {
    this.scenes.clear();
  }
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

/** A copy belongs to its source's stream. */
function joinStream(copy: AnyStreamed, source: THREE.Texture): void {
  const stream = (source as Partial<AnyStreamed>).stream ?? null;
  copy.stream = stream;
  if (stream !== null && !stream.closed) stream.copies.add(copy);
}

/** Let a texture go: the root closes its stream; a copy only leaves it. */
function leaveStream(t: AnyStreamed): void {
  const s = t.stream;
  if (s === null) return;
  if (s.root === t) closeStream(s);
  else s.copies.delete(t);
  t.stream = null;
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
  /** How often the needs are worked out again (ms). */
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
   * large changes are spread over frames (WebGPU), so call it every frame.
   */
  update(scene: THREE.Object3D, views: readonly ViewLens[], force?: boolean, also?: Iterable<THREE.Object3D>, renderer?: unknown): void;
  /** The budget (bytes): the quality level's on the page's machine, under the project's bound. */
  setBudget(bytes: number): void;
  observe(): TextureStreamingObservation;
  /** Levels loads in flight or waiting (tests wait for them). */
  pending(): number;
  dispose(): void;
}

/** The sizes a stream's GPU texture is made at: any of its levels down to the tail may be the largest one it holds. */
const madeAt = (sizes: readonly TexelSize[], tail: number): readonly TexelSize[] => sizes.slice(0, tail + 1);

/** A stream's largest level worth reading: never below 0. */
const clampLevel = (l: number, n: number): number => Math.max(0, Math.min(n - 1, l));

/** The page's renderer where textures can be filled a part at a time (WebGPU). */
function fillingRenderer(renderer: unknown): TakeTextureRenderer | null {
  const b = (renderer as { backend?: { isWebGLBackend?: boolean; device?: unknown; has?: unknown } } | null | undefined)?.backend;
  return b != null && b.isWebGLBackend !== true && b.device != null && typeof b.has === 'function' ? (renderer as TakeTextureRenderer) : null;
}

/** Whether a stream is of an array: its levels are on the GPU alone once drawn there (`texture-stages.ts`). */
const isArray = (s: TextureStream): boolean => s.root instanceof StreamedArrayTexture;

const TRIANGLE_SAMPLES = 4096;
/** After a level failed to read or decode, the texture waits this long before the next try (a lost connection is not hammered). */
const LEVEL_RETRY_MS = 2000;
const uvDensityCache = new WeakMap<THREE.BufferGeometry, Map<number, number>>();

/** UV units per unit of surface (square root of UV area over surface area) of a geometry's UV set. */
function uvDensity(g: THREE.BufferGeometry, channel: number): number {
  let per = uvDensityCache.get(g);
  if (per === undefined) uvDensityCache.set(g, (per = new Map()));
  const known = per.get(channel);
  if (known !== undefined) return known;
  const pos = g.getAttribute('position') as THREE.BufferAttribute | undefined;
  const uv = g.getAttribute(channel === 0 ? 'uv' : `uv${channel}`) as THREE.BufferAttribute | undefined;
  let density = 0;
  if (pos !== undefined && uv !== undefined && pos.itemSize >= 3) {
    const index = g.index;
    const triangles = Math.floor((index !== null ? index.count : pos.count) / 3);
    const step = Math.max(1, Math.floor(triangles / TRIANGLE_SAMPLES));
    const a = new THREE.Vector3();
    const b = new THREE.Vector3();
    const c = new THREE.Vector3();
    let world = 0;
    let tex = 0;
    for (let t = 0; t < triangles; t += step) {
      const i0 = index !== null ? index.getX(t * 3) : t * 3;
      const i1 = index !== null ? index.getX(t * 3 + 1) : t * 3 + 1;
      const i2 = index !== null ? index.getX(t * 3 + 2) : t * 3 + 2;
      a.fromBufferAttribute(pos, i0);
      b.fromBufferAttribute(pos, i1);
      c.fromBufferAttribute(pos, i2);
      world += b.sub(a).cross(c.sub(a)).length() / 2;
      const u0 = uv.getX(i0);
      const v0 = uv.getY(i0);
      tex += Math.abs((uv.getX(i1) - u0) * (uv.getY(i2) - v0) - (uv.getX(i2) - u0) * (uv.getY(i1) - v0)) / 2;
    }
    density = world > 0 ? Math.sqrt(tex / world) : 0;
  }
  per.set(channel, density);
  return density;
}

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

/** A view as the sizes on it are measured. */
interface Sight {
  readonly frustum: THREE.Frustum;
  readonly from: THREE.Vector3;
  camera: THREE.Camera;
  lines: number;
}

/** How many pixels of a view a metre of what fills `sphere` covers at most. */
function pixelsPerMetre({ from, camera, lines }: Sight, sphere: THREE.Sphere): number {
  const persp = (camera as THREE.PerspectiveCamera).isPerspectiveCamera === true ? (camera as THREE.PerspectiveCamera) : null;
  const ortho = (camera as THREE.OrthographicCamera).isOrthographicCamera === true ? (camera as THREE.OrthographicCamera) : null;
  const dist = Math.max(persp?.near ?? 0.01, from.distanceTo(sphere.center) - sphere.radius, 1e-4);
  return persp !== null ? lines / (2 * dist * Math.tan(THREE.MathUtils.degToRad(persp.fov) / 2)) : ortho !== null ? (lines * ortho.zoom) / Math.max(1e-6, ortho.top - ortho.bottom) : lines / dist;
}

export function createTextureStreamer(options: TextureStreamerOptions): TextureStreamer {
  const bound = options.boundBytes ?? Infinity;
  let budget = Math.max(0, Math.min(bound, options.budgetBytes));
  const now = options.now ?? (() => (typeof performance !== 'undefined' ? performance.now() : Date.now()));
  const inFlight = Math.max(1, options.inFlight ?? 2);
  const interval = options.intervalMs ?? 100;
  const streams = new Set<TextureStream>();
  const wants = new StreamWants();
  let loads = 0;
  let upgrades = 0;
  let drops = 0;
  let target = new Map<TextureStream, number>();
  let disposed = false;
  const decode = options.decode ?? ((bytes: Uint8Array, sizes: readonly TexelSize[]) => decodeKtx2(bytes, { give: true, sizes }));
  const stages = new TextureStages();
  /** The renderer of the frame, where large changes are spread over frames (null: every change is a whole upload). */
  let gpu: TakeTextureRenderer | null = null;
  /** The frame that filled its share of them (a frame that draws several pictures fills one). */
  let filledIn: number | null = null;

  const bytesOf = (s: TextureStream, level: number): number => residentBytes({ levelBytes: s.levelBytes, copies: 1 }, level);
  /** Textures that do not stream: the page's texture bytes without the streamed ones. */
  const fixedBytes = (): number => {
    if (options.textureBytes === undefined) return 0;
    let own = 0;
    for (const s of streams) if (!s.closed) own += bytesOf(s, s.resident);
    return Math.max(0, options.textureBytes() - own);
  };
  const copiesOf = (s: TextureStream): number => Math.max(1, s.copies.size);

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
      // Let the GPU texture go (and the bind groups using it); the next draw uploads the new chain.
      t.dispatchEvent({ type: 'dispose' });
      t.needsUpdate = true;
    }
    changed(s);
  };

  /** `s` is drawn from what its stages made (`taken`): an array's textures have all of it already. */
  const drawn = (s: TextureStream, taken: ReadonlySet<THREE.Texture>): void => (isArray(s) ? changed(s) : apply(s, taken));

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
        if (s.closed || disposed) return;
        const [mip] = await decodeLevels(decode, s, level, level, new Map([[index, bytes]]));
        if (s.closed || disposed || mip === undefined) return;
        // Still wanted at this size (the plan may have moved on while it loaded).
        const t = target.get(s);
        if (t === undefined || t > level || s.resident !== level + 1) return;
        if (gpu !== null && stages.takes(gpu, s, level)) {
          s.levels[level] = mip;
          staged = true;
          stages.begin(gpu, s, level, (how, taken) => {
            if (how === 'drawn') {
              upgrades += 1;
              drawn(s, taken);
            } else {
              s.levels[level] = null;
              // The device has no room for this size: the plan asks for no more of it.
              if (how === 'refused') s.top = Math.max(s.top, level + 1);
            }
            finish();
          });
          return;
        }
        if (!canLoad(s)) return;
        s.levels[level] = mip;
        s.resident = level;
        upgrades += 1;
        apply(s);
      } catch {
        // A level that cannot be read or decoded leaves the texture as it is (its tail still draws); tried again later.
        s.retryAt = now() + LEVEL_RETRY_MS;
      } finally {
        if (!staged) finish();
      }
    })();
  };

  /**
   * Whether a larger level of `s` can be taken now: a change for several frames is made beside what is drawn, so it
   * waits until something of it is (what is pinned is not drawn every frame, and is sent whole then).
   */
  const canLoad = (s: TextureStream): boolean => {
    if (gpu === null || stages.takes(gpu, s, s.resident - 1)) return true;
    return (s.pinned && !isArray(s)) || !stages.spreads(s, s.resident - 1, copiesOf(s));
  };

  /** Start the loads the plan asks for (neediest first), up to the in-flight limit. */
  const pump = (): void => {
    if (loads >= inFlight) return;
    const at = now();
    const waiting: TextureStream[] = [];
    for (const [s, t] of target) if (!s.closed && s.loading === null && t < s.resident && at >= s.retryAt && canLoad(s)) waiting.push(s);
    // The texture furthest below what it needs first, then the larger on screen.
    waiting.sort((a, b) => b.resident - b.wanted - (a.resident - a.wanted) || b.weight - a.weight);
    for (const s of waiting) {
      if (loads >= inFlight) break;
      loadNext(s);
    }
  };

  const projScreen = new THREE.Matrix4();
  const sphere = new THREE.Sphere();
  const sights: Sight[] = [];
  const found: AnyStreamed[] = [];
  const mapped: [AnyStreamed, number][] = [];

  /** An array whose GPU textures all went holds no data above its tail: it starts again from there. */
  const recover = (): void => {
    if (gpu === null) return;
    for (const s of streams) {
      if (!stages.lost(gpu, s)) continue;
      s.resident = s.tail;
      apply(s);
    }
  };

  const plan = (): void => {
    recover();
    const candidates: MipCandidate[] = [];
    const byId = new Map<string, TextureStream>();
    let i = 0;
    for (const s of streams) {
      const id = `${i++}`;
      byId.set(id, s);
      candidates.push({ id, levelBytes: s.levelBytes, tail: s.tail, resident: s.resident, wanted: s.wanted, copies: copiesOf(s), weight: s.weight, top: s.top });
    }
    const p = planMipLevels(candidates, budget, fixedBytes());
    target = new Map();
    for (const [id, t] of p.target) target.set(byId.get(id)!, t);
    // Drops at once (the budget holds before any load lands); loads one level at a time.
    for (const [s, t] of target) {
      if (t <= s.resident) continue;
      drops += 1;
      const from = s.resident;
      const taken = gpu !== null ? stages.drop(gpu, s, t) : null;
      for (let l = from; l < t; l++) s.levels[l] = null;
      s.resident = t;
      if (taken !== null) drawn(s, taken);
      else apply(s);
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
        lastSeen: now(),
        loading: null,
        closed: false,
        pinned: false,
        retryAt: 0,
        layers,
        top: 0,
      };
      root.stream = stream;
      streams.add(stream);
      return root;
    },

    update(scene, views, force = false, also, renderer) {
      if (disposed) return;
      gpu = fillingRenderer(renderer);
      for (const s of streams) {
        if (!s.closed) continue;
        streams.delete(s);
        stages.forget(s);
      }
      if (streams.size === 0) return;
      const frame = frameArbiter.startedAt;
      if (gpu !== null && (frame === null || frame !== filledIn)) stages.step(gpu);
      filledIn = frame;
      const t = now();
      if (!wants.begin(scene, t, interval, force)) return;
      // World matrices as the draw will see them: an object added or moved this
      // frame still holds its old (or identity) matrix until the renderer's own
      // update, and a stale one measures it at the wrong distance — a far
      // object placed at the origin asks for a large level it will keep.
      updateSceneMatrices(scene);
      views.forEach(({ camera, lines }, i) => {
        const v = (sights[i] ??= { frustum: new THREE.Frustum(), from: new THREE.Vector3(), camera, lines });
        camera.updateMatrixWorld();
        projScreen.multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse);
        v.frustum.setFromProjectionMatrix(projScreen, camera.coordinateSystem, camera.reversedDepth);
        v.from.setFromMatrixPosition(camera.matrixWorld);
        v.camera = camera;
        v.lines = Math.max(1, lines);
      });
      sights.length = views.length;
      // A material's textures are looked up once an update, however many meshes wear it.
      const byMaterial = new Map<THREE.Material, { readonly found: AnyStreamed[]; readonly mapped: [AnyStreamed, number][] }>();
      const measure = (o: THREE.Object3D): void => {
        const mesh = o as THREE.Mesh;
        if (mesh.isMesh !== true || mesh.material === undefined || mesh.userData['tlBatch'] === true) return;
        found.length = 0;
        mapped.length = 0;
        for (const m of Array.isArray(mesh.material) ? mesh.material : [mesh.material]) {
          let of = byMaterial.get(m);
          if (of === undefined) {
            of = { found: [], mapped: [] };
            for (const t of texturesOf(m)) if (isStreamedTexture(t) && t.stream !== null) of.found.push(t);
            worldMappedOf(m, of.mapped);
            byMaterial.set(m, of);
          }
          for (const t of of.found) found.push(t);
          for (const t of of.mapped) mapped.push(t);
        }
        if (found.length === 0 && mapped.length === 0) return;
        const g = mesh.geometry;
        const bounds = (mesh as { boundingSphere?: THREE.Sphere | null }).boundingSphere ?? (g.boundingSphere ?? (g.computeBoundingSphere(), g.boundingSphere));
        if (bounds === null || bounds === undefined) return;
        sphere.copy(bounds).applyMatrix4(mesh.matrixWorld);
        // As large as the view that shows it largest does.
        let pxPerWorld = 0;
        for (const v of sights) if (v.frustum.intersectsSphere(sphere)) pxPerWorld = Math.max(pxPerWorld, pixelsPerMetre(v, sphere));
        if (pxPerWorld === 0) return;
        const scale = Math.max(1e-6, mesh.matrixWorld.getMaxScaleOnAxis());
        const radiusPx = sphere.radius * pxPerWorld;
        const need = (s: TextureStream, texelsPerWorld: number): void => {
          const ratio = texelsPerWorld / pxPerWorld;
          const level = clampLevel(Math.floor(Math.log2(Math.max(1, ratio))), s.levels.length);
          wants.need(s, level, radiusPx);
          s.lastSeen = t;
        };
        for (const tex of found) {
          const s = tex.stream!;
          const density = uvDensity(g, tex.channel);
          if (density <= 0) continue;
          const repeat = Math.max(Math.abs(tex.repeat.x), Math.abs(tex.repeat.y), 1e-6);
          need(s, (Math.max(s.layout.width, s.layout.height || 1) * density * repeat) / scale);
        }
        for (const [tex, tile] of mapped) need(tex.stream!, Math.max(tex.stream!.layout.width, tex.stream!.layout.height || 1) / tile);
      };
      scene.traverseVisible(measure);
      if (also !== undefined) for (const o of also) o.traverseVisible(measure);
      wants.settle(streams, t);
      plan();
    },

    pin(texture) {
      const s = isStreamedTexture(texture) ? texture.stream : null;
      if (s === null || s.closed) return;
      s.pinned = true;
      wants.again();
    },

    limit(texture, level) {
      const s = isStreamedTexture(texture) ? texture.stream : null;
      if (s === null || s.closed) return;
      const top = Math.max(0, Math.min(s.tail, Math.floor(level)));
      if (top === s.top) return;
      s.top = top;
      wants.again();
    },

    setBudget(bytes) {
      const next = Math.max(0, Math.min(bound, bytes));
      if (next === budget) return;
      budget = next;
      wants.again();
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
      wants.clear();
      target.clear();
    },
  };
}

/** Whether a texture is a streamed one (its size changes as levels stream). */
export function isStreamedTexture(t: unknown): t is AnyStreamed {
  return t instanceof StreamedTexture || t instanceof StreamedDataTexture || t instanceof StreamedArrayTexture;
}

/** The streamed textures a material samples in world space, each with its tile (world units a repeat). */
function worldMappedOf(m: THREE.Material, out: [AnyStreamed, number][]): void {
  const w = (m.userData as Record<string, unknown> | undefined)?.[WORLD_MAPPED_TEXTURES_KEY] as WorldMappedTextures | undefined;
  if (w === undefined || !(w.tileMetres > 0)) return;
  for (const v of w.textures) if (isStreamedTexture(v) && v.stream !== null) out.push([v, w.tileMetres]);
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
