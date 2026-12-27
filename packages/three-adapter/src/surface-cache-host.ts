/**
 * The surface cache on the page: which static surfaces' light is resident
 * round the drawn eyes, within the quality level's budget (`surface-cache.ts`
 * decides; this host feeds it the loaded scene).
 *
 * - Static model objects offer their pieces once their distance-field file
 *   (bricks and surfels) is read (`surface-models.ts`).
 * - What a scene coming in asks of the page is done over frames: finding
 *   its models, giving their tiles a place, and packing the tables the
 *   passes and materials find them by all spend the frame arbiter's
 *   `surfacePrepare` slice ({@link SurfaceCacheHost.time}).
 * - It keeps the cache's light up to date (`surface-relight.ts`): resident
 *   tiles are the units of work, and every change it sees among the models
 *   (one moved, come or gone) marks what that geometry's light reaches
 *   (`surface-changes.ts`); the page hands in its lights every frame.
 *
 * Measurements read it from `scene.userData[SURFACE_CACHE_KEY]`.
 */
import { FrameSpending, frameArbiter } from '@thirdlight/shared';
import { DEFAULT_PROBE_SPACING, LIGHT_LAYERS_ALL } from '@thirdlight/project-model';

import type { EyePlaces } from './eye-places';
import type { Steps } from './steps';
import { SurfaceCache, type SurfaceCacheDiagnostics, type SurfaceTile } from './surface-cache';
import { SurfaceChanges, SurfaceColourChanges, type CacheLight, type ChangedBox } from './surface-changes';
import { SurfaceRelight, boxRound, type RelightDiagnostics, type RelightSlice } from './surface-relight';
import type { AtlasBlock } from './surface-cache-atlas';
import type { TileTexels } from './surface-texels';
import type { ModelTile } from './surface-cache-scene';
import { StaticModels, type ModelChanges, type StaticModelsDeps } from './surface-models';
import { LiveProbes, PROBE_BUDGET_SHARE, type LiveProbeDiagnostics } from './surface-probes';
import { SEEDED_BYTES, SurfaceSeeding } from './surface-seed';
import { ProbeMarks, brickSide, type ProbeSolid } from './probe-bricks';
import { probeSolidSteps, type ProbeSolidModel } from './probe-geometry';

/** `scene.userData[SURFACE_CACHE_KEY]`: the page's surface cache (a measurement reads its diagnostics). */
export const SURFACE_CACHE_KEY = 'tlSurfaceCache';
/** How often (ms) the host looks through the loaded scene's models when nothing says it changed. */
const LOOK_MS = 250;
/** The probes are placed again at most this often (ms) while what they stand on changes. */
export const PROBE_PLACE_MS = 1000;
/** No placement is held, and none waits: something else gives the probes' light. */
const NOT_PLACED = -1;

export interface SurfaceCacheHostDeps extends StaticModelsDeps {
  /** Whether a static model object is still in the scene (absent: its slot is kept): a slot whose object left is used again. */
  readonly modelAlive?: (id: string) => boolean;
}

/**
 * Slots of static model objects' pieces. Their copies share geometry
 * (batched, merged, instanced), so a drawn copy carries its piece's slot (an
 * instance column, a merged cell's vertex attribute, the mesh's own) and
 * the materials' lookup holds each slot's placement and piece. A slot is a
 * piece's (keyed as its tile: `<object id>/<piece>`) while its object is in
 * the scene, then used again.
 */
export class SurfaceModelSlots {
  private readonly byKey = new Map<string, { slot: number; owner: string }>();
  private readonly free: number[] = [];
  private next = 1;
  /** Bumped whenever a slot is given or let go (the lookup is packed again). */
  version = 0;

  /** The slot of the object's piece (`''`: a file of one piece), given now if it has none. */
  slotOf(id: string, piece: string): number {
    const key = `${id}/${piece}`;
    let s = this.byKey.get(key);
    if (s === undefined) {
      s = { slot: this.free.pop() ?? this.next++, owner: id };
      this.byKey.set(key, s);
      this.version += 1;
    }
    return s.slot;
  }

  /** A piece's slot by its tile key (`<object id>/<piece>`) if it has one. */
  peek(key: string): number | undefined {
    return this.byKey.get(key)?.slot;
  }

