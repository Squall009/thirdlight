/**
 * The light clusters of a frame: the local lights gathered, one grid built
 * and packed per drawing camera (`cluster-build.ts`, `cluster-pack.ts`),
 * and all of them uploaded (`cluster-gpu.ts`), every frame, on both
 * renderers alike.
 *
 * - **The lights.** Every realized point and spot light that is on, and
 *   every area light of the realized entities, unless it is hidden, held by
 *   a bake, or in a room no portal shows; a shadowed light's shadow record
 *   from the shadow atlas (`shadow-atlas-draw.ts`, planned before the pack,
 *   its tiles drawn after the upload and before the frame's render) and a
 *   spot's cookie tile from the cookie atlas (`cookie-atlas.ts`, the light
 *   tables' texture from then on); and the slots in use of the effects'
 *   light pools in the scene (`effect-lights.ts`; not in the surface
 *   cache).
 *   Point and spot lights are read from their three.js lights (scripts
 *   move, dim and switch them there); area lights from their entities, their
 *   list every `DOC_LIGHTS_MS` (and after each selection of the lights) and
 *   their place every frame.
 * - **The light that draws them** (`ClusteredLights`, cluster-lights.ts) is
 *   in the scene while any point, spot or area light is realized or an
 *   effect light pool is there, and what its programs can do follows the
 *   lights each frame (`light-abilities.ts`), so the first lamp builds the
 *   lit programs once and later ones build nothing; the first area light,
 *   the first shadow, cookie or layer and the first effect light pool build
 *   them once more (their code is left out of scenes without them), beside
 *   the frames. Until every program on the screen has it, a lamp waits: one
 *   whose layers cannot be tested yet, an area light, and every lamp while
 *   the light itself is new; a shadow or a cookie comes after its lamp.
 * - **One grid per camera** (a split screen's pictures have one each), its
 *   builder kept with it; the packed lists of all of them are one buffer on
 *   the GPU, sent once a frame, and a picture is drawn with its grid
 *   (`enter`). A lamp's shadow is there once for all of them, as large as the
 *   nearest one needs it.
 * - **A budget, not a count**: past `CLUSTER_INDEX_MIB` the lowest-ranked
 *   lights leave the cells that did not fit, and one console warning names
 *   the scenes it happened in.
 * - **Diagnostics** (`renderer.clusters`): lights, packed, indices,
 *   overflow, the shadow atlas's (`atlas`, also `data-tl-shadow-atlas` on the
 *   canvas: side, tiled, waiting, tiles drawn, shadowed lights handed in, then the tiles drawn a frame
 *   and their share of the atlas as means over `CLUSTER_STATS_FRAMES` frames, the longest a dirty tile
 *   waited for its redraw in those frames and since the page began: a perf run reads redraws under
 *   motion from them), the cookies drawn and those
 *   past the cookie atlas's tiles, and the gathering's, build's
 *   and upload's main-thread ms and bytes a frame
 *   (means over the last `CLUSTER_STATS_FRAMES` frames, also on the canvas
 *   as `data-tl-clusters` for pages without another diagnostics surface).
 */
import * as THREE from 'three';
import { DEFAULT_SHADOW_ATLAS, LIGHT_LAYERS_ALL, lightLayerMaskOf } from '@thirdlight/project-model';

import type { EntityDoc } from './adapter-entities';
import { DOC_LIGHTS_MS } from './adapter-surface-cache';
import { ClusterBuilder, ClusterLights, CLUSTER_SLICES, CLUSTER_TILES_X, clusterTilesY, type ClusterGrid, type ClusterLightValue } from './cluster-build';
import { ClusterGpu, type ClusterCameraLists, type ClusterUploadRenderer } from './cluster-gpu';
import { ClusterHeatLight } from './cluster-heat';
import { ClusteredLights } from './cluster-lights';
import { CookieAtlas, COOKIE_LTC_SHARE, type CookieRequest } from './cookie-atlas';
import { isSavedLamp } from './probe-lighting';
import { effectLightPoolsIn, type EffectLights } from './effect-lights';
import { CLUSTER_INDEX_MIB, CLUSTER_INDEX_WORDS, ClusterTextures } from './cluster-pack';
import { ltcTablesTexture } from './cluster-area';
import { LightAbilities, NO_TURNS, type TurnsLike } from './light-abilities';
import { isLayeredLight, lightCookieOf, roomKeyOf } from './light-layers';
import type { SceneLights } from './lights-shadows';
import type { FrameMovers } from './scene-movers';
import { AdapterShadowAtlas, type AtlasLight, type AtlasRenderer } from './shadow-atlas-draw';
import { shadowRank, type ShadowAtlasDiagnostics } from './shadow-atlas';
import { lightReachOf } from './surface-changes';
import { maxScaleOf } from './view-cull';
import type { LocalShadowChanges } from './shadow-casters';
import { sendStorage } from './storage-growth';

