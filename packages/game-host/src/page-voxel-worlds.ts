/**
 * A game page's voxel worlds: their draws, and the two ways the simulation's batches come: from its worker's messages,
 * or straight from the page's own simulation. Kit pieces draw from the build's kits through the piece table the
 * simulation derives with; their GLBs are read from the build's content and parsed as the page's models are, and a
 * chunk drawn before its kit's meshes are there builds those pieces when they arrive.
 *
 * The pictures of a split screen show one scene, and the worlds are drawn in it once, round every player; each picture
 * shows the near ground of its own view's part (`@thirdlight/voxel` view-parts.ts).
 */
import type { QualityLevelConfig, VoxelTextureMap } from '@thirdlight/project-model';
import { qualityLevelOf, type VoxelCoverTable, type VoxelMaterialSources, type VoxelWorldPorts } from '@thirdlight/runtime';
import { frameArbiter } from '@thirdlight/shared';
import { drawnLevelsOf, farSolidAt, fineBricksFromUrl, pageSearch, propCellsFromUrl, textureUnitGuardOf, VOXEL_LIGHT_STORES, VoxelFocusRooms, voxelKitImageRefs, VoxelKitMeshes, voxelKitMeshRefs, VoxelWorldDraws, walkBenchRays, type CoverTint, type GlbLoaderPort, type RendererInfo, type SceneAdapter, type VoxelDrawnLevels, type VoxelGridRenderer, type VoxelKitMaterialLike, type VoxelKitRecordLike, type VoxelKitTextures, type VoxelLightStore, type VoxelLookRecord, type VoxelMapFile, type WalkBenchKind, type WalkGpuRay } from '@thirdlight/three-adapter';
import type { ChunkDrawBatch, FarLightSource, FarSeenWire } from '@thirdlight/voxel';

import { pageProfile } from './page-profile';
import type { SimWorkerHandle } from './sim-protocol';
import { voxelMeter } from './voxel-meter';
import { pagePlants, type PagePlantsRead, type PlantTilesRead } from './voxel-plants-page';
import { gridPlacementsFromUrl, gridStampFromUrl, presentVoxelWorlds, voxelDetailHeldFromUrl, voxelHelpersFromUrl, type FollowedVoxelPorts, type PlayVoxelChange, type VoxelStreamsReport } from './voxel-play';
import { voxelWorkersArriving, voxelWorkersPlaying, type ShippedVoxelWorld } from './voxel-shipped';

/** Where a page's voxel worlds come from (`GamePageOptions.voxels` says each). */
export interface PageVoxels {
  readonly root: string;
  readonly worlds?: readonly ShippedVoxelWorld[];
  ports(streams: VoxelStreamsReport): FollowedVoxelPorts;
  /** Where a world's baked far light is read (Play: the backend's route; an export: its shipped files; absent: none drawn). */
  readonly light?: (world: string) => FarLightSource | null;
  readonly plants?: { readonly tiles: PlantTilesRead } | { readonly whole: PagePlantsRead };
  readonly streams?: VoxelStreamsReport;
}

/** The voxel materials' map files in the build, and their edges, known before they are read. */
export interface PageVoxelTextures {
  file(map: VoxelTextureMap, texture: string): Promise<VoxelMapFile>;
  edge(map: VoxelTextureMap, texture: string): number | null;
}

/** The build's voxel kits (the catalog's `voxelKits` block) and where their GLBs' verified bytes come from. */
export interface PageVoxelKits {
  readonly records: readonly VoxelKitRecordLike[];
  /** The project's piece seed (its settings): which of a slot's meshes each piece draws. */
  readonly seed: number;
  /** A kit mesh's model, at the version the build ships (the one its digest names). */
  bytes(assetId: string): Promise<{ bytes: Uint8Array; version: number; textures?: Readonly<Record<string, string>> } | null>;
  loader(): GlbLoaderPort;
  /** A texture asset of the build, decoded (a kit sheet's extracted image, a kit material's map). */
  readonly texture: VoxelKitTextures;
  /** The build's materials (shipped resolved): a kit naming one draws its texture set. */
  readonly materials: readonly VoxelKitMaterialLike[];
}