  /** Lets go the slots of objects no longer alive. */
  prune(alive: (id: string) => boolean): void {
    for (const [key, s] of this.byKey) {
      if (alive(s.owner)) continue;
      this.byKey.delete(key);
      this.free.push(s.slot);
      this.version += 1;
    }
  }
}

export interface SurfaceCacheHostDiagnostics extends SurfaceCacheDiagnostics {
  /** Tiles found that the scene does not have yet or that have no place yet, and models' files being read. */
  readonly preparing: number;
  readonly reading: number;
  /** The last frame's time on what came in (ms). */
  readonly prepareMs: number;
  /** What waits for light, the GPU time used and whether the scene is settled. */
  readonly relight: RelightDiagnostics;
  /** The live probes: how many, how many stale, and the last update's GPU time. */
  readonly probes: LiveProbeDiagnostics;
  /** Tiles and probes that started from a bake's saved light. */
  readonly seeded: { readonly tiles: number; readonly probes: number };
}

export class SurfaceCacheHost {
  readonly cache: SurfaceCache;
  readonly relight: SurfaceRelight;
  readonly changes: SurfaceChanges;
  /** The live probes over the static scene and its rooms (lit only where a pass runs them). */
  readonly probes: LiveProbes;
  /** The bakes' saved light the live light starts from (`surface-seed.ts`). */
  readonly seeding: SurfaceSeeding;
  /** Where surfaces' colours changed: the probes there bounce them again once a frame wrote them. */
  readonly colours: SurfaceColourChanges;
  /** The static model objects' slots their drawn copies read the cache by. */
  readonly modelSlots = new SurfaceModelSlots();
  /** The frame's time for what came in, spent by this host and whoever packs a table of its tiles (they close it once the frame's work is done). */
  readonly time = new FrameSpending('surfacePrepare');
  /** The drawn eyes at the last update. */
  readonly eyes: number[] = [0, 0, 0];
  /** Bumped when the scene the rays trace changed: its tiles, or their light layers. */
  traceVersion = 0;
  /** Bumped whenever the cache's residency changed (tiles placed, let go): the resolve tables are packed again. */
  residencyVersion = 0;
  private readonly models: StaticModels;
  /** The scene's tiles by key, and the light layers of those not in every layer. */
  private readonly ready = new Map<string, ModelTile>();
  private readonly layers = new Map<string, number>();
  private offered: ModelTile[] = [];
  /** The tiles changed since the cache was offered them. */
  private changed = true;
  /** When the last look at the models began (-Infinity: another is asked for), and whether one saw all that was there when it was asked for last. */
  private lookedAt = -Infinity;
  private upToDate = false;
  /** What comes or goes once the first look is through is a change. */
  private looked = false;
  private slices: RelightSlice[] = [];
  private live = false;
  /** Where geometry changed since the last marking (`markGeometry`, once a frame). */
  private changedBoxes: ChangedBox[] = [];
  private restedAt = -Infinity;
  /** Bumped whenever a tile came, went or changed (the probes are placed again), the placement held and when it was made. */
  private placeVersion = 0;
  private placedFor = 0;
  private placedAt = -Infinity;
  /** The placement being made, a share of each frame (the frame arbiter's `probePlace` slice: a large scene's takes tens of ms), and its version. */
  private probeJob: { version: number; steps: Steps<boolean> } | null = null;
  private placeFrameMs = 0;
  /**
   * Whether something else gives every draw the light the probes would (asked when they would be placed): a voxel
   * world's light volume. Its map can be a city of thousands of static models, whose probes would take the page
   * minutes of updates to light and never be seen.
   */
  probesReplaced: () => boolean = () => false;

  /** `relightMs`: the GPU time a frame may spend lighting stale texels (0: none, the saved light is drawn). */
  constructor(private readonly deps: SurfaceCacheHostDeps, budgetBytes: number, private relightMs = 0) {
    this.cache = new SurfaceCache(budgetBytes);
    // Live only once a pass runs the work (`setLive`).
    this.relight = new SurfaceRelight(relightMs, false);
    this.changes = new SurfaceChanges(this.relight);
    this.probes = new LiveProbes(DEFAULT_PROBE_SPACING, relightMs * PROBE_BUDGET_SHARE);
    // What the cache's light marks, the probes' light may change with.
    this.relight.onStale((regions) => this.probes.markBoxes(regions));
    // A surface's colour is written where it is made and the lookup holds it.
    this.colours = new SurfaceColourChanges(this.probes, () => this.looked && this.cache.waiting === 0);
    this.seeding = new SurfaceSeeding({ cache: this.cache, relight: this.relight, changes: this.changes, probes: this.probes, tile: (key) => this.ready.get(key), listed: () => this.preparedTiles(), eyes: this.eyes });
    // A model whose file was read has tiles now.
    this.models = new StaticModels(deps, () => this.touch());
  }

