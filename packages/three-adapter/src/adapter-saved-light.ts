/**
 * The saved lighting drawn where the light is not live (WebGL 2, a level
 * with no live budget, a device that cannot run the passes): the loaded
 * scenes' bakes (`LightingBake.surface`, made by "Bake lighting") read from
 * their files and drawn the way the live light is drawn.
 *
 * - The cache's tiles stand where the bake put them (`SurfaceCache.setSaved`;
 *   a tile whose charts changed since is left out and keeps its per-pixel
 *   lights), on the saved pages; the materials read them through the same
 *   lookup (`SurfaceLookup`, packed again when the residency changes) and
 *   the same reading variant as live, which on saved textures adds the
 *   cache's light to the per-pixel lights (those a bake saves no direct
 *   light of: mixed and realtime lights) instead of standing in for them.
 * - The probes' bricks (as the live probes held them; `saved-bricks.ts`) go
 *   to the probe lighting as the live ones do (`setLive`), so moving
 *   objects, foliage and every lit material read them through the same
 *   sparse lookup.
 *
 * Several loaded scenes' bakes are drawn together, each on layers of its own
 * of one texture (`saved-pages.ts`). A bake that comes has its pages sent a
 * few a frame, then its tiles are found; one that goes takes its own along.
 * The others stand where they are meanwhile, and the materials read the same
 * textures from the first bake on, so no program is made for another one.
 *
 * Where the light is live the same saved light is its starting state
 * (`seed`, `surface-seed.ts`): read the same way and handed to the host.
 */
import * as THREE from 'three';
import { pageFlagOn } from '@thirdlight/shared';
import { PROBE_FILLED, PROBE_SH_TEXELS } from '@thirdlight/project-model';

import type { ProbeLightingHost } from './probe-grids';
import { PROBES_URL_PARAM } from './probe-lighting';
import { pageSearch } from './renderer-factory';
import { SavedBakes, type ReadBake, type SceneBakes } from './saved-bakes';
import { SavedBricks } from './saved-bricks';
import { createSavedLightReader, type SavedLightReader } from './saved-light-worker';
import { SavedPages } from './saved-pages';
import type { SurfaceCacheHost } from './surface-cache-host';
import type { SavedSurfaceTile } from './surface-cache';
import type { SavedProbeTile, SavedSurfaceLight } from './surface-bake-file';
import { readPackedProbe } from './probe-pack';
import { PROBE_NEVER_LIT } from './probe-weights';
import type { RegionTextureRenderer } from './region-texture';
import type { CacheLight } from './surface-changes';
import type { SavedProbeGrid } from './surface-probes';
import type { SeedPart, SurfaceSeed } from './surface-seed';
import type { PackedTable } from './block-table';
import { SurfaceLookup } from './surface-cache-lookup';
import { SURFACE_READ_LIVE_KEY, SurfaceCacheTextures } from './surface-cache-read';
import type { MeshWorkerFactory } from './worker-port';
import type { WornTextures } from './worn-textures';

/** Shortest time (ms) between two packings of the materials' lookup while residency keeps changing (saved and live light alike). */
export const LOOKUP_MS = 100;

/** What the materials' lookup is packed from, as one text: another one asks for another packing. */
export function lookupKey(host: SurfaceCacheHost): string {
  return `${host.traceVersion}/${host.residencyVersion}/${host.modelSlots.version}`;
}

/** The lookup's words for what the host's cache holds, within its time for them. */
export function packLookup(lookup: SurfaceLookup, host: SurfaceCacheHost): PackedTable {
  return host.time.spend((more) => lookup.pack(host.tiles, host.cache, (key) => host.modelSlots.peek(key), more));
}

/** The file values of a probe (its light values, then its walls). */
const PROBE_FILE_VALUES = PROBE_SH_TEXELS * 4 + 8;

/** A saved probe tile as the live probes take it (`LiveProbes.seed`). */
function savedProbeGrid(t: SavedProbeTile): SavedProbeGrid {
  const [nx, ny, nz] = t.resolution;
  const packed = { data: t.data, nx, ny, depth: t.data.length / (nx * ny * 4) };
  const v = new Float32Array(PROBE_FILE_VALUES);
  const walls = PROBE_SH_TEXELS * 4;
  return {
    min: t.min,
    max: t.max,
    resolution: t.resolution,
    read(l, light, cut) {
      if (t.validity[l] === PROBE_NEVER_LIT) return null;
      readPackedProbe(packed, l % nx, Math.floor(l / nx) % ny, Math.floor(l / (nx * ny)), nz, v);
      light.set(v.subarray(0, 12));
      cut.set(v.subarray(walls, walls + 6));
      return { filled: t.validity[l] === PROBE_FILLED };
    },
  };
}