/** The stamped objects' models the page's adapter drew and cut at its last frame (null: none, or no adapter). */
function stampedModelsOf(a: SceneAdapter | null): { readonly drawn: number; readonly cut: number; readonly levels?: Readonly<Record<string, number>> } | null {
  const d = a?.diagnostics();
  return d?.ok === true ? (d.diagnostics.stampedModels ?? null) : null;
}

/** The page's static batching at its last frame: merged cells, those whose view draw holds triangles, members (null: off, or no adapter). */
function mergingOf(a: SceneAdapter | null): unknown {
  const d = a?.diagnostics();
  return d?.ok === true ? (d.diagnostics.batching?.merging ?? null) : null;
}

/**
 * The page's GPU occupancy walk for measuring runs and tests (`__tlVoxelPlay.walk`): its blocks, a check of the GPU's
 * hits against the CPU walk over the same blocks (rays of the bench's kinds round an eye, `@thirdlight/voxel`
 * walk-bench.ts, every other one stopped by solid instead of light), and the bench pass that walks a batch every frame
 * (null kind: stop).
 */
function walkHooks(draws: VoxelWorldDraws) {
  let reading: (() => void) | null = null;
  return {
    /** A bench's or a check's read of the GPU walk on or off (the batches carry walk blocks only while something reads them). */
    read: (on: boolean) => {
      if (on) reading ??= draws.readWalk();
      else {
        reading?.();
        reading = null;
      }
    },
    stats: (world: string) => {
      const g = draws.walk(world);
      return g === null ? null : { blocks: g.table.size, pages: g.table.pagesUsed, maxLevel: g.table.maxLevel, bytes: g.table.bytes, gpuBytes: g.gpuBytes, ...g.counters };
    },
    check: async (world: string, kinds: readonly WalkBenchKind[], n: number, eye: readonly [number, number, number]) => {
      const g = draws.walk(world);
      if (g === null) return null;
      const all = kinds.flatMap((k, i) => walkBenchRays(k, n, eye, 2, i + 1)).map((r, i): WalkGpuRay => (i % 2 === 1 ? { ...r, stop: 'solid' } : r));
      return g.check(all);
    },
    bench: (world: string, kind: WalkBenchKind | null, n: number, eye: readonly [number, number, number]) => {
      const g = draws.walk(world);
      if (g === null) return 0;
      if (kind === null) {
        g.setBench(null);
        return 0;
      }
      const list = walkBenchRays(kind, n, eye);
      g.setBench({ rays: list });
      return list.length;
    },
  };
}

/** The key light's cached static map draws so far (null: no cached shadow drawn): a bench times an edit's shadow by it. */
function staticShadowDraws(adapter: SceneAdapter | null): number | null {
  const d = adapter?.diagnostics();
  return d?.ok === true ? (d.diagnostics.shadowMaps?.staticTotal ?? null) : null;
}