  /** The GPU time a frame may spend on live light (0: none, the saved light is drawn). */
  get relightBudgetMs(): number {
    return this.relightMs;
  }

  /** The quality level's GPU time a frame for live light (0: none). */
  setRelightBudget(ms: number): void {
    this.relightMs = ms;
    this.probes.setBudget(ms * PROBE_BUDGET_SHARE);
    this.relight.setBudget(ms, this.live);
  }

  /** A pass runs the planned work (`slicesThisFrame`) and reports its GPU time (`relight.report`). */
  setLive(on: boolean): void {
    if (on && !this.live) this.seeding.wentLive();
    this.live = on;
    this.relight.setBudget(this.relightMs, on);
  }

  /** The lights now, and the ids of the suns materials draw per pixel (absent: every sun): once a frame. */
  setLights(lights: readonly CacheLight[], drawnSuns?: ReadonlySet<string>): void {
    this.changes.setLights(lights, drawnSuns);
  }

  /** The scene's tiles, as the tracer, the resolve tables and the materials' lookup hold them. */
  get tiles(): readonly ModelTile[] {
    return this.offered;
  }

  /** The light layers a tile's object is in (a bit mask). */
  layersOf(tile: ModelTile): number {
    return this.layers.get(tile.key) ?? LIGHT_LAYERS_ALL;
  }

  /** Where a unit's texels are: a resident tile's packing (null: gone). */
  texelsOf(key: string): TileTexels | null {
    const r = this.cache.residentOf(key);
    const tile = this.ready.get(key);
    return r === null || tile === undefined ? null : { tile, level: r.level, packing: r.packing, charts: r.charts, blocks: r.blocks };
  }

  /** The texels to light this frame (what `update` planned). */
  slicesThisFrame(): readonly RelightSlice[] {
    return this.slices;
  }

  /** Geometry in a box changed (after the first look; the scene coming in is not a change). */
  private geometry({ min, max }: ChangedBox): void {
    if (this.looked) this.changedBoxes.push({ min, max });
  }

  /** The frame's geometry changes, marked together (one at a time, a map's thousands of models coming in hold the page for seconds). */
  private markGeometry(): void {
    if (this.changedBoxes.length === 0) return;
    this.changes.geometriesChanged(this.changedBoxes);
    const { min, max } = boxRound(this.changedBoxes);
    this.colours.changed(min, max);
    this.changedBoxes = [];
  }

  setBudget(bytes: number): void {
    if (bytes === this.cache.budgetBytes) return;
    this.cache.setBudget(bytes);
    this.changed = true;
  }

  /**
   * The scene's tiles, once every model's file is read and a look saw all of them (null until then): a seed compared
   * against fewer would take the saved tiles of the others for gone.
   */
  preparedTiles(): readonly SurfaceTile[] | null {
    return this.upToDate && this.models.reading === 0 ? this.offered : null;
  }

  /** The resident tiles as a bake saves them: key, charts' digest, level, blocks and box. */
  savedTiles(): { key: string; digest: string; level: number; blocks: readonly AtlasBlock[]; min: readonly number[]; max: readonly number[] }[] {
    const out: { key: string; digest: string; level: number; blocks: readonly AtlasBlock[]; min: readonly number[]; max: readonly number[] }[] = [];
    this.cache.forEachResident((key, level, blocks) => {
      const tile = this.ready.get(key);
      if (tile !== undefined) out.push({ key, digest: this.cache.digestOf(tile), level, blocks, min: [...tile.min], max: [...tile.max] });
    });
    return out;
  }

  /** Something loaded or changed: the models are looked through again, once a look under way is. */
  touch(): void {
    this.lookedAt = -Infinity;
    this.upToDate = false;
  }