/** Frames the diagnostics' means are taken over. */
export const CLUSTER_STATS_FRAMES = 60;

/** What the lit programs hold of the lamps: the clustered light at all (`light`), and what its loop can do. */
const CLUSTER_ABILITIES = ['light', 'layered', 'areas', 'uncached', 'shadows', 'cookies'] as const;
type ClusterAbility = (typeof CLUSTER_ABILITIES)[number];
type ClusterNeeds = Record<ClusterAbility, boolean>;

/** What the clusters did, as the diagnostics report it (means over the last `CLUSTER_STATS_FRAMES` frames). */
export interface ClusterDiagnostics {
  /** Local lights handed in (not hidden, not baked, in a room shown), packed (in view), and the cells' list entries. */
  readonly lights: number;
  readonly packed: number;
  readonly indices: number;
  /** Lights left out of some cell they reach (the list budget was full). */
  readonly overflow: number;
  /** Main-thread ms a frame: gathering the lights, building and packing the lists, and uploading them. */
  readonly gatherMs: number;
  readonly buildMs: number;
  readonly uploadMs: number;
  /** Bytes uploaded a frame. */
  readonly uploadBytes: number;
  /** The grid (tiles across, tiles up, slices) and the packed texture's rows. */
  readonly grid: readonly [number, number, number];
  readonly rows: number;
  /** Whether the heat map is drawn. */
  readonly heatView: boolean;
  /** The shadow atlas's last frame (null: no shadowed light drawn yet), and its memory (MiB). */
  readonly atlas: (ShadowAtlasDiagnostics & { readonly mib: number }) | null;
  /** Spots projecting a cookie, and those past the cookie atlas's tiles (no cookie drawn). */
  readonly cookies: number;
  readonly cookiesDropped: number;
}

export interface AdapterClustersDeps {
  readonly scene: THREE.Scene;
  readonly lights: SceneLights;
  readonly docs: ReadonlyMap<string, EntityDoc>;
  readonly graph: { worldMatrixOf(id: string, out: THREE.Matrix4): boolean; node(id: string): THREE.Object3D | undefined };
  readonly hidden: () => ReadonlySet<string>;
  readonly roomSeen: (key: number | undefined) => boolean;
  readonly bakedLight: (id: string) => boolean;
  /** The scenes loaded now (the overflow warning names them). */
  readonly sceneNames: () => readonly string[];
  readonly canvas: { setAttribute?(name: string, value: string): void } | null;
  /** The view's programs changed (a lamp of a new kind, the heat map on or off): built ahead, and drawn again. */
  readonly shadingChanged: () => void;
  /** The scene's programs as they turn to its lights (absent: they are built where they are first drawn). */
  readonly turns?: TurnsLike;
  /** What moved near the shadowed lights (spheres x, y, z, r) and what stands still there, and the static casters' revision: a shadow view a mover is in is drawn again. */
  readonly movers: (lamps: ArrayLike<number>) => FrameMovers;
  readonly staticRevision: () => number;
  /** The static casters' changes reported where they happened since the last frame (null: none kept): a tile whose view one reaches is drawn again. */
  readonly staticChanges?: () => LocalShadowChanges | null;
  /** Since when a caster that is no static one stands where it is (0: it moves; absent: all do). */
  readonly standsSince?: (o: THREE.Object3D) => number;
  /** Draw another frame (a host drawing on demand: a shadow is still fading in or out, a cookie's tile arrived). */
  readonly drawAgain: () => void;
}

/** A camera the lamps are listed for. */
export type ClusterCamera = THREE.Camera & { readonly near: number; readonly far: number };

/** What a camera's lists are built with, and where they are in the packed ones (as {@link ClusterCameraLists}; `grid` null: nowhere yet). */
interface ClusterView {
  readonly builder: ClusterBuilder;
  /** Lights the last pack wrote (none twice: nothing to write or send). */
  packed: number;
  grid: ClusterGrid | null;
  listWord: number;
  readonly projection: Float64Array;
  readonly view: Float64Array;
}

/** An area light's document, as the gathering reads it. */
interface AreaDoc {
  readonly id: string;
  readonly light: { color?: string; intensity?: number; range?: number; shape?: string; width?: number; height?: number; twoSided?: boolean; mode?: string; lightMask?: number; castShadow?: boolean; shadowCasterMask?: number };
  /** What stays the same for its shadow from one read to the next. */
  readonly key: object;
}

/** A light value written in place for each light (nothing allocated per light and frame). */
function scratchValue(): ClusterLightValue & { position: Float64Array; color: Float64Array; direction: Float64Array; u: Float64Array; v: Float64Array } {
  return { kind: 'point', position: new Float64Array(3), reach: 0, color: new Float64Array(3), direction: new Float64Array(3), u: new Float64Array(3), v: new Float64Array(3), turn: new Float64Array([0, 0, 0, 1]), decay: 2, cosOuter: -1, cosInner: -1, mask: LIGHT_LAYERS_ALL, room: -1, shadow: -1, cookie: -1, visible: true, twoSided: false, unbounded: false, uncached: false, saved: false };
}