/** Each bake's tiles by key and its pages, as the live light takes them: made once, the same for as long as it is kept. */
const parts = new WeakMap<SavedSurfaceLight, SeedPart>();

function partOf(saved: SavedSurfaceLight): SeedPart {
  let part = parts.get(saved);
  if (part === undefined) parts.set(saved, (part = { tiles: new Map(saved.tiles.map((t) => [t.key, t])), texels: saved.texels }));
  return part;
}

/** Each bake's probe tiles by key: likewise. */
const grids = new WeakMap<SavedSurfaceLight, ReadonlyMap<string, SavedProbeTile>>();

function gridsOf(saved: SavedSurfaceLight): ReadonlyMap<string, SavedProbeTile> {
  let by = grids.get(saved);
  if (by === undefined) grids.set(saved, (by = new Map(saved.probes.map((p) => [p.key, p]))));
  return by;
}

/** The followed scenes' saved light as what the live light starts from (of two probe tiles of one key the later scene's). */
function seedOf(ready: readonly ReadBake[]): SurfaceSeed {
  let lights: CacheLight[] | null = [];
  for (const [, s] of ready) lights = lights === null || s.lights === undefined ? null : [...lights, ...s.lights];
  const later = ready.map(([, s]) => gridsOf(s)).reverse();
  const decoded = new Map<string, SavedProbeGrid>();
  const probes = (key: string): SavedProbeGrid | null => {
    const t = later.find((by) => by.has(key))?.get(key);
    if (t === undefined) return null;
    let g = decoded.get(key);
    if (g === undefined) decoded.set(key, (g = savedProbeGrid(t)));
    return g;
  };
  return { parts: ready.map(([, s]) => partOf(s)), probes, lights };
}

/** A bake's tiles where they are drawn from: on the layers its pages are in. */
class TilesOnLayers {
  private readonly made = new Map<string, SavedSurfaceTile>();

  constructor(
    private readonly saved: SeedPart['tiles'],
    private readonly layers: readonly number[],
  ) {}

  /** The same one each time (undefined: none of this bake's, or on a page its file does not have). */
  get(key: string): SavedSurfaceTile | undefined {
    const had = this.made.get(key);
    if (had !== undefined) return had;
    const { layers } = this;
    const t = this.saved.get(key);
    if (t === undefined || t.blocks.some((b) => layers[b.page] === undefined)) return undefined;
    const on = { ...t, blocks: t.blocks.map((b) => ({ ...b, page: layers[b.page]! })) };
    this.made.set(key, on);
    return on;
  }
}

/** A bake that is drawn: the layers its pages are in, how many of them are sent, and its tiles once all are. */
interface DrawnBake {
  readonly saved: SavedSurfaceLight;
  readonly layers: readonly number[];
  sent: number;
  tiles: TilesOnLayers | null;
}

export interface SavedLightDiagnostics {
  /** Scenes whose saved light is drawn, tiles drawn from it, pages, probe tiles. */
  readonly scenes: number;
  readonly pages: number;
  readonly probeTiles: number;
  /** Terrain ring layers drawn from it. */
  readonly ringLayers: number;
  /** Why a scene's saved light could not be read (absent: none failed). */
  readonly error?: string;
}

/** What the materials read of the bakes: their pages, the lookup kept between its packings, and both as textures. */
class SavedReading {
  readonly pages = new SavedPages();
  readonly lookup = new SurfaceLookup();
  readonly textures = new SurfaceCacheTextures(1, 0, this.pages.texture);
  /** What the lookup was packed for last (empty: never), and when. */
  packedFor = '';
  packedAt = -Infinity;

  dispose(): void {
    this.textures.dispose();
    this.pages.dispose();
  }
}

/** How the bakes' files are read. */
export interface SavedLightFiles {
  /** A file's bytes by its asset id (absent: this page reads none). */
  readonly loadBytes?: ((assetId: string) => Promise<Uint8Array>) | undefined;
  /** Starts the worker that reads them (absent, or null from it: the page does). */
  readonly worker?: MeshWorkerFactory | undefined;
}

export class AdapterSavedLight {
  private readonly bakes: SavedBakes;
  private readonly reader: SavedLightReader;
  /** The followed scenes' bakes that are read, in the scenes' order, and what they are as one text. */
  private ready: readonly ReadBake[] = [];
  private readyKey = '';
  /** Those of them that have layers for their pages; those the device has no room for. */
  private readonly drawn = new Map<SavedSurfaceLight, DrawnBake>();
  private readonly refused = new Set<SavedSurfaceLight>();
  /** The layers of bakes that went, until the lookup names them no more. */
  private left: number[] = [];
  /** What the materials read (null: no bake came yet). */
  private reading: SavedReading | null = null;
  private bricks = new SavedBricks();
  private probesSent = false;
  private on = false;
  /** What the host was last handed as the live light's start. */
  private seedKey = '';
  private error: string | undefined;
  /** `?probes=off` draws without probes, saved ones too (a diagnostic comparison). */
  private readonly probesOn = pageFlagOn(pageSearch(), PROBES_URL_PARAM);