/** The lighting store's hooks: which store, the light volume's state and cells, and the texture-unit guard's record. */
function voxelLightHooks(draws: VoxelWorldDraws, adapter: () => SceneAdapter | null, shipped: readonly VoxelLookRecord[]) {
  let records = shipped;
  return {
    /** The voxel material records the worlds draw from now (the build's, or the last set). */
    materials: () => records,
    /**
     * Other records from now on, as a record edit reaches the editor's views (a check of what it does in Play: the
     * worlds' tables rewritten and the light volume's cells beside a changed material; a build's records never change).
     * The ms the volume's look took (null: no volume), and whether anything changed.
     */
    setMaterials: (next: readonly VoxelLookRecord[]) => {
      records = next;
      const changed = draws.setMaterials(next);
      return { changed, volume: draws.lightVolume()?.diagnostics()['looksChanged'] ?? null };
    },
    store: () => draws.lightStore.current,
    /**
     * The texture-unit guard's record from now on: the device's limit, the programs refused, and each program seen
     * (material, its sampled fragment textures by name, admitted or not). Null: no guard on this renderer.
     */
    textureUnits: () => {
      const r = adapter()?.currentRenderer?.() ?? null;
      const g = r === null ? null : textureUnitGuardOf(r as object);
      if (g === null) return null;
      g.recording = true;
      return { limit: g.limit(), over: g.over, programs: [...g.programs.values()] };
    },
    /** Another store from now on (`off` or `volume`; anything else is `off`). */
    setStore: (store: string) => draws.setLightStore((VOXEL_LIGHT_STORES as readonly string[]).includes(store) ? (store as VoxelLightStore) : 'off'),
    /** How far the volume's light has caught up (cell faces written, bricks stale, blocks waiting; null: the store is not the volume): cheap, read every frame by a bench. */
    progress: () => draws.lightVolume()?.progress() ?? null,
    /** Every brick of the volume stale at once (a bench keeps it relighting while it measures the GPU). */
    relightAll: () => draws.lightVolume()?.relightAll(),
    /** The light volume's light in the scene's lights (true, as made) or out of them (a measurement of what its node costs the lit programs). */
    volumeLightShown: (on: boolean) => draws.lightVolume()?.setLightShown(on) ?? null,
    /** What the light volume holds (null: the store is not the volume). */
    volume: () => draws.lightVolume()?.diagnostics() ?? null,
    /** Cells of the light volume read back from the GPU at world points (metres; or a level's cells, `{ points, level }`), the CPU's rule beside each. */
    volumeCells: (at: number[][] | { points: number[][]; level: number }) => (Array.isArray(at) ? draws.lightVolume()?.cells(at) : draws.lightVolume()?.cells(at.points, at.level)) ?? Promise.resolve(null),
    /** The CPU path-traced reference beside the light volume's cells read back (a check: seconds of page time; see `VoxelLightVolume.reference`). */
    volumeReference: (o: Parameters<NonNullable<ReturnType<VoxelWorldDraws['lightVolume']>>['reference']>[0]) => draws.lightVolume()?.reference(o) ?? Promise.resolve(null),
    /** The lamp lists of the light volume's bricks (level 0, or `{ points, level }`) holding world points (metres) read back from the GPU, the CPU's rule beside each. */
    volumeLamps: (at: number[][] | { points: number[][]; level: number }) => (Array.isArray(at) ? draws.lightVolume()?.lampLists(at) : draws.lightVolume()?.lampLists(at.points, at.level)) ?? Promise.resolve(null),
  };
}

/** The test hook on a game page with voxel worlds: what is drawn, the ground cover as the cover path holds it, each edit's way to the screen, the kit meshes' states, near surfaces drawn carved or flat, the far field shown or hidden, the GPU headroom meter's knobs (voxel-meter.ts), and the renderer a bench counts passes on with its own wrappers. */
const VOXEL_PLAY_HOOK = '__tlVoxelPlay';

export interface PageVoxelWorldsOptions {
  readonly voxels: PageVoxels;
  /** The page's scene adapter (null: not made yet). */
  readonly adapter: () => SceneAdapter | null;
  readonly kits: PageVoxelKits;
  readonly qualityLevels: readonly QualityLevelConfig[];
  readonly materials: VoxelMaterialSources;
  readonly cover: VoxelCoverTable;
  readonly stampedModels: readonly string[];
  readonly textures: PageVoxelTextures;
  /** The ground's colour where its cover ends: read once a picture is made with the levels the worlds are drawn at. */
  readonly coverTints?: () => () => ReadonlyMap<number, CoverTint> | undefined;
  readonly startLevel: string | undefined;
  readonly onProblem?: ((code: string, message: string) => void) | undefined;
}

export type PageVoxelWorlds = ReturnType<typeof pageVoxelWorlds>;