const NONE_LISTED: ReadonlySet<string> = new Set();

/** Whether an area light casts shadows (they do unless told not to, as the surface cache traces them). */
const areaCasts = (a: AreaDoc): boolean => a.light.castShadow !== false;

/** A shadowed light's entry, written in place each frame, with the quaternion an area light's turn is kept in. */
type ShadowEntry = { -readonly [K in keyof AtlasLight]: AtlasLight[K] } & { readonly rotation: THREE.Quaternion };
const _at = new THREE.Vector3();
const _turn = new THREE.Quaternion();
const _scale = new THREE.Vector3();

export class AdapterClusters {
  private readonly input = new ClusterLights();
  private readonly views = new WeakMap<THREE.Camera, ClusterView>();
  /** The packed lists of all pictures' cameras, and the cameras they were packed for. */
  private readonly textures = new ClusterTextures();
  private packedFor: readonly THREE.Camera[] = [];
  /** The lists on the renderer drawn last (made again for another renderer). */
  private gpu = new ClusterGpu(this.textures);
  private gpuRenderer: unknown = null;
  /** The light whose node draws the clustered lights (null: none was needed yet; in the scene while its abilities say so). */
  private light: ClusteredLights | null = null;
  /** What its programs can do, those asked for and those on the screen. */
  private readonly abilities: LightAbilities<ClusterAbility>;
  private readonly need: ClusterNeeds = { light: false, layered: false, areas: false, uncached: false, shadows: false, cookies: false };
  /** The lamps listed last (their entities), and those that go on without their layers' test while its programs are built. */
  private readonly listed: string[] = [];
  private untested: ReadonlySet<string> = NONE_LISTED;
  private readonly heat: { wanted: boolean; light: ClusterHeatLight | null } = { wanted: false, light: null };
  private areas: AreaDoc[] = [];
  private areasAt = -Infinity;
  /** The effect light pools in the scene this frame. */
  private readonly pools: EffectLights[] = [];
  private readonly value = scratchValue();
  private readonly m = new THREE.Matrix4();
  private readonly viewInverse = new THREE.Matrix4();
  private readonly colour = new THREE.Color();
  private readonly warned = new Set<string>();
  /** The shadow atlas, and this frame's shadowed lights (and cookie spots). */
  private readonly atlas: AdapterShadowAtlas;
  private readonly shadowed: AtlasLight[] = [];
  /** The entries `shadowed` takes, kept from frame to frame (their vectors too): gathering allocates nothing per light. */
  private readonly shadowPool: ShadowEntry[] = [];
  private atlasWritten = '';
  /** The atlas's redraws summed toward the next means, the last means, and the longest wait seen at all. */
  private atlasSums = { frames: 0, drawn: 0, share: 0, longest: 0 };
  private atlasMeans = '0|0|0';
  private atlasLongest = 0;
  /** The cookie atlas, this frame's cookie spots (slot, texture, rank) and the tile each texture got. */
  private readonly cookieAtlas: CookieAtlas;
  private readonly cookieSpots: { slot: number; texture: THREE.Texture }[] = [];
  private readonly cookieRequests: CookieRequest[] = [];
  private readonly cookieTiles = new Map<THREE.Texture, number>();
  /** An area light's shadow key by its entity (the documents are read again now and then). */
  private readonly areaKeys = new Map<string, object>();
  /** The last frame's numbers and the sums toward the next means. */
  private readonly last = { lights: 0, packed: 0, indices: 0, overflow: 0, rows: 1, tilesY: clusterTilesY(16 / 9) };
  private sums = { frames: 0, gatherMs: 0, buildMs: 0, uploadMs: 0, uploadBytes: 0 };
  private means = { gatherMs: 0, buildMs: 0, uploadMs: 0, uploadBytes: 0 };
  private framed = false;
  /** The counts the canvas attribute holds. */
  private readonly written = { lights: -1, packed: -1 };

  constructor(private readonly d: AdapterClustersDeps, heatView = false) {
    this.heat.wanted = heatView;
    this.abilities = new LightAbilities(CLUSTER_ABILITIES, d.turns ?? NO_TURNS);
    this.atlas = new AdapterShadowAtlas({ movers: d.movers, staticRevision: d.staticRevision, ...(d.staticChanges !== undefined ? { staticChanges: d.staticChanges } : {}), ...(d.standsSince !== undefined ? { standsSince: d.standsSince } : {}) }, DEFAULT_SHADOW_ATLAS);
    this.cookieAtlas = new CookieAtlas(() => d.drawAgain());
  }

  /** The quality level's shadow atlas side (texels). */
  setShadowAtlas(side: number): void {
    this.atlas.setSide(side);
  }

  /** The heat map on or off (the lighting's debug views). */
  setHeatView(on: boolean): void {
    if (this.heat.wanted === on) return;
    this.heat.wanted = on;
    this.syncHeat();
  }