  constructor(
    private readonly host: SurfaceCacheHost,
    private readonly scene: THREE.Scene,
    private readonly probes: ProbeLightingHost | null,
    /** Takes what materials read of the bakes once the live light took over. */
    private readonly worn: WornTextures,
    { loadBytes, worker }: SavedLightFiles,
    changed: () => void,
  ) {
    const reader = createSavedLightReader(worker);
    this.reader = reader;
    this.bakes = new SavedBakes(loadBytes === undefined ? undefined : async (files) => reader.read(await Promise.all(files.map((f) => loadBytes(f)))), changed);
  }

  /** The project's bakes (sceneId → bake; an editing host replaces them). */
  setBakes(bakes: SceneBakes | null): void {
    this.bakes.setBakes(bakes);
  }

  /** The realized scenes (their bakes are drawn). */
  follow(sceneIds: Iterable<string>): void {
    this.bakes.follow(sceneIds);
  }

  /** Read the bake of a scene that is being prepared. */
  expect(sceneId: string): { readonly ready: Promise<void>; release(): void } {
    return this.bakes.prepare(sceneId);
  }

  /** Whether a followed scene has saved light to draw. */
  get wanted(): boolean {
    return this.bakes.wanted;
  }

  /** Whether a followed scene's bake is still being read (or not asked for yet). */
  get loading(): boolean {
    return this.bakes.loading;
  }

  /** Before a frame where the light is not live: the followed scenes' saved light, read and drawn. */
  frame(renderer: unknown = null): void {
    this.on = true;
    const read = this.bakes.read();
    this.error = read.error;
    if (read.key !== this.readyKey) this.take(read.ready, read.key);
    // Nothing else is resident where no light is made: what is not a bake's would only take the time its tiles need.
    else if (this.wanted && this.host.relightBudgetMs <= 0 && !this.host.cache.drawsSaved) this.setTiles();
    this.reading?.pages.frame();
    this.syncLookup(renderer);
    this.send(renderer as RegionTextureRenderer);
  }

  /** Before a frame where the light is live: the followed scenes' saved light, read and handed to the host as the live light's start. */
  seed(): void {
    const { ready, key } = this.bakes.read();
    this.seedWith(ready, key);
  }

  private seedWith(ready: readonly ReadBake[], key: string): void {
    if (key === this.seedKey) return;
    this.seedKey = key;
    this.host.seeding.set(ready.length === 0 ? null : seedOf(ready));
  }

  /** Other bakes are drawn from now on: one that went leaves with its tiles, one that came is yet to be sent. */
  private take(ready: readonly ReadBake[], key: string): void {
    this.ready = ready;
    this.readyKey = key;
    // The live light starts from the same once it runs.
    if (this.host.relightBudgetMs > 0) this.seedWith(ready, key);
    const stays = new Set(ready.map(([, s]) => s));
    for (const { saved, layers } of [...this.drawn.values()]) {
      if (stays.has(saved)) continue;
      this.drawn.delete(saved);
      this.left.push(...layers);
    }
    this.setTiles();
    this.bricks.set(ready);
    if (this.bricks.count === 0) this.dropProbes();
  }

  /** The cache's tiles stand where the bakes have them whose pages are all there: of two of one key the later scene's. */
  private setTiles(): void {
    const { cache, relightBudgetMs } = this.host;
    const from = this.ready.flatMap(([, s]) => this.drawn.get(s)?.tiles ?? []).reverse();
    const get = (key: string): SavedSurfaceTile | undefined => {
      for (const tiles of from) {
        const t = tiles.get(key);
        if (t !== undefined) return t;
      }
      return undefined;
    };
    // Where the live light is about to start, its own tiles are resident until a bake's are.
    cache.setSaved(from.length === 0 && relightBudgetMs > 0 ? null : { get }, this.reading?.pages.layers ?? 0);
  }

  /** Whether a bake's pages are still to be sent. */
  private get sending(): boolean {
    return this.ready.some(([, s]) => !this.refused.has(s) && ((d) => d === undefined || d.tiles === null || d.sent < s.pages)(this.drawn.get(s)));
  }

