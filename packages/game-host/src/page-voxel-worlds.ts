/**
 * A game page's voxel worlds: their draws, and the two ways the simulation's batches come: from its worker's messages,
 * or straight from the page's own simulation. Kit pieces draw from the build's kits through the piece table the
 * simulation derives with; their GLBs are read from the build's content and parsed as the page's models are, and a
 * chunk drawn before its kit's meshes are there builds those pieces when they arrive.
 *
 * Each picture of a split screen has draws of its own, in its own scene and round its own eye, fed by the same
 * batches, of which it draws its own part of the near ground (`@thirdlight/voxel` view-parts.ts); they draw with the
 * first picture's materials. The simulation has one page to talk to: what the pictures ask of it (the rooms their
 * see-through subjects stand in) and tell it (the far nodes they saw, the bytes they hold) goes as one. A picture that
 * comes while the game runs is given the worlds as they are by the page (drawn-worlds.ts), and the simulation never
 * notices.
 */
import { DEFAULT_VIEW_ID, type QualityLevelConfig, type VoxelTextureMap } from '@thirdlight/project-model';
import { qualityLevelOf, type Runtime, type VoxelCoverTable, type VoxelMaterialSources, type VoxelWorldPorts } from '@thirdlight/runtime';
import { residentBytes } from '@thirdlight/shared';
import { drawnLevelsOf, farSolidAt, fineBricksFromUrl, pageSearch, propCellsFromUrl, textureUnitGuardOf, VOXEL_LIGHT_STORES, VoxelFocusRooms, voxelKitImageRefs, VoxelKitMeshes, voxelKitMeshRefs, VoxelWorldDraws, walkBenchRays, type CoverTint, type GlbLoaderPort, type RendererInfo, type SceneAdapter, type VoxelDrawnLevels, type VoxelGridRenderer, type VoxelKitMaterialLike, type VoxelKitRecordLike, type VoxelKitTextures, type VoxelLightStore, type VoxelLookRecord, type VoxelMapFile, type VoxelWorldDrawsOptions, type WalkBenchKind, type WalkGpuRay } from '@thirdlight/three-adapter';
import { DrawnWorlds, farSeenTogether, type ChunkDrawBatch, type FarSeenWire, type PictureWorlds } from '@thirdlight/voxel';

import { withNearLight } from './frame-stats';
import { pageProfile } from './page-profile';
import { PictureRooms } from './picture-rooms';
import type { SimWorkerHandle } from './sim-protocol';
import { voxelMeter } from './voxel-meter';
import { pagePlants, type PagePlants, type PagePlantsRead, type PlantTilesRead } from './voxel-plants-page';
import { gridPlacementsFromUrl, gridStampFromUrl, presentVoxelWorlds, voxelDetailHeldFromUrl, type FollowedVoxelPorts, type PlayVoxelChange, type VoxelStreamsReport } from './voxel-play';
import { voxelWorkersArriving, type ShippedVoxelWorld } from './voxel-shipped';

/** Where a page's voxel worlds come from (`GamePageOptions.voxels` says each). */
export interface PageVoxels {
  readonly root: string;
  readonly worlds?: readonly ShippedVoxelWorld[];
  ports(streams: VoxelStreamsReport): FollowedVoxelPorts;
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
  /** The page's scene adapter (the first player's picture; null: not made yet). */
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
  /** Further pictures may come ({@link PageVoxelWorlds.beside}): the worlds as drawn so far are kept for them. */
  readonly split?: boolean;
  readonly onProblem?: ((code: string, message: string) => void) | undefined;
}

export type PageVoxelWorlds = ReturnType<typeof pageVoxelWorlds>;

/** The voxel worlds in a further picture. */
export interface PictureVoxels {
  readonly draws: VoxelWorldDraws;
  /** The rooms its see-through subjects stand in (its adapter's see-through reads them). */
  readonly rooms: VoxelFocusRooms;
  /** The levels its worlds are drawn at (its adapter's `voxelLevels`). */
  levels(): VoxelDrawnLevels;
  /** Its scene adapter was made: the worlds' lights join its scene, and it is given the worlds as they are. */
  adapterReady(): void;
  /** Whether what lies round its camera is there and settled. */
  nearSettled(): boolean;
  close(): void;
}