  get heatView(): boolean {
    return this.heat.wanted;
  }

  /**
   * The lights were selected (realized, released, hidden, or turned plain or layered): the clustered light and what its
   * programs can do follow them now, before the frame that lists them. `held`: the next picture waits for its programs
   * and is about to build them.
   */
  syncLight(held = false): void {
    // The entities changed: the area lights are read again now (not only every `DOC_LIGHTS_MS`).
    this.areasAt = performance.now();
    this.readAreas();
    effectLightPoolsIn(this.d.scene, this.pools);
    if (this.follow() && !held) this.d.shadingChanged();
  }

  /** The clustered light in the scene, able to do what the lights as they are now need. Whether its programs are others. */
  private follow(): boolean {
    const a = this.abilities;
    const layered = a.asked.layered;
    if (!a.follow(this.needs(), performance.now())) return false;
    // Lamps on the screen whose layers begin to count go on as they were until every program tests them.
    if (a.asked.layered && !layered) this.untested = a.shown.layered ? NONE_LISTED : new Set(this.listed);
    if (a.asked.light) {
      this.light ??= new ClusteredLights(this.gpu);
      const { layered, areas, uncached, shadows, cookies } = a.asked;
      Object.assign(this.light, { layered, areas, uncached, shadows, cookies });
      if (this.light.parent === null) this.d.scene.add(this.light);
    } else this.light?.removeFromParent();
    return true;
  }

  /** What the realized lights (on or not) and the effect light pools need of the programs now. */
  private needs(): ClusterNeeds {
    const n = this.need;
    const { areas, pools } = this;
    n.uncached = pools.length > 0;
    n.areas = areas.length > 0;
    n.light = n.uncached || n.areas;
    n.layered = pools.some((p) => p.abilities.layered) || areas.some((a) => lightLayerMaskOf(a.light.lightMask) !== LIGHT_LAYERS_ALL);
    n.shadows = areas.some(areaCasts);
    n.cookies = false;
    this.d.lights.forEachLight((_id, kind, light) => {
      if (kind !== 'point' && kind !== 'spot') return;
      n.light = true;
      if (isLayeredLight(light)) n.layered = true;
      if (light.castShadow) n.shadows = true;
      if (lightCookieOf(light) !== null) n.cookies = true;
    });
    return n;
  }

  /**
   * The local lights as last gathered (each frame, before the draw): every point, spot and area light and effect light,
   * in world space. The one record of a lamp other lighting reads (the voxel light volume's lamp table).
   */
  get lights(): ClusterLights {
    return this.input;
  }

  /**
   * Where the shadowed local lights take casters from now, into `out` (x, y, z and reach per light): every point and
   * spot light on and casting and every casting area light, placed as they stand this frame. Rooms are not asked (a
   * light in a room no portal shows counts): what reads this keeps more, never less.
   */
  shadowCasterReach(out: number[]): number[] {
    out.length = 0;
    const hidden = this.d.hidden();
    const color = this.value.color;
    this.d.lights.forEachLight((id, kind, light) => {
      if ((kind !== 'point' && kind !== 'spot') || !light.castShadow || !light.visible || hidden.has(id)) return;
      const e = light.matrixWorld.elements;
      const k = light.intensity;
      color[0] = light.color.r * k;
      color[1] = light.color.g * k;
      color[2] = light.color.b * k;
      out.push(e[12]!, e[13]!, e[14]!, lightReachOf((light as THREE.PointLight).distance, color));
    });
    for (const a of this.areas) {
      if (!areaCasts(a) || hidden.has(a.id) || !this.d.graph.worldMatrixOf(a.id, this.m)) continue;
      const e = this.m.elements;
      this.colour.set(a.light.color ?? '#ffffff');
      const k = a.light.intensity ?? 1;
      color[0] = this.colour.r * k;
      color[1] = this.colour.g * k;
      color[2] = this.colour.b * k;
      // An area light reaches from its edge.
      const edge = Math.hypot((a.light.width ?? 1) / 2, a.light.shape === 'line' ? 0 : (a.light.height ?? 0.5) / 2) * maxScaleOf(e);
      out.push(e[12]!, e[13]!, e[14]!, lightReachOf(a.light.range ?? 0, color) + edge);
    }
    return out;
  }

  /**
   * Build the programs `objects` (held draws) take in the lamps' shadows before a frame draws them there; with
   * `pipelines` they are there once the promises added settle. Returns the passes drawn (0: no lamp casts a shadow).
   */
  warmShadowCasters(renderer: unknown, objects: readonly THREE.Object3D[], pipelines: Promise<void>[] | null): number {
    if (this.abilities.asked.shadows || this.abilities.shown.shadows) this.atlas.readyForWarm(renderer as AtlasRenderer);
    return this.atlas.warmCasters(renderer as AtlasRenderer, this.d.scene, objects, pipelines);
  }