  /** The pages of the bakes that came, as many as there is time for (one at least); a bake's tiles are found once all of its pages are there. */
  private send(renderer: RegionTextureRenderer): void {
    // Another device has none of them: all are sent before anything is drawn on it.
    const lost = this.reading?.pages.lost(renderer) === true;
    if (lost) for (const d of this.drawn.values()) d.sent = 0;
    if (!this.sending) return;
    const reading = (this.reading ??= new SavedReading());
    const { pages, textures } = reading;
    pages.lost(renderer);
    let came = false;
    this.host.time.spend((more) => {
      let must = true;
      const goesOn = (): boolean => {
        const on = must || lost || more();
        must = false;
        return on;
      };
      for (const [, saved] of this.ready) {
        const d = this.drawn.get(saved) ?? this.layersFor(saved, pages, renderer);
        if (d === null) continue;
        for (; d.sent < saved.pages; d.sent += 1) {
          if (!goesOn()) return;
          pages.write(renderer, d.layers[d.sent]!, saved.texels, d.sent);
        }
        if (d.tiles !== null) continue;
        d.tiles = new TilesOnLayers(partOf(saved).tiles, d.layers);
        came = true;
      }
    });
    textures.setSavedPages(pages.texture);
    if (came) this.setTiles();
  }

  /** Layers for a bake's pages (null: more than the device has left; asked again once others went). */
  private layersFor(saved: SavedSurfaceLight, pages: SavedPages, renderer: RegionTextureRenderer): DrawnBake | null {
    const layers = this.refused.has(saved) ? null : pages.take(renderer, saved.pages);
    if (layers === null) {
      this.refused.add(saved);
      return null;
    }
    const d: DrawnBake = { saved, layers, sent: 0, tiles: null };
    this.drawn.set(saved, d);
    return d;
  }

  /** Before the frame's programs are built: the saved probes join the probe lighting (as live ones do). */
  prepare(): void {
    if (!this.on || !this.probesOn || this.probes === null || this.probesSent || this.bricks.count === 0) return;
    this.probes.setLive(this.bricks);
    this.probesSent = true;
  }

  /** Some of the saved light is not drawn yet: a bake just read, pages or probes still to be sent, or something resident the lookup lacks. */
  get behind(): boolean {
    return this.on && (this.bakes.news || this.sending || this.lookupBehind || (this.probesOn && this.probes !== null && this.bricks.count > 0 && (!this.probesSent || this.probes.behind)));
  }

  /** The lookup lacks some of what is resident, or names what is no longer (one with no tile in it yet is made with the first). */
  private get lookupBehind(): boolean {
    const { reading: r, host } = this;
    if (r === null || (r.packedFor === '' && this.left.length === 0 && !host.cache.holdsAny)) return false;
    return this.left.length > 0 || r.lookup.waiting > 0 || lookupKey(host) !== r.packedFor;
  }

  /** The lookup packed again when what is resident changed; the scene says it may be read once a tile was in it. */
  private syncLookup(renderer: unknown): void {
    const { reading: r, host } = this;
    if (r === null) return;
    const now = performance.now();
    // At once where a bake went: what it leaves is room for the next.
    if (this.lookupBehind && (this.left.length > 0 || r.lookup.waiting > 0 || now - r.packedAt >= LOOKUP_MS)) {
      const first = r.packedFor === '';
      if (!first || host.cache.holdsAny) {
        r.textures.setTable(packLookup(r.lookup, host), renderer);
        r.packedFor = lookupKey(host);
        r.packedAt = now;
      }
      if (this.left.length > 0) {
        r.pages.give(this.left);
        this.left = [];
        this.refused.clear();
      }
    }
    if (r.packedFor !== '') this.scene.userData[SURFACE_READ_LIVE_KEY] = r.textures;
  }

  private dropProbes(): void {
    if (this.probesSent) this.probes?.setLive(null);
    this.bricks = new SavedBricks();
    this.probesSent = false;
  }

  /** The light is live: nothing saved is drawn, but by draws whose programs for the live light are still to come. */
  drop(): void {
    if (!this.on) return;
    this.on = false;
    this.ready = [];
    this.readyKey = '';
    this.drawn.clear();
    this.refused.clear();
    this.left = [];
    const { reading } = this;
    if (reading !== null) {
      if (this.scene.userData[SURFACE_READ_LIVE_KEY] === reading.textures) delete this.scene.userData[SURFACE_READ_LIVE_KEY];
      this.worn.keep(reading.textures, () => reading.dispose());
      this.reading = null;
    }
    this.host.cache.setSaved(null);
    // The live probes take the probe lighting over themselves (their hold): what it has of the saved ones stands in until then.
    this.bricks = new SavedBricks();
    this.probesSent = false;
  }

  dispose(): void {
    this.reader.dispose();
    this.drop();
  }

  diagnostics(): SavedLightDiagnostics {
    const { ready, bricks } = this;
    const error = this.error ?? (this.refused.size > 0 ? 'this device has no room for all of the saved lighting' : undefined);
    return { scenes: ready.length, pages: ready.reduce((n, [, s]) => n + s.pages, 0), probeTiles: bricks.count, ringLayers: 0, ...(error !== undefined ? { error } : {}) };
  }
}