/** The voxel worlds in one picture: their draws, the rooms its subjects stand in, and its plants. */
interface Fed {
  readonly draws: VoxelWorldDraws;
  readonly rooms: VoxelFocusRooms;
  readonly plants: PagePlants;
  /** What of the worlds it draws (null: everything, on a page that never has another picture). */
  readonly part: PictureWorlds | null;
}

/**
 * The bytes the pictures' draws hold of the worlds, for the budgets where those run: each picture reports its own, and
 * a chunk counts what all that draw it hold together. The kits are the page's, the same in every picture.
 */
class DrawnBytes {
  /** By world and picture: the level-0 chunks it was given to draw, each with the bytes it said (0 until it has), and the rest summed. */
  private readonly worlds = new Map<string, Map<Fed, { readonly chunks: Map<string, number>; coarse: number; kits: number }>>();

  constructor(private readonly send: (world: string, bytes: number[], coarse: number, kits: number) => void) {}

  /** A picture is given a batch: what that takes away counts no more, though a report of it may still come. The chunks it took. */
  given(to: Fed, b: ChunkDrawBatch): string[] {
    if (b.closed === true) {
      this.worlds.delete(b.world);
      return [];
    }
    const { chunks } = this.of(b.world, to);
    const gone: string[] = [];
    for (const c of b.chunks) {
      if ((c.level ?? 0) !== 0) continue;
      const key = `${c.cx},${c.cy},${c.cz}`;
      if (c.kind === 'draw') chunks.set(key, chunks.get(key) ?? 0);
      else if (c.kind === 'remove' && chunks.delete(key)) gone.push(key);
    }
    return gone;
  }

  report(from: Fed, world: string, bytes: readonly number[], coarse: number, kits: number): void {
    const own = this.of(world, from);
    own.coarse = coarse;
    own.kits = kits;
    const told: string[] = [];
    for (let i = 0; i + 3 < bytes.length; i += 4) {
      const key = bytes.slice(i, i + 3).join(',');
      if (!own.chunks.has(key)) continue;
      own.chunks.set(key, bytes[i + 3]!);
      told.push(key);
    }
    this.tell(world, told);
  }

  /** These chunks as the pictures hold them now, and the sums. */
  tell(world: string, chunks: readonly string[]): void {
    const all = [...(this.worlds.get(world)?.values() ?? [])];
    const sum = (of: (p: (typeof all)[number]) => number): number => all.reduce((n, p) => n + of(p), 0);
    this.send(world, chunks.flatMap((key) => [...key.split(',').map(Number), sum((p) => p.chunks.get(key) ?? 0)]), sum((p) => p.coarse), Math.max(0, ...all.map((p) => p.kits)));
  }

  /** A picture went, with all it held. */
  left(p: Fed): void {
    for (const [world, of] of this.worlds) {
      const own = of.get(p);
      if (own === undefined) continue;
      of.delete(p);
      this.tell(world, [...own.chunks.keys()]);
    }
  }

  /** The worlds are drawn again from the start. */
  clear(): void {
    this.worlds.clear();
  }