  /** Lights the heat map draws the lists of (0 while it is off). */
  heatLights(): number {
    return this.heat.light !== null ? this.last.packed : 0;
  }

  /** Before the draw (after the view's cull and rooms): the lights gathered, and the lists of each picture's camera built and on the GPU. */
  frame(renderer: ClusterUploadRenderer, cameras: readonly ClusterCamera[], drawAtlas = true): void {
    const t0 = performance.now();
    if (this.gpuRenderer !== null && renderer !== this.gpuRenderer) this.dropGpu();
    if (t0 - this.areasAt >= DOC_LIGHTS_MS) {
      this.areasAt = t0;
      this.readAreas();
    }
    effectLightPoolsIn(this.d.scene, this.pools);
    // A lamp spawned, a pool come or gone, a cookie arrived, an ability no lamp needed for long: the light follows.
    if (this.follow()) this.d.shadingChanged();
    this.gather();
    const tg = performance.now();
    const gpu = this.gpu;
    this.gpuRenderer = renderer;
    for (const camera of cameras) camera.updateMatrixWorld();
    const input = this.input;
    // The cookies' tiles (the light tables become the cookie atlas while there are any), then the shadowed lights'
    // tiles and records (their slots in `input`), before the pack writes them.
    this.cookiesFor(renderer, cameras, gpu);
    this.atlas.prepare(renderer as unknown as AtlasRenderer, gpu, cameras, this.shadowed, input);
    let bytes = 0;
    let t1 = tg;
    if (input.count > 0 || !this.packedNothingFor(cameras)) {
      const texels = this.pack(cameras);
      t1 = performance.now();
      bytes = gpu.upload(this.textures, texels);
      // The lights are in the camera's space: with nothing drawn that moved, a draw would read those of another frame.
      sendStorage(renderer, gpu.lists.attribute);
    } else {
      t1 = performance.now();
      const l = this.last;
      l.lights = l.packed = l.indices = l.overflow = 0;
    }
    this.enter(cameras[0]!);
    this.framed = true;
    if (this.light !== null && this.light.gpu !== gpu) this.light.gpu = gpu;
    this.light?.rebind();
    this.syncHeat();
    this.count(tg - t0, t1 - tg, performance.now() - t1, bytes);
    // The tiles that need it drawn now, or deferred to `drawShadows` inside the live frame so pipelines and builds pace.
    if (drawAtlas) this.drawShadows(renderer, cameras[0]!);
    else if (this.abilities.coming) this.d.drawAgain();
  }

  /** Draw the shadow atlas tiles planned by {@link frame} (inside the live frame so pipelines and builds pace). */
  drawShadows(renderer: ClusterUploadRenderer, camera: THREE.Camera): void {
    this.atlas.draw(renderer as unknown as AtlasRenderer, this.d.scene, camera);
    this.writeAtlas();
    if (this.atlas.moving() || this.abilities.coming) this.d.drawAgain();
  }

  /** The picture `camera` sees is drawn next: the lamps are read by its lists. */
  enter(camera: THREE.Camera): void {
    const view = this.views.get(camera);
    if (view !== undefined && view.grid !== null) this.gpu.take(view as ClusterCameraLists);
  }

  /** No light at the last pack, for these cameras too: the headers are all empty already. */
  private packedNothingFor(cameras: readonly THREE.Camera[]): boolean {
    return this.packedFor.length === cameras.length && cameras.every((c, i) => c === this.packedFor[i] && this.views.get(c)?.packed === 0);
  }

  /** Every camera's lists, one behind the other; where they end (texels). The counts are the first picture's. */
  private pack(cameras: readonly ClusterCamera[]): number {
    const { input, textures } = this;
    let texels = 0;
    this.packedFor = cameras;
    cameras.forEach((camera, i) => {
      let view = this.views.get(camera);
      if (view === undefined) {
        view = { builder: new ClusterBuilder(), packed: -1, grid: null, listWord: 0, projection: new Float64Array(16), view: new Float64Array(16) };
        this.views.set(camera, view);
      }
      this.viewInverse.copy(camera.matrixWorld).invert().toArray(view.view);
      camera.projectionMatrix.toArray(view.projection);
      const build = view.builder.build(input, { view: view.view, projection: view.projection, near: camera.near, far: camera.far }, CLUSTER_INDEX_WORDS);
      const packed = textures.pack(build, input, this.atlas.shadows, texels);
      texels = packed.texels;
      view.packed = build.packed;
      view.grid = build.grid;
      view.listWord = packed.listWord;
      if (build.overflow > 0) this.warnOverflow(build.overflow);
      if (i > 0) return;
      const l = this.last;
      l.lights = build.lights;
      l.packed = build.packed;
      l.indices = build.entries;
      l.overflow = build.overflow;
      l.rows = packed.rows;
      l.tilesY = build.grid.tilesY;
    });
    return texels;
  }