/** The page's voxel worlds. */
export function pageVoxelWorlds(o: PageVoxelWorldsOptions) {
  const { voxels, adapter, kits, qualityLevels, materials, cover, stampedModels, textures, startLevel, onProblem } = o;
  let report: (world: string, bytes: number[], coarse: number, kits: number) => void = () => undefined;
  let farSeen: (world: string, seen: FarSeenWire) => void = () => undefined;
  // Fine far bricks asked for on a page that cannot build them (WebGL 2): the simulation turns them off once.
  let fineOff: () => void = () => undefined;
  let fineOffSent = false;
  // The page's walk feed goes to where the worlds run (the worker's start message carries the one it has then).
  let walkFeed: (feed: number) => void = () => undefined;
  // Its first picture too: the voxel workers leave the page more threads until then.
  let presented: () => void = () => undefined;
  // And whether somebody looks at one: fewer of them are busy at once then.
  let playing: (on: boolean, most?: number) => void = () => undefined;
  const helpers = voxelHelpersFromUrl(pageSearch());
  let shows = false;
  const tellPlaying = (): void => playing(shows && !frameArbiter.unseen && helpers !== Infinity, helpers);
  const endCover = frameArbiter.onCover(tellPlaying);
  // The worlds asked for again once another graphics device draws in place of a lost one.
  let again: (n: number) => void = () => undefined;
  // Where the see-through subjects stand goes there too: the worlds answer the rooms they are in.
  let focus: (n: number, cells: readonly number[]) => void = () => undefined;
  // A change made while the game runs goes where the worlds run (the worker's start sets it, or the page's own ports).
  let follow: (c: PlayVoxelChange) => void = () => undefined;
  const rooms = new VoxelFocusRooms((n, cells) => focus(n, cells));
  const kitMeshes = new VoxelKitMeshes();
  if (voxelKitMeshRefs(kits.records).length + voxelKitImageRefs(kits.records).length > 0) void kitMeshes.load(kits.records, (ref) => kits.bytes(ref.assetId), kits.loader(), undefined, (assetId) => kits.texture(assetId), kits.materials);
  const kitSet = kitMeshes.world(kits.records, kits.seed);
  let coverTints: ReturnType<NonNullable<PageVoxelWorldsOptions['coverTints']>> | undefined;
  const draws = new VoxelWorldDraws({
    // Play and exports draw voxel worlds with shadows: cast and received as static casters of the scene's cached maps.
    shadows: true,
    // Their near surfaces are lit by the page's lighting store (the level's tier's; `?voxelLight=off|volume` overrides).
    lighting: true,
    kits: kitSet,
    // The worlds' material tables from the build's material records.
    materials: materials as readonly VoxelLookRecord[],
    // The voxel material pool streams the build's per-material map files by distance, sized by the level drawn.
    mapFile: textures.file,
    mapEdge: textures.edge,
    ...(onProblem !== undefined ? { onProblem } : {}),
    eye: () => adapter()?.cameraEye?.() ?? null,
    residency: { level: () => adapter()?.qualityLevelSettings?.() ?? qualityLevelOf(qualityLevels, startLevel), memory: () => adapter()?.pageMemory?.() ?? null },
    scene: () => adapter()?.threeScene?.() ?? null,
    // Ground cover arrives with the draws and is drawn by the scene's point-set cover path.
    cover: () => adapter()?.cover?.()?.voxels ?? null,
    // What the worlds will draw has its programs built ahead by the scene adapter (a scene's ready waits for them).
    warm: (d) => adapter()?.warm?.(d),
    // The grids upload through the renderer once it can draw.
    renderer: () => (adapter()?.rendererStarting() === false ? ((adapter()?.currentRenderer?.() ?? null) as VoxelGridRenderer | null) : null),
    rooms,
    // The liquid draws with the scene's material library (its clock, the waves' wind, the tier's terms, graphs).
    fluid: () => adapter()?.materialLibrary?.()?.fluid ?? null,
    // The light volume's lamps: the clustered lights' record of them.
    lamps: () => adapter()?.localLights?.() ?? null,
    ...(voxels.light !== undefined ? { farLight: voxels.light } : {}),
    report: (world, bytes, coarse, kitBytes) => report(world, bytes, coarse, kitBytes),
    farSeen: (world, seen) => farSeen(world, seen),
    fineUnavailable: () => {
      if (fineOffSent) return;
      fineOffSent = true;
      fineOff();
    },
    walkFeed: (feed) => walkFeed(feed),
    again: (n) => again(n),
  });
  // A world's large plants are read once its draws arrive, and drawn by the adapter's plants.
  const plants = pagePlants(voxels.plants, () => adapter()?.plants?.() ?? null, cover);
  // The worker starts while the page still reads its assets, and its batches arrive before the scene adapter exists:
  // the plants and the draws ask the adapter for the scene, the renderer and the warmer. Those batches wait here, in
  // order, and are applied when the adapter is made (`adapterReady`), before any later one.
  const early: ChunkDrawBatch[] = [];
  const apply = (b: ChunkDrawBatch): void => {
    plants.seen(b.world, b.closed === true);
    draws.receive(b);
  };
  const applyEarly = (): void => {
    for (const b of early.splice(0)) apply(b);
  };
  const receive = (b: ChunkDrawBatch): void => {
    if (adapter() === null) {
      early.push(b);
      return;
    }
    applyEarly();
    apply(b);
  };
  // The profile's voxel counters (what is drawn and waiting) and its GPU room: this page has the headroom meter.
  pageProfile.attach({
    voxels: () => {
      const s = draws.stats();
      let chunks = 0;
      let instances = 0;
      let triangles = 0;
      let farGpuBytes = 0;
      for (const w of Object.values(s.worlds)) {
        chunks += w.chunks;
        instances += w.instances;
        triangles += w.triangles + w.far.triangles;
        farGpuBytes += w.far.gpuBytes;
      }
      return { chunks, instances, triangles, farGpuBytes, batchesWaiting: s.waiting };
    },
    meter: () => true,
  });
  (globalThis as Record<string, unknown>)[VOXEL_PLAY_HOOK] = { stats: () => draws.stats(), edits: () => [...draws.edits], kits: () => kitMeshes.states(), setRelief: (s: { displace: boolean }) => void (draws.relief.displace = s.displace), carvedTriangles: () => draws.relief.triangles(adapter()?.currentRenderer?.() ?? null), showFar: (on: boolean) => draws.showFar(on), checkFarFeedback: () => draws.fars().forEach((f) => f.checkFeedback()), farSolidAt: (world: string, x: number, y: number, z: number) => farSolidAt(draws, world, x, y, z), meter: voxelMeter(draws, adapter), walk: walkHooks(draws), skyHeight: (world: string, x: number, z: number) => draws.sky(world)?.heightAt(x, z) ?? null, skyColumns: (world: string) => draws.sky(world)?.count ?? 0, shadowDraws: () => staticShadowDraws(adapter()), sun: () => draws.sunStats(), setSunOff: (off: boolean) => draws.setSunOff(off), sunProbe: (p: number[], eye?: number[]) => draws.sunProbe(p, eye), growGrids: () => draws.growGrids(), rooms: () => rooms.state(), light: voxelLightHooks(draws, adapter, materials as readonly VoxelLookRecord[]), cover: () => adapter()?.cover?.()?.diagnostics() ?? null, stampedModels: () => stampedModelsOf(adapter()), merging: () => mergingOf(adapter()), plants: () => adapter()?.plants?.()?.stats() ?? null, adapterDiagnostics: () => ((d) => (d?.ok === true ? d.diagnostics : null))(adapter()?.diagnostics()), gpuPasses: () => adapter()?.gpuPasses?.() ?? null, renderer: () => adapter()?.currentRenderer?.() ?? null, interaction: () => ((d) => (d?.ok === true ? (d.diagnostics.interaction ?? null) : null))(adapter()?.diagnostics()) };
  return {
    draws,
    kitMeshes,
    /** The scene adapter was made: its voxel worlds' lights join it with the objects naming them, and the batches that came before it are applied now, in the order they came. */
    adapterReady(): void {
      draws.lights.link();
      applyEarly();
    },
    /** The page showed a picture, or goes (heard once). */
    presented(): void {
      const first = presented;
      presented = () => undefined;
      first();
      if (shows) return;
      shows = true;
      tellPlaying();
    },
    /** The page's renderer changed: the worlds' draws go with a lost graphics device and are sent again for the next. */
    renderer(state: RendererInfo['state']): void {
      if (state === 'ready') draws.restored();
      else if (state !== 'initialising') draws.lost();
    },
    /** Whether the worlds lost with a graphics device are as they were ({@link VoxelWorldDraws.whole}). */
    whole: (): boolean => draws.whole(),
    /** Batches waiting for the scene adapter (a check reads it). */
    waitingForAdapter: (): number => early.length,
    /** The rooms the see-through subjects stand in (the adapter's see-through reads them). */
    rooms,
    /** The levels the worlds are drawn at (the adapter's `voxelLevels`). */
    levels: (): VoxelDrawnLevels => drawnLevelsOf(draws, (coverTints ??= o.coverTints?.())),
    /** A world changed while the game runs: where it streams reads the named chunks again, the page its plant tiles. */
    changed(c: PlayVoxelChange): void {
      follow(c);
      const tiles = c.whole === true || c.reread === 'box' ? null : (c.plantTiles ?? []);
      if (tiles === null || tiles.length > 0) plants.changed(c.world, tiles);
    },
    /** The worker's batches go to the draws; the drawn bytes go back to it. */
    worker(h: SimWorkerHandle | null): SimWorkerHandle | null {
      if (h === null) return null;
      follow = (change) => h.post({ t: 'voxels.changed', change });
      report = (world, bytes, coarse, kitBytes) => h.post({ t: 'voxels.drawn', world, bytes, coarse, kits: kitBytes });
      farSeen = (world, seen) => h.post({ t: 'voxels.farSeen', world, seen });
      fineOff = () => h.post({ t: 'voxels.fine', on: false });
      walkFeed = (feed) => h.post({ t: 'voxels.walk', feed });
      presented = () => h.post({ t: 'voxels.presented' });
      playing = (on, most) => h.post({ t: 'voxels.playing', on, ...(most !== undefined ? { most } : {}) });
      focus = (n, cells) => h.post({ t: 'voxels.focus', n, cells });
      again = (n) => h.post({ t: 'voxels.again', n });
      return {
        ...h,
        listen: (onMessage) =>
          h.listen((m) => {
            const t = typeof m === 'object' && m !== null ? (m as { t?: unknown }).t : undefined;
            if (t === 'voxels') receive((m as { batch: ChunkDrawBatch }).batch);
            else if (t === 'voxels.again') draws.anew((m as { n: number }).n);
            else if (t === 'voxels.streams') voxels.streams?.((m as { worlds: readonly string[] }).worlds);
            else onMessage(m);
          }),
      };
    },
    /** The page's own simulation opens its worlds through these ports. */
    single(): VoxelWorldPorts {
      const p = presentVoxelWorlds(voxels.ports((worlds) => voxels.streams?.(worlds)), (b) => receive(b), kits.records, kits.seed, qualityLevels, materials, fineBricksFromUrl(pageSearch()), draws.walkFeed, gridPlacementsFromUrl(pageSearch()), gridStampFromUrl(pageSearch()), cover, stampedModels, voxelDetailHeldFromUrl(pageSearch()), propCellsFromUrl(pageSearch()) ?? undefined);
      report = (world, bytes, coarse, kitBytes) => p.drawn(world, bytes, coarse, kitBytes);
      farSeen = (world, seen) => p.farSeen(world, seen);
      fineOff = () => p.setFine(false);
      walkFeed = (feed) => p.setWalkFeed(feed);
      voxelWorkersArriving(true);
      presented = () => voxelWorkersArriving(false);
      playing = voxelWorkersPlaying;
      focus = (n, cells) => p.setFocus(n, cells);
      again = (n) => (draws.anew(n), p.again());
      follow = (c) => p.changed(c);
      return p.ports;
    },
    dispose(): void {
      this.presented();
      endCover();
      playing(false);
      draws.dispose();
      kitMeshes.dispose();
    },
  };
}