  private of(world: string, p: Fed): { readonly chunks: Map<string, number>; coarse: number; kits: number } {
    let of = this.worlds.get(world);
    if (of === undefined) this.worlds.set(world, (of = new Map()));
    let own = of.get(p);
    if (own === undefined) of.set(p, (own = { chunks: new Map(), coarse: 0, kits: 0 }));
    return own;
  }
}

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
  // The worlds asked for again once another graphics device draws in place of a lost one.
  let again: (n: number) => void = () => undefined;
  // Where the see-through subjects stand goes there too: the worlds answer the rooms they are in.
  let focus: (n: number, cells: readonly number[]) => void = () => undefined;
  // A change made while the game runs goes where the worlds run (the worker's start sets it, or the page's own ports).
  let follow: (c: PlayVoxelChange) => void = () => undefined;
  const pictureRooms = new PictureRooms((n, cells) => focus(n, cells));
  const kitMeshes = new VoxelKitMeshes();
  if (voxelKitMeshRefs(kits.records).length + voxelKitImageRefs(kits.records).length > 0) void kitMeshes.load(kits.records, (ref) => kits.bytes(ref.assetId), kits.loader(), undefined, (assetId) => kits.texture(assetId), kits.materials);
  const kitSet = kitMeshes.world(kits.records, kits.seed);
  let coverTints: ReturnType<NonNullable<PageVoxelWorldsOptions['coverTints']>> | undefined;
  const levelsOf = (of: VoxelWorldDraws): VoxelDrawnLevels => drawnLevelsOf(of, (coverTints ??= o.coverTints?.()));
  /** The pictures beside the first, and what the next one is given: the worlds as drawn so far (null: none ever comes). */
  const further = new Map<Fed, { readonly anew: () => void }>();
  const drawn = o.split === true ? new DrawnWorlds() : null;
  /** A picture's draws and plants, in the scene of `adapter`, and what of the worlds it draws. */
  const fedIn = (part: PictureWorlds | null, adapter: () => SceneAdapter | null, own: Pick<VoxelWorldDrawsOptions, 'report'> & Partial<VoxelWorldDrawsOptions>): Fed => {
    const rooms = pictureRooms.make();
    const draws = new VoxelWorldDraws({
      // Play and exports draw voxel worlds with shadows: cast and received as static casters of the scene's cached maps.
      shadows: true,
      // Their near surfaces are lit by the page's lighting store (the level's tier's; `?voxelLight=off|volume` overrides).
      lighting: true,
      kits: kitSet,
      // The worlds' material tables from the build's material records.
      materials: materials as readonly VoxelLookRecord[],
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
      ...own,
    });
    // A world's large plants are read once its draws arrive, and drawn by the adapter's plants.
    return { draws, rooms, plants: pagePlants(voxels.plants, () => adapter()?.plants?.() ?? null, cover), part };
  };
  const releases = drawn === null ? [] : [residentBytes.register('voxelStream', () => drawn.bytes)];
  const bytes = drawn === null ? null : new DrawnBytes((world, chunks, coarse, kitBytes) => report(world, chunks, coarse, kitBytes));
  // The newest round of what each picture saw of a world's far field: they go together.
  const seen = new Map<string, Map<Fed, FarSeenWire>>();
  let rounds = 0;
  const saw = (picture: Fed, world: string, wire: FarSeenWire): void => {
    let of = seen.get(world);
    if (of === undefined) seen.set(world, (of = new Map()));
    of.set(picture, wire);
    farSeen(world, farSeenTogether([...of.values()], ++rounds));
  };
  // The number the worlds were asked for by since the graphics device went (0: not yet; null: it draws them).
  let lostAs: number | null = null;
  const first: Fed = fedIn(drawn?.picture(DEFAULT_VIEW_ID) ?? null, adapter, {
    // The voxel material pool streams the build's per-material map files by distance, sized by the level drawn.
    mapFile: textures.file,
    mapEdge: textures.edge,
    ...(onProblem !== undefined ? { onProblem } : {}),
    report: (world, chunks, coarse, kitBytes) => (bytes === null ? report(world, chunks, coarse, kitBytes) : bytes.report(first, world, chunks, coarse, kitBytes)),
    farSeen: (world, wire) => saw(first, world, wire),
    fineUnavailable: () => {
      if (fineOffSent) return;
      fineOffSent = true;
      fineOff();
    },
    walkFeed: (feed) => walkFeed(feed),
    again: (n) => {
      lostAs = n;
      again(n);
    },
  });
  const { draws } = first;
  const give = (to: Fed, b: ChunkDrawBatch): void => {
    to.plants.seen(b.world, b.closed === true);
    const { rooms: answer, ...rest } = b;
    const rooms = answer === undefined ? null : pictureRooms.of(to.rooms, answer);
    to.draws.receive({ ...rest, ...(rooms !== null ? { rooms } : {}), ...(to !== first && b.walk !== undefined ? { walkFeed: to.draws.walkFeed } : {}) });
  };
  // The worker starts while the page still reads its assets, and its batches arrive before the scene adapter exists:
  // the plants and the draws ask the adapter for the scene, the renderer and the warmer. Those batches wait here, in
  // order, and are applied when the adapter is made (`adapterReady`), before any later one.
  const early: ChunkDrawBatch[] = [];
  const apply = (b: ChunkDrawBatch): void => {
    drawn?.take(b);
    if (b.closed === true) seen.delete(b.world);
    const gone: string[] = [];
    for (const p of [first, ...further.keys()]) {
      const own = p.part?.of(b) ?? b;
      if (bytes !== null) gone.push(...bytes.given(p, own));
      give(p, own);
    }
    // What left a picture's part is still loaded, for another's.
    if (b.parts !== undefined && gone.length > 0) bytes?.tell(b.world, [...new Set(gone)]);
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
  /** The batches from here on hold the worlds from the start: the answer to asking `n`. */
  const anew = (n: number): void => {
    drawn?.clear();
    bytes?.clear();
    draws.anew(n);
    if (n !== lostAs) return;
    lostAs = null;
    for (const p of further.values()) p.anew();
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
  (globalThis as Record<string, unknown>)[VOXEL_PLAY_HOOK] = { stats: () => draws.stats(), edits: () => [...draws.edits], kits: () => kitMeshes.states(), setRelief: (s: { displace: boolean }) => draws.setRelief(s), carvedTriangles: () => draws.carvedTriangles(), showFar: (on: boolean) => draws.showFar(on), checkFarFeedback: () => draws.fars().forEach((f) => f.checkFeedback()), farSolidAt: (world: string, x: number, y: number, z: number) => farSolidAt(draws, world, x, y, z), meter: voxelMeter(draws, adapter), walk: walkHooks(draws), skyHeight: (world: string, x: number, z: number) => draws.sky(world)?.heightAt(x, z) ?? null, skyColumns: (world: string) => draws.sky(world)?.count ?? 0, shadowDraws: () => staticShadowDraws(adapter()), sun: () => draws.sunStats(), setSunOff: (off: boolean) => draws.setSunOff(off), sunProbe: (p: number[], eye?: number[]) => draws.sunProbe(p, eye), growGrids: () => draws.growGrids(), rooms: () => first.rooms.state(), pictures: () => [...further.keys()].map((p) => p.draws.stats()), light: voxelLightHooks(draws, adapter, materials as readonly VoxelLookRecord[]), cover: () => adapter()?.cover?.()?.diagnostics() ?? null, stampedModels: () => stampedModelsOf(adapter()), merging: () => mergingOf(adapter()), plants: () => adapter()?.plants?.()?.stats() ?? null, adapterDiagnostics: () => ((d) => (d?.ok === true ? d.diagnostics : null))(adapter()?.diagnostics()), gpuPasses: () => adapter()?.gpuPasses?.() ?? null, renderer: () => adapter()?.currentRenderer?.() ?? null, interaction: () => ((d) => (d?.ok === true ? (d.diagnostics.interaction ?? null) : null))(adapter()?.diagnostics()) };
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
    },
    /** The page's renderer changed: the worlds' draws go with a lost graphics device and are sent again for the next. */
    renderer(state: RendererInfo['state']): void {
      if (state === 'initialising') return;
      if (state !== 'ready') lostAs = 0;
      for (const p of [first, ...further.keys()]) if (state === 'ready') p.draws.restored(); else p.draws.lost();
    },
    /** Whether the worlds lost with a graphics device are as they were in every picture ({@link VoxelWorldDraws.whole}). */
    whole: (): boolean => [first, ...further.keys()].every((p) => p.draws.whole()),
    /** Batches waiting for the scene adapter (a check reads it). */
    waitingForAdapter: (): number => early.length,
    /** The rooms the see-through subjects stand in (the adapter's see-through reads them). */
    rooms: first.rooms,
    /** The levels the worlds are drawn at (the adapter's `voxelLevels`). */
    levels: (): VoxelDrawnLevels => levelsOf(draws),
    /**
     * The worlds in the further picture of a view, in the scene of `adapter`: given to it as they are once that is made
     * (what lies round `eye` first), then by the same batches as the first's.
     */
    beside(view: string, adapter: () => SceneAdapter | null, eye: () => readonly number[] | null): PictureVoxels {
      if (drawn === null || bytes === null) throw new Error('voxel worlds: further pictures were not announced');
      const part = drawn.picture(view);
      let given = false;
      let asked = 0;
      const fed: Fed = fedIn(part, adapter, {
        looks: draws.looks,
        report: (world, chunks, coarse, kitBytes) => bytes.report(fed, world, chunks, coarse, kitBytes),
        farSeen: (world, wire) => saw(fed, world, wire),
        // The walk's blocks are the page's, given by whatever feed these draws count (with the worlds, where it is on by then).
        walkFeed: (feed) => {
          if (given && feed !== 0) for (const b of part.walks(feed)) fed.draws.receive(b);
        },
        // The first picture asks for the worlds a graphics device took, for all.
        again: (n) => (asked = n),
      });
      return {
        draws: fed.draws,
        rooms: fed.rooms,
        levels: () => levelsOf(fed.draws),
        adapterReady(): void {
          given = true;
          fed.draws.lights.link();
          for (const world of drawn.worlds()) fed.plants.seen(world);
          // Between two graphics devices it waits for the worlds as the others do.
          if (lostAs !== null) fed.draws.lost();
          if ((lostAs ?? 0) > 0) fed.draws.restored();
          for (const b of part.whole(eye() ?? [0, 0, 0], fed.draws.walkFeed)) {
            bytes.given(fed, b);
            fed.draws.receive(b);
          }
          further.set(fed, { anew: () => fed.draws.anew(asked) });
        },
        nearSettled: () => given && part.covered().every((world) => fed.draws.farOf(world)?.cover.sent === true) && fed.draws.nearSettled(),
        close(): void {
          further.delete(fed);
          bytes.left(fed);
          pictureRooms.drop(fed.rooms);
          for (const of of seen.values()) of.delete(fed);
          fed.draws.dispose();
        },
      };
    },
    /** A world changed while the game runs: where it streams reads the named chunks again, the page its plant tiles. */
    changed(c: PlayVoxelChange): void {
      follow(c);
      const tiles = c.whole === true || c.reread === 'box' ? null : (c.plantTiles ?? []);
      if (tiles === null || tiles.length > 0) for (const p of [first, ...further.keys()]) p.plants.changed(c.world, tiles);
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
      focus = (n, cells) => h.post({ t: 'voxels.focus', n, cells });
      again = (n) => h.post({ t: 'voxels.again', n });
      return {
        ...h,
        listen: (onMessage) =>
          h.listen((m) => {
            const t = typeof m === 'object' && m !== null ? (m as { t?: unknown }).t : undefined;
            if (t === 'voxels') receive((m as { batch: ChunkDrawBatch }).batch);
            else if (t === 'voxels.again') anew((m as { n: number }).n);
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
      focus = (n, cells) => p.setFocus(n, cells);
      again = (n) => (anew(n), p.again());
      follow = (c) => p.changed(c);
      return p.ports;
    },
    dispose(): void {
      this.presented();
      for (const off of releases) off();
      for (const p of further.keys()) p.draws.dispose();
      draws.dispose();
      kitMeshes.dispose();
    },
  };
}

/**
 * A picture's scene adapter with the voxel worlds in it: `make` is given the worlds it draws. `further`: a further
 * picture of a split screen, its view's name and the game as it reads that (null: the page's first picture, whose
 * worlds are the page's own).
 */
export function overVoxelWorlds(worlds: PageVoxelWorlds | null, further: { readonly view: string; readonly runtime: Runtime } | null, make: (ground: PageVoxelWorlds | PictureVoxels | null) => SceneAdapter): SceneAdapter {
  if (worlds === null || further === null) return withNearLight(make(worlds), worlds?.draws ?? null);
  let made: SceneAdapter | null = null;
  const ground = worlds.beside(further.view, () => made, () => further.runtime.cameraView?.()?.position ?? null);
  const picture = withNearLight(make(ground), ground);
  const { dispose } = picture;
  made = Object.assign(picture, {
    dispose: () => {
      ground.close();
      made = null;
      return dispose();
    },
  });
  ground.adapterReady();
  return picture;
}