  /** The atlas's counts on the canvas when they change (pages without another diagnostics surface read them). */
  private writeAtlas(): void {
    const a = this.atlas.diagnostics();
    if (a === null) return;
    const s = this.atlasSums;
    s.frames += 1;
    s.drawn += a.drawn;
    s.share += a.drawnTexels / (a.side * a.side);
    s.longest = Math.max(s.longest, a.longestWait);
    this.atlasLongest = Math.max(this.atlasLongest, a.longestWait);
    if (s.frames >= CLUSTER_STATS_FRAMES) {
      this.atlasMeans = `${(s.drawn / s.frames).toFixed(2)}|${(s.share / s.frames).toFixed(4)}|${s.longest}`;
      s.frames = s.drawn = s.share = s.longest = 0;
    }
    const line = `${a.side}|${a.tiled}|${a.waiting}|${a.drawn}|${a.lights}|${this.atlasMeans}|${this.atlasLongest}`;
    if (line === this.atlasWritten) return;
    this.atlasWritten = line;
    this.d.canvas?.setAttribute?.('data-tl-shadow-atlas', line);
  }

  diagnostics(): ClusterDiagnostics | null {
    if (!this.framed) return null;
    const l = this.last;
    return { lights: l.lights, packed: l.packed, indices: l.indices, overflow: l.overflow, gatherMs: this.means.gatherMs, buildMs: this.means.buildMs, uploadMs: this.means.uploadMs, uploadBytes: this.means.uploadBytes, grid: [CLUSTER_TILES_X, l.tilesY, CLUSTER_SLICES], rows: l.rows, heatView: this.heat.light !== null, atlas: this.atlas.diagnostics(), cookies: this.cookieSpots.length, cookiesDropped: this.cookieAtlas.dropped };
  }

  dispose(): void {
    this.heat.wanted = false;
    this.syncHeat();
    this.light?.removeFromParent();
    this.light?.dispose();
    this.light = null;
    this.gpu.dispose();
    this.atlas.dispose();
    this.cookieAtlas.dispose();
  }

  /** The heat map's light in the scene while wanted and the lists are on a GPU; its objects rebind after new textures. */
  private syncHeat(): void {
    const h = this.heat;
    const gpu = this.gpu;
    if (h.wanted && this.gpuRenderer !== null) {
      if (h.light === null) {
        h.light = new ClusterHeatLight(gpu);
        this.d.scene.add(h.light);
        this.d.shadingChanged();
      }
      if (h.light.gpu !== gpu) h.light.gpu = gpu;
      h.light.rebind();
    } else if (h.light !== null) {
      h.light.removeFromParent();
      h.light.dispose();
      h.light = null;
      this.d.shadingChanged();
    }
  }

  /** A new renderer: the textures were the old one's (every camera's lists are sent whole to the new ones). */
  private dropGpu(): void {
    this.gpu.dispose();
    this.gpu = new ClusterGpu(this.textures);
    this.gpuRenderer = null;
    this.packedFor = [];
  }

  /** The cookie spots' tiles this frame into `input` (best on screen first); the light tables follow the cookie atlas. */
  private cookiesFor(renderer: ClusterUploadRenderer, cameras: readonly THREE.Camera[], gpu: ClusterGpu): void {
    const requests = this.cookieRequests;
    requests.length = 0;
    for (const c of this.cookieSpots) {
      const i = c.slot * 3;
      const p = this.input.position;
      let dist = Infinity;
      for (const { matrixWorld: { elements: eye } } of cameras) dist = Math.min(dist, Math.hypot(p[i]! - eye[12]!, p[i + 1]! - eye[13]!, p[i + 2]! - eye[14]!));
      requests.push({ texture: c.texture, rank: shadowRank(this.input.reach[c.slot]!, dist, true).rank });
    }
    const atlas = this.cookieAtlas.frame(renderer, requests, this.cookieTiles);
    if (atlas !== null) gpu.setTables(atlas, COOKIE_LTC_SHARE[0], COOKIE_LTC_SHARE[1]);
    else gpu.setTables(ltcTablesTexture(), 1, 1);
    for (const c of this.cookieSpots) this.input.cookie[c.slot] = this.cookieTiles.get(c.texture) ?? -1;
  }

  private count(gatherMs: number, buildMs: number, uploadMs: number, bytes: number): void {
    const s = this.sums;
    s.frames += 1;
    s.gatherMs += gatherMs;
    s.buildMs += buildMs;
    s.uploadMs += uploadMs;
    s.uploadBytes += bytes;
    const l = this.last;
    // The counts are written when they change too: a view drawn only on a change (the editor's) may never reach the means.
    const changed = l.lights !== this.written.lights || l.packed !== this.written.packed;
    if (s.frames < CLUSTER_STATS_FRAMES && !changed) return;
    if (s.frames >= CLUSTER_STATS_FRAMES) {
      this.means = { gatherMs: s.gatherMs / s.frames, buildMs: s.buildMs / s.frames, uploadMs: s.uploadMs / s.frames, uploadBytes: Math.round(s.uploadBytes / s.frames) };
      this.sums = { frames: 0, gatherMs: 0, buildMs: 0, uploadMs: 0, uploadBytes: 0 };
    }
    this.written.lights = l.lights;
    this.written.packed = l.packed;
    this.d.canvas?.setAttribute?.('data-tl-clusters', `${l.lights}|${l.packed}|${l.indices}|${l.overflow}|${this.means.gatherMs.toFixed(3)}|${this.means.buildMs.toFixed(3)}|${this.means.uploadMs.toFixed(3)}|${this.means.uploadBytes}`);
  }