  /** The models are being looked through, or their files read (what changed among them is seen once they are). */
  get looking(): boolean {
    return this.models.looking || this.models.reading > 0;
  }

  /** What came is not all found or given a place yet: the next updates do. */
  get arriving(): boolean {
    return !this.upToDate || this.cache.waiting > 0;
  }

  /**
   * Once a frame in place of `update` while nothing reads the cache: no
   * model's distance file is read, no surface cut and no probe placed (a
   * city's take seconds of the page's time and tens of MiB). Its objects'
   * slots are still let go as they leave; the next `update` looks at the scene.
   */
  rest(now = performance.now()): void {
    this.slices = [];
    if (now - this.restedAt < LOOK_MS) return;
    this.restedAt = now;
    this.models.drop();
    this.pruneSlots();
  }

  private pruneSlots(): void {
    if (this.deps.modelAlive !== undefined) this.modelSlots.prune(this.deps.modelAlive);
  }

  /** Once a frame, with the drawn eyes (`now`: the frame's time, ms). `light`: whether stale texels are to be lit in it. */
  update(eyes: EyePlaces, now = performance.now(), light = true): void {
    const { cache, relight, seeding, eyes: at, time } = this;
    at.length = eyes.length;
    for (let k = 0; k < eyes.length; k += 1) at[k] = eyes[k]!;
    // No frame waits for what is not shown yet, or what a bake asked for.
    time.open(!light || seeding.holds);
    this.look(now);
    this.stepProbes(now);
    if (cache.isDue(at, this.changed)) time.spend((more) => cache.update(at, this.offered, this.changed, more));
    this.changed = false;
    this.syncUnits();
    time.spend((more) => seeding.frame(this.live, more, light ? SEEDED_BYTES : Infinity));
    relight.coming = this.arriving || seeding.waiting;
    this.slices = light ? relight.plan(at, now) : [];
  }

  /** The look at the models goes on, or another begins once it is time. */
  private look(now: number): void {
    const { models } = this;
    if (!models.looking) {
      if (now - this.lookedAt < LOOK_MS) return;
      this.lookedAt = now;
    }
    const found = this.time.spend((more) => models.step(more));
    if (found === null) return;
    this.apply(found);
    this.markGeometry();
    this.looked = true;
    // Asked for again meanwhile: another look follows.
    this.upToDate = this.lookedAt > -Infinity;
    this.pruneSlots();
    this.placeProbes(now);
  }

  /** What a look found changed, all of it at once: the light sees one scene at a time. */
  private apply({ went, came, layers }: ModelChanges): void {
    const { ready } = this;
    if (went.length === 0 && layers.size === 0) return;
    for (const t of went) {
      this.geometry(t);
      if (!came.has(t.key)) {
        ready.delete(t.key);
        this.layers.delete(t.key);
      }
    }
    for (const [key, t] of came) {
      ready.set(key, t);
      this.geometry(t);
    }
    for (const [key, of] of layers) {
      if (of === undefined) this.layers.delete(key);
      else this.layers.set(key, of);
      if (!came.has(key)) this.layersMoved(key);
    }
    this.traceVersion += 1;
    if (went.length === 0 && came.size === 0) return;
    this.placeVersion += 1;
    this.offered = [...ready.values()];
    this.changed = true;
    this.seeding.sceneChanged();
  }

  /**
   * An object moved to other light layers: its unit takes the new mask (it
   * keeps the one it was added with), and its box is lit again as a
   * geometry change (the shadows it casts and the light it takes are
   * another light's now).
   */
  private layersMoved(key: string): void {
    const tile = this.ready.get(key);
    if (tile === undefined) return;
    if (this.cache.residentOf(key) !== null) this.addTileUnits(key);
    this.geometry(tile);
  }

  /** A resident tile's surfels or chart as one unit of work. */
  private addTileUnits(key: string): void {
    const u = this.cache.residentUnit(key);
    if (u === null) return;
    const layers = this.layers.get(key);
    this.relight.add({ key, ...u, ...(layers !== undefined ? { layers } : {}) });
  }