  private warnOverflow(overflow: number): void {
    const names = this.d.sceneNames().join(', ');
    if (this.warned.has(names)) return;
    this.warned.add(names);
    console.warn(`Light clusters: ${overflow} light(s) left out of some cells they reach in ${names === '' ? 'this view' : `scene ${names}`}: the lists' ${CLUSTER_INDEX_MIB} MiB budget is full (the lowest-ranked lights go first).`);
  }

  /** The local lights now, into `input`: those every program on the screen can draw. */
  private gather(): void {
    const input = this.input;
    input.clear();
    this.shadowed.length = 0;
    this.cookieSpots.length = 0;
    this.listed.length = 0;
    const can = this.abilities.shown;
    if (!can.light) return;
    const hidden = this.d.hidden();
    const v = this.value;
    this.d.lights.forEachLight((id, kind, light) => {
      if (kind !== 'point' && kind !== 'spot') return;
      const narrow = isLayeredLight(light);
      if (narrow && !can.layered && !this.untested.has(id)) return;
      const e = light.matrixWorld.elements;
      const k = light.intensity;
      v.kind = kind;
      v.position[0] = e[12]!;
      v.position[1] = e[13]!;
      v.position[2] = e[14]!;
      v.color[0] = light.color.r * k;
      v.color[1] = light.color.g * k;
      v.color[2] = light.color.b * k;
      const point = light as THREE.PointLight;
      v.reach = lightReachOf(point.distance, v.color);
      v.unbounded = !(point.distance > 0);
      v.decay = point.decay;
      v.saved = isSavedLamp(light);
      // A layered light lights its layers and its room alone; a plain one lights everything.
      const layered = narrow && can.layered;
      v.mask = layered ? light.lightMask : LIGHT_LAYERS_ALL;
      v.room = layered ? (roomKeyOf(light) ?? -1) : -1;
      // Off: switched off by the selection (its entity hidden, or its room not seen).
      v.visible = light.visible && !hidden.has(id) && this.d.roomSeen(roomKeyOf(light));
      v.twoSided = false;
      if (kind === 'spot') {
        const s = light as THREE.SpotLight;
        // Its axis: toward its target (a child of the light, placed and turned with it).
        const t = s.target.matrixWorld.elements;
        const ax = t[12]! - e[12]!;
        const ay = t[13]! - e[13]!;
        const az = t[14]! - e[14]!;
        const l = Math.hypot(ax, ay, az) || 1;
        v.direction[0] = ax / l;
        v.direction[1] = ay / l;
        v.direction[2] = az / l;
        v.cosOuter = Math.cos(s.angle);
        v.cosInner = Math.cos(s.angle * (1 - s.penumbra));
      } else {
        v.cosOuter = -1;
        v.cosInner = -1;
      }
      if (kind === 'point' && lightCookieOf(light) !== null) {
        light.matrixWorld.decompose(_at, _turn, _scale);
        _turn.toArray(v.turn as unknown as number[]);
      }
      const slot = input.add(v);
      if (v.visible) this.listed.push(id);
      const cookie = v.visible && can.cookies ? lightCookieOf(light) : null;
      const casts = light.castShadow && can.shadows;
      if (cookie !== null) this.cookieSpots.push({ slot, texture: cookie });
      // A spot's cookie needs its shadow record (its projection); a point light's is found by its turn alone.
      const projects = cookie !== null && kind === 'spot';
      if (casts || projects) {
        const a = this.nextShadowed();
        a.slot = slot;
        a.key = light;
        a.kind = kind;
        a.spot = kind === 'spot' ? (light as THREE.SpotLight) : null;
        a.position.set(e[12]!, e[13]!, e[14]!);
        a.turn = null;
        a.reach = v.reach;
        a.range = point.distance > 0 ? point.distance : 0;
        a.seen = v.visible;
        a.casterMask = isLayeredLight(light) ? light.shadowCasterMask : LIGHT_LAYERS_ALL;
        a.shadowed = casts;
        a.cookie = projects;
        a.twoSided = false;
      }
    });
    if (can.areas) for (const a of this.areas) this.addArea(a, hidden);
    for (const p of this.pools) this.addEffectLights(p);
  }

  /** A pool's slots in use: point lights the surface cache does not hold. */
  private addEffectLights(p: EffectLights): void {
    const v = this.value;
    v.kind = 'point';
    v.twoSided = false;
    v.unbounded = false;
    v.uncached = true;
    v.saved = false;
    v.cosOuter = -1;
    v.cosInner = -1;
    v.room = -1;
    v.visible = true;
    for (let i = 0; i < p.count; i += 1) {
      const s = p.slots[i]!;
      v.position[0] = s.position.x;
      v.position[1] = s.position.y;
      v.position[2] = s.position.z;
      v.color[0] = s.color.r * s.intensity;
      v.color[1] = s.color.g * s.intensity;
      v.color[2] = s.color.b * s.intensity;
      v.reach = lightReachOf(s.distance, v.color);
      v.decay = s.decay;
      v.mask = this.abilities.shown.layered ? s.mask : LIGHT_LAYERS_ALL;
      this.input.add(v);
    }
    v.uncached = false;
  }

  /** The realized entities' area lights (not those a bake holds). */
  private readAreas(): void {
    const out: AreaDoc[] = [];
    for (const [id, e] of this.d.docs) {
      const l = (e.components as { light?: AreaDoc['light'] & { type?: string; mode?: string } } | undefined)?.light;
      if (l?.type !== 'area' || (l.mode === 'baked' && this.d.bakedLight(id))) continue;
      let key = this.areaKeys.get(id);
      if (key === undefined) this.areaKeys.set(id, (key = { area: id }));
      out.push({ id, light: l, key });
    }
    // Keys of area lights gone (their shadows' tiles go with them).
    if (this.areaKeys.size > out.length) for (const id of this.areaKeys.keys()) if (!out.some((a) => a.id === id)) this.areaKeys.delete(id);
    this.areas = out;
  }

  /** An area light: its rectangle in its entity's local XZ plane, facing local −Y; a line along local X. */
  private addArea(a: AreaDoc, hidden: ReadonlySet<string>): void {
    const can = this.abilities.shown;
    const l = a.light;
    const mask = lightLayerMaskOf(l.lightMask);
    if (mask !== LIGHT_LAYERS_ALL && !can.layered && !this.untested.has(a.id)) return;
    if (!this.d.graph.worldMatrixOf(a.id, this.m)) return;
    const e = this.m.elements;
    const v = this.value;
    const line = l.shape === 'line';
    const hw = (l.width ?? 1) / 2;
    const hh = line ? 0 : (l.height ?? 0.5) / 2;
    this.colour.set(l.color ?? '#ffffff');
    const k = l.intensity ?? 1;
    v.kind = line ? 'line' : 'rect';
    for (let i = 0; i < 3; i += 1) {
      v.position[i] = e[12 + i]!;
      v.u[i] = e[i]! * hw;
      v.v[i] = e[8 + i]! * hh;
      v.direction[i] = -e[4 + i]!;
    }
    const fl = Math.hypot(v.direction[0]!, v.direction[1]!, v.direction[2]!) || 1;
    for (let i = 0; i < 3; i += 1) v.direction[i] = v.direction[i]! / fl;
    v.color[0] = this.colour.r * k;
    v.color[1] = this.colour.g * k;
    v.color[2] = this.colour.b * k;
    v.reach = lightReachOf(l.range ?? 0, v.color);
    v.decay = 2;
    v.twoSided = l.twoSided === true;
    v.saved = l.mode === 'baked' || l.mode === 'mixed';
    v.unbounded = false;
    v.mask = can.layered ? mask : LIGHT_LAYERS_ALL;
    v.room = -1;
    const node = this.d.graph.node(a.id);
    v.visible = !hidden.has(a.id) && this.d.roomSeen(node === undefined ? undefined : roomKeyOf(node));
    const slot = this.input.add(v);
    if (v.visible) this.listed.push(a.id);
    if (!areaCasts(a) || !can.shadows) return;
    // Its faces from its rectangle's middle, turned with it (scale left out).
    const s = this.nextShadowed();
    this.m.decompose(s.position, s.rotation, _scale);
    s.slot = slot;
    s.key = a.key;
    s.kind = 'area';
    s.spot = null;
    s.turn = s.rotation;
    s.reach = v.reach;
    s.range = l.range ?? 0;
    s.seen = v.visible;
    s.casterMask = lightLayerMaskOf(l.shadowCasterMask);
    s.shadowed = true;
    s.cookie = false;
    s.twoSided = v.twoSided;
  }

  /** The next of this frame's shadowed lights (its fields set by the caller). */
  private nextShadowed(): ShadowEntry {
    const i = this.shadowed.length;
    let a = this.shadowPool[i];
    if (a === undefined) {
      const rotation = new THREE.Quaternion();
      this.shadowPool.push((a = { slot: 0, key: this, kind: 'point', spot: null, position: new THREE.Vector3(), turn: null, rotation, reach: 0, range: 0, seen: false, casterMask: 0, shadowed: false, cookie: false, twoSided: false }));
    }
    this.shadowed.push(a);
    return a;
  }
}