  /** The cache's resident tiles as units of work: what came in or moved is stale. */
  private syncUnits(): void {
    const ch = this.cache.takeChanges();
    if (ch.freed.length > 0 || ch.allocated.length > 0) this.residencyVersion += 1;
    for (const key of ch.freed) this.relight.remove(key);
    for (const key of ch.allocated) {
      this.addTileUnits(key);
      const r = this.cache.residentOf(key);
      // Its blocks hold another tile's light until cleared, or given the saved light.
      if (r !== null && this.live) this.seeding.handOut(key, r.blocks);
    }
  }

  /**
   * The probes: bricks where the static scene's surfaces are
   * (`probe-geometry.ts`: models). Placed again when a surface came, went
   * or changed, at most
   * every `PROBE_PLACE_MS` (a scene streaming in); none while something else
   * gives their light (`probesReplaced`).
   */
  private placeProbes(now: number): void {
    if (this.probesReplaced()) {
      // Placed before what replaces them came: let go (their tiles' memory, their updates' GPU time).
      this.probeJob = null;
      if (this.probes.count > 0) this.probes.place(null);
      this.placedFor = NOT_PLACED;
      return;
    }
    if (this.probeJob !== null || this.placedFor === this.placeVersion || now - this.placedAt < PROBE_PLACE_MS) return;
    const version = this.placeVersion;
    this.probeJob = { version, steps: this.probes.placeSteps({ key: `${version}`, geometry: () => this.probeGeometry() }) };
    this.placeFrameMs = 0;
  }

  /** The probes marked become stale, and the placement being made goes on, for this frame's share of main-thread time (a step of each at least). */
  private stepProbes(now: number): void {
    const { probes, probeJob: job } = this;
    if (job === null && !probes.marking) return;
    const slice = frameArbiter.grant('probePlace');
    if (slice <= 0) return;
    const t0 = performance.now();
    const more = (): boolean => performance.now() - t0 < slice;
    probes.sweepMarks(more);
    if (job !== null)
      do {
        const r = job.steps.next();
        if (r.done !== true) continue;
        if (r.value) this.placedAt = now;
        this.placedFor = job.version;
        this.probeJob = null;
      } while (this.probeJob === job && more());
    const ms = performance.now() - t0;
    if (job !== null) this.placeFrameMs = Math.max(this.placeFrameMs, ms);
    frameArbiter.took('probePlace', ms);
  }

  /** What the probes are placed from: the tiles' surfaces, and what is solid (a tile a step). */
  private *probeGeometry(): Steps<{ marks: ProbeMarks; solid: ProbeSolid }> {
    const marks = new ProbeMarks(DEFAULT_PROBE_SPACING);
    const models: ProbeSolidModel[] = [];
    // The tiles as they are now: a later change places the probes again.
    for (const { min, max, worldToLocal, set } of this.offered) {
      yield;
      marks.mark(min, max, 0);
      models.push({ worldToLocal, set, min, max });
    }
    return { marks, solid: yield* probeSolidSteps({ models }, brickSide(DEFAULT_PROBE_SPACING, 0)) };
  }

  diagnostics(): SurfaceCacheHostDiagnostics {
    const { cache, models, seeding } = this;
    return { ...cache.diagnostics(), preparing: models.found + cache.waiting, reading: models.reading, prepareMs: this.time.ms, relight: this.relight.diagnostics(), probes: { ...this.probes.diagnostics(), placeFrameMs: this.placeFrameMs, settled: this.probesSettled }, seeded: { tiles: seeding.seededTiles, probes: seeding.seededProbes } };
  }

  /**
   * The probes settled: none stale and no placement waiting or being made
   * (its new probes are yet to be lit). A placement waits up to
   * `PROBE_PLACE_MS` and is made over frames: a view drawn on demand draws
   * on until it is done, or it keeps the old probes' light.
   */
  get probesSettled(): boolean {
    return this.probes.isSettled && this.probeJob === null && !this.seeding.waiting && (this.placedFor === this.placeVersion || this.placedFor === NOT_PLACED);
  }
}

/** The atlas's texture was made again, empty (the cache grew): every unit drawn into it is lit again. */
export function markTexturesLost(host: SurfaceCacheHost): void {
  const all = host.relight.unitsIn([-Infinity, -Infinity, -Infinity], [Infinity, Infinity, Infinity]);
  host.relight.markAmong(all.filter((key) => host.texelsOf(key) !== null), null);
}
