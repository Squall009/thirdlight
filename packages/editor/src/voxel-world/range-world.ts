/**
 * A project's voxel world opened over HTTP, as the voxel world page, Play
 * and the editor's Scene view open one: the world's manifest and listed
 * region files from its route, a chunk source reading those files by range
 * (a file the world does not list holds only air), and a pool of module
 * workers decoding and deriving its chunks.
 *
 * The files change under an open world when an edit is applied (by the
 * page itself, the editor, or MCP): the change names the files rewritten
 * with their new tags and the chunks to read again, and `applyChange`
 * hands those to the streamer. A world changed some other way (a revision
 * missed, files restored) is read again whole (`readAgain`).
 *
 * The backend builds the far cache under a change after answering it, once
 * no more came for FAR_FOLLOW_SETTLE_MS; asked for the far cache, it builds
 * what waits before answering. So a world whose far field was read asks for
 * it that long after its last change and then reads the far nodes over the
 * changed chunks again (and only those: nothing near is derived again).
 */
import { decompress } from 'fzstd';
import { hexToBytes, reach, readAgain, utf8Decode } from '@thirdlight/shared';
import { chunkGrid, farSeaSource, regionFilesColumns, type FarSeaSource, type WorldColumns, ComposedChunkSource, decodeSeaMask, pageVoxelWorkers, SEA_MASK_FILE, SeaChunkSource, type SeaMask, type SeaSpec, FAR_BAKED_LEVELS, FAR_FOLLOW_SETTLE_MS, FAR_MIN_LEVEL, FAR_GAS_LEVELS, FAR_LIQUID_LEVELS, eventTargetWorker, gridChunkExtent, OPEN_REGION_FILES, regionFarSource, RegionChunkSource, STREAM_POOL_SETTINGS, WORLD_GRID_ID, WorkerPool, type CellBox, type ChunkBox, type ChunkCoord, type ChunkEdge, type ChunkGrid, type ChunkSource, type FarNodeSource, type PlacedGrid, placedGridProblem, type VoxelStreamer } from '@thirdlight/voxel';
import { rangeByteSource, type RangeReadStats } from './range-reads';

export interface VoxelWorldManifest {
  readonly revision: number;
  readonly worldId: string;
  readonly edge: number;
  readonly layout: 'stacked' | 'column';
  readonly footprint: 512 | 1024;
}

/** What a world's route answers. */
interface WorldInfo {
  ok: boolean;
  manifest?: VoxelWorldManifest;
  files?: Array<{ name: string; etag: string | null }>;
  /** The world grid's prop overlay files (absent: none). */
  props?: Array<{ name: string; etag: string | null }>;
  /** The structure grids' region files (format 3 worlds), their prop overlays, and where each one's structure object places it (absent: none does). */
  grids?: Array<{ id: number; files: Array<{ name: string; etag: string | null }>; props?: Array<{ name: string; etag: string | null }>; place?: PlacedGrid }>;
  error?: { message: string };
}

/**
 * The cell box of whole chunks (a structure grid's change names its chunks only): what a refresh of them derives
 * again round.
 */
export function chunksCellBox(chunks: ReadonlyArray<readonly [number, number, number]>, edge: number): CellBox {
  const min = [Infinity, Infinity, Infinity];
  const max = [-Infinity, -Infinity, -Infinity];
  for (const c of chunks) for (let a = 0; a < 3; a++) {
    min[a] = Math.min(min[a]!, c[a]! * edge);
    max[a] = Math.max(max[a]!, c[a]! * edge + edge - 1);
  }
  return { minX: min[0]!, minY: min[1]!, minZ: min[2]!, maxX: max[0]!, maxY: max[1]!, maxZ: max[2]! };
}

/** A structure grid's chunks a change named, read again by its streamer (only what they reach derived again). */
export function refreshGridChunks(streamer: VoxelStreamer, chunks: ReadonlyArray<readonly [number, number, number]>, parts: number, materialSwaps: readonly number[] | undefined): void {
  if (chunks.length === 0) return;
  streamer.refresh(chunks.map(([cx, cy, cz]) => ({ cx, cy, cz })), chunksCellBox(chunks, streamer.grid.edge), parts, materialSwaps);
}

/** What {@link RangeWorld.follow} did with a change: one already held, applied in place, or the world read again whole. */
export type FollowResult = { readonly kind: 'old' } | { readonly kind: 'applied' } | { readonly kind: 'again'; readonly problem: string | null };

/** A change the backend applied to a world: a command's answer, or the editor feed's `voxelsChanged`. */
export interface WorldChange {
  readonly revision: number;
  readonly chunks: ReadonlyArray<readonly [number, number, number]>;
  readonly box: CellBox;
  readonly parts: number;
  /** The change's material changes (absent: unknown, a shader-only change may move cells to another kit's pieces). */
  readonly materialSwaps?: readonly number[];
  readonly files: ReadonlyArray<{ readonly name: string; readonly etag: string | null }>;
  /** The structure grids' chunks that changed, by grid (absent: none). */
  readonly grids?: ReadonlyArray<{ readonly grid: number; readonly chunks: ReadonlyArray<readonly [number, number, number]> }>;
  /** The water a stroke wrote after its edit (absent: none): its chunks, its cells' box and the parts it feeds (the liquid part). */
  readonly water?: { readonly box: CellBox; readonly parts: number; readonly chunks: ReadonlyArray<readonly [number, number, number]> };
  /** `box`: the chunks are not listed (a heightmap import, its undo or redo): what is held in `box` is read again. */
  readonly reread?: 'box';
}

/** The chunks held (`resident`) that lie in a cell box: what a change that lists no chunks reads again. */
export function residentInBox(resident: Iterable<ChunkCoord>, box: CellBox, grid: ChunkGrid): ChunkCoord[] {
  const s = grid.shift;
  const out: ChunkCoord[] = [];
  for (const c of resident) if (c.cx >= box.minX >> s && c.cx <= box.maxX >> s && c.cy >= box.minY >> s && c.cy <= box.maxY >> s && c.cz >= box.minZ >> s && c.cz <= box.maxZ >> s) out.push(c);
  return out;
}

/**
 * One chunk in each far node of the lowest far level over a cell box: the far field's refresh marks every node over
 * the box (and their ancestors) from these, a few per node instead of one per chunk.
 */
export function farNodeSamples(box: CellBox, grid: ChunkGrid): ChunkCoord[] {
  const s = grid.shift;
  const k = FAR_MIN_LEVEL;
  const out: ChunkCoord[] = [];
  for (let nx = box.minX >> s >> k; nx <= box.maxX >> s >> k; nx++)
    for (let ny = box.minY >> s >> k; ny <= box.maxY >> s >> k; ny++) for (let nz = box.minZ >> s >> k; nz <= box.maxZ >> s >> k; nz++) out.push({ cx: nx << k, cy: ny << k, cz: nz << k });
  return out;
}

/**
 * A region file as a change names it: the world grid's `<name>` (null), a structure grid's `grid-<id>/<name>`, a
 * prop overlay's `props/<name>` (the world grid's) or `grid-<id>/props/<name>`.
 */
function gridFileOf(name: string): { grid: number; name: string; props: boolean } | null {
  const o = /^(?:grid-(\d+)\/)?props\/([^/]+)$/.exec(name);
  if (o !== null) return { grid: o[1] === undefined ? WORLD_GRID_ID : Number(o[1]), name: o[2]!, props: true };
  const m = /^grid-(\d+)\/(.+)$/.exec(name);
  return m === null ? null : { grid: Number(m[1]), name: m[2]!, props: false };
}

/**
 * The chunk source of one lattice as every reader of a project's world reads it: its region files by range, with its
 * prop overlay's laid over them (`ComposedChunkSource`, the one composition). `listed` / `props` are the files the
 * world lists now (read when a file is opened, so a change's new tags are seen); `base` is the lattice's route.
 */
export function latticeChunkSource(o: { readonly base: string; readonly worldId: Uint8Array; readonly gridId: number; readonly grid: ChunkGrid; readonly manifest: VoxelWorldManifest; readonly listed: ReadonlyMap<string, string | null>; readonly props: ReadonlyMap<string, string | null>; readonly headers: Readonly<Record<string, string>>; readonly stats?: RangeReadStats }): { source: ChunkSource; regions: RegionChunkSource; overlay: RegionChunkSource } {
  const opts = { worldId: o.worldId, gridId: o.gridId, grid: o.grid, layout: o.manifest.layout, footprint: o.manifest.footprint, maxOpen: OPEN_REGION_FILES } as const;
  const regions = new RegionChunkSource({ ...opts, open: (name) => (o.listed.has(name) ? rangeByteSource(`${o.base}/regions/${encodeURIComponent(name)}`, o.headers, o.stats) : null) });
  const overlay = new RegionChunkSource({ ...opts, open: (name) => (o.props.has(name) ? rangeByteSource(`${o.base}/props/${encodeURIComponent(name)}`, o.headers, o.stats) : null) });
  return { source: new ComposedChunkSource({ grid: o.grid, base: regions, props: overlay, decompress }), regions, overlay };
}

export interface RangeWorldOptions {
  /** The world's route (manifest and file list); its region files are under `<url>/regions/<file>`. */
  readonly url: string;
  /** Sent with every request (the editor's token; none on Play's locator). */
  readonly headers?: Readonly<Record<string, string>>;
  /** The voxel worker script. */
  readonly workerUrl: string;
  /** Derive workers, a pool of exactly this many (a bench's or a test's); absent: a share of the page's budget (`pageVoxelWorkers`). */
  readonly workers?: number;
  /** The workers' name (dev tools). */
  readonly workerName?: string;
  readonly stats?: RangeReadStats;
}

/** How often a far cache the backend is still building is asked for again (ms). */
export const FAR_CACHE_POLL_MS = 2000;

/** What the far cache's route answers. */
interface FarInfo {
  ok: boolean;
  manifest?: { minLevel: number; maxLevel: number; levels: Array<{ level: number; regions: string[] }>; bricks?: { levels: Array<{ level: number; regions: string[] }> }; fine?: { levels: Array<{ level: number; regions: string[]; columns: string[] }> }; liquid?: { levels: Array<{ level: number; regions: string[] }> }; gas?: { levels: Array<{ level: number; regions: string[] }> } };
  /** The fine bake the world's scenes ask (absent: none, 2 m). */
  fine?: { bakeLevel: number; levels: Array<{ level: number; done: number; total: number }> };
  /** The world's sea as its scenes set it (absent: none); its mask is the cache's `sea.bin`. */
  sea?: SeaSpec;
  files?: Array<{ name: string; etag: string }>;
  error?: { code: string; message: string };
}

/** The world's sea as the far route last answered it: its spec and mask (null: none, or not read yet), the mask's tag. */
export interface RangeSea {
  state: { readonly spec: SeaSpec; readonly mask: SeaMask } | null;
  etag: string | null;
}

/**
 * The sea of a far info read into `sea`: its mask fetched (`<url>/far/sea/sea.bin`) when its tag changed. Answers
 * whether the mask or the spec changed.
 */
async function readSea(url: string, headers: Readonly<Record<string, string>>, info: FarInfo, sea: RangeSea): Promise<boolean> {
  const file = info.files?.find((f) => f.name === SEA_MASK_FILE);
  if (info.sea === undefined || file === undefined) {
    const had = sea.state !== null;
    sea.state = null;
    sea.etag = null;
    return had;
  }
  const spec = info.sea;
  if (file.etag === sea.etag && sea.state !== null && sea.state.spec.level === spec.level && sea.state.spec.material === spec.material) return false;
  const mask = await readAgain(() => reach(SEA_MASK_FILE, () => fetch(`${url}/far/sea/${SEA_MASK_FILE}`, { headers }))).catch(() => null);
  if (mask === null) return false;
  sea.state = { spec, mask: decodeSeaMask(new Uint8Array(mask.bytes)) };
  sea.etag = file.etag;
  return true;
}

/**
 * A world's far cache read by range from its route (`<url>/far`, its files
 * under `<url>/far/L<level>/<file>`): the manifest is asked for when the far
 * field first reads its index, and again every {@link FAR_CACHE_POLL_MS}
 * while the backend is still building it (answered 202 `far_cache_building`:
 * `building()` then holds until the manifest arrives, with the backend's words).
 */
function rangeFarSource(url: string, grid: ChunkGrid, worldId: Uint8Array, manifest: Pick<VoxelWorldManifest, 'footprint' | 'layout'>, regionNames: () => Iterable<string>, headers: Readonly<Record<string, string>>, sea: RangeSea, stats?: RangeReadStats): FarNodeSource & { readonly opened: () => boolean } {
  const footprint = manifest.footprint;
  let inner: FarNodeSource | null = null;
  // The sea past the far nodes, made again when the sea read changes (the same object while it holds).
  let seaOf: { readonly state: RangeSea['state']; readonly source: FarSeaSource | null } = { state: null, source: null };
  /** The far field asked for the index (a page drawing no far field never does). */
  let asked = false;
  /** The backend's words while it answers `far_cache_building` (null: it does not, or not asked yet). */
  let building: string | null = null;
  const ready = (async (): Promise<FarNodeSource> => {
    for (;;) {
      const info = await readJson<FarInfo>('the far cache', `${url}/far`, headers);
      if (info.ok && info.manifest !== undefined) {
        building = null;
        await readSea(url, headers, info, sea);
        const m = info.manifest;
        // Baked bricks files open at their level past FAR_BAKED_LEVELS, the liquid channel's past FAR_LIQUID_LEVELS, the gas
        // channel's past FAR_GAS_LEVELS (the far source's reads of them).
        const folder = (level: number): string => (level >= FAR_GAS_LEVELS ? `G${level - FAR_GAS_LEVELS}` : level >= FAR_LIQUID_LEVELS ? `Q${level - FAR_LIQUID_LEVELS}` : level >= FAR_BAKED_LEVELS ? `B${level - FAR_BAKED_LEVELS}` : `L${level}`);
        // The fine levels the scenes ask (a finer bake the cache still holds is not read), by the columns baked so far.
        const want = info.fine?.bakeLevel;
        // A level with every column baked is whole (the read ring may then shrink to the detail ring).
        const whole = new Set((info.fine?.levels ?? []).filter((l) => l.done === l.total).map((l) => l.level));
        const fine = want === undefined ? [] : (m.fine?.levels ?? []).filter((l) => l.level >= want).map((l) => (whole.has(l.level) ? { level: l.level, regions: l.regions } : l));
        inner = regionFarSource({ worldId, grid, footprint, minLevel: m.minLevel, maxLevel: m.maxLevel, levels: m.levels, ...(m.bricks !== undefined ? { bricks: m.bricks.levels } : {}), ...(fine.length > 0 ? { fine } : {}), ...(m.liquid !== undefined ? { liquid: m.liquid.levels } : {}), ...(m.gas !== undefined ? { gas: m.gas.levels } : {}), maxOpen: OPEN_REGION_FILES, open: (level, name) => rangeByteSource(`${url}/far/${folder(level)}/${encodeURIComponent(name)}`, headers, stats) });
        return inner;
      }
      if (info.error?.code !== 'far_cache_building') {
        building = null;
        throw new Error(info.error?.message ?? 'the far cache has no manifest');
      }
      building = info.error.message;
      await new Promise((ok) => setTimeout(ok, FAR_CACHE_POLL_MS));
    }
  })();
  return {
    grid,
    get minLevel() {
      return inner?.minLevel ?? 0;
    },
    get maxLevel() {
      return inner?.maxLevel ?? 0;
    },
    index: async () => {
      asked = true;
      return (await ready).index();
    },
    read: async (level, nodes) => (await ready).read(level, nodes),
    baked: (level) => inner?.baked?.(level) === true,
    liquid: (level) => inner?.liquid?.(level) === true,
    gas: (level) => inner?.gas?.(level) === true,
    fineBaked: (n) => inner?.fineBaked?.(n) === true,
    fineBakeLevel: () => inner?.fineBakeLevel?.() ?? null,
    invalidate: (level, nodes) => inner?.invalidate(level, nodes),
    memoryBytes: () => inner?.memoryBytes() ?? 0,
    sea: () => {
      if (seaOf.state !== sea.state) seaOf = { state: sea.state, source: sea.state === null ? null : farSeaSource(grid, manifest.layout, footprint, regionNames(), sea.state.spec, sea.state.mask) };
      return seaOf.source;
    },
    building: () => building !== null,
    buildingWords: () => building,
    opened: () => asked && inner !== null,
  };
}

/** A route's JSON answer (`what` names it in an error), asked for again while the network loses the request. */
async function readJson<T>(what: string, url: string, headers: Readonly<Record<string, string>>): Promise<T> {
  return JSON.parse(utf8Decode(new Uint8Array((await readAgain(() => reach(what, () => fetch(url, { headers })))).bytes))) as T;
}

async function readInfo(url: string, headers: Readonly<Record<string, string>>): Promise<{ manifest: VoxelWorldManifest; files: NonNullable<WorldInfo['files']>; grids: NonNullable<WorldInfo['grids']>; props: NonNullable<WorldInfo['props']> }> {
  const info = await readJson<WorldInfo>('the voxel world', url, headers);
  if (!info.ok || info.manifest === undefined) throw new Error(info.error?.message ?? 'the voxel world has no manifest');
  return { manifest: info.manifest, files: info.files ?? [], grids: info.grids ?? [], props: info.props ?? [] };
}

export class RangeWorld {
  readonly grid: ChunkGrid;
  readonly worldId: Uint8Array;
  /** The world grid's chunks with its prop overlay laid over them, and the world's sea composed once its mask is read. */
  readonly source: ChunkSource;
  /** The world's sea as the far route answers it (read with the far cache's manifest, and again after changes land). */
  readonly sea: RangeSea = { state: null, etag: null };
  /** The world's far cache (its index read when the far field first asks; `opened`: it asked and the manifest came). */
  readonly far: FarNodeSource & { readonly opened: () => boolean };
  readonly pool: WorkerPool;
  /** The listed region files and their tags (null: listed but unreadable, so its chunks are damaged). */
  readonly files = new Map<string, string | null>();
  /** Each structure grid's listed region files and their tags, by grid id. */
  readonly gridFiles = new Map<number, Map<string, string | null>>();
  /** Each lattice's prop overlay files and their tags, by grid id (0 the world grid's). */
  readonly propFiles = new Map<number, Map<string, string | null>>();
  /** Where the world's structure objects placed its grids when it was opened (what Play streams them at). */
  readonly placements: readonly PlacedGrid[];
  /** The world's cell columns as its listed region files cover them when it was opened (its edge; null: none listed). */
  readonly columns: WorldColumns | null;
  revision: number;
  /** The world chunks changed since the far cache was last asked for, read again in the far field once it is current. */
  private readonly farChanged = new Map<string, ChunkCoord>();
  private farTimer: ReturnType<typeof setTimeout> | null = null;
  /** The streamer whose far field draws this world (the one changes are applied to). */
  private farStreamer: Pick<VoxelStreamer, 'far'> | null = null;
  /** The far nodes of the changes before it read again ({@link farCurrent}). */
  private farFollow: Promise<void> = Promise.resolve();
  /**
   * The chunks of changes with a media side (the sea's among them: a breach, a sea set again), read again once more when
   * the far route's next answer shows another sea mask or spec than the one they were read with.
   */
  private readonly seaWaiting = new Map<string, ChunkCoord>();
  private seaTimer: ReturnType<typeof setTimeout> | null = null;
  private seaStreamer: Pick<VoxelStreamer, 'refresh'> | null = null;

  private constructor(
    private readonly o: RangeWorldOptions,
    readonly manifest: VoxelWorldManifest,
    files: ReadonlyArray<{ name: string; etag: string | null }>,
    grids: NonNullable<WorldInfo['grids']>,
    props: NonNullable<WorldInfo['props']>,
  ) {
    for (const f of files) this.files.set(f.name, f.etag);
    for (const g of grids) this.gridFiles.set(g.id, new Map(g.files.map((f) => [f.name, f.etag])));
    this.propFiles.set(WORLD_GRID_ID, new Map(props.map((f) => [f.name, f.etag])));
    for (const g of grids) this.propFiles.set(g.id, new Map((g.props ?? []).map((f) => [f.name, f.etag])));
    // A place is carried with its structure's box: a route without one is refused (the page cannot keep world fog out).
    this.placements = grids.flatMap((g) => {
      if (g.place === undefined) return [];
      const why = placedGridProblem(g.place);
      if (why !== null) throw new Error(`voxel world ${manifest.worldId}: grid ${g.id}'s place is refused: ${why}`);
      return [g.place];
    });
    this.revision = manifest.revision;
    this.grid = chunkGrid(manifest.edge as ChunkEdge);
    this.columns = regionFilesColumns(this.grid, manifest.layout, manifest.footprint, this.files.keys());
    this.worldId = hexToBytes(manifest.worldId);
    const headers = o.headers ?? {};
    const lattice = latticeChunkSource({ base: o.url, worldId: this.worldId, gridId: WORLD_GRID_ID, grid: this.grid, manifest, listed: this.files, props: this.propFiles.get(WORLD_GRID_ID)!, headers, ...(o.stats !== undefined ? { stats: o.stats } : {}) }).source;
    this.source = new SeaChunkSource({ grid: this.grid, inner: lattice, sea: () => this.sea.state, floor: this.columns?.minY ?? null, decompress });
    this.far = rangeFarSource(o.url, this.grid, this.worldId, manifest, () => this.files.keys(), headers, this.sea, o.stats);
    const options: WorkerOptions = { type: 'module', ...(o.workerName !== undefined ? { name: o.workerName } : {}) };
    const pool = { create: () => eventTargetWorker(new Worker(o.workerUrl, options)), script: o.workerUrl, ...STREAM_POOL_SETTINGS };
    this.pool = o.workers !== undefined ? new WorkerPool({ ...pool, size: o.workers }) : pageVoxelWorkers.open(pool);
  }

  static async open(o: RangeWorldOptions): Promise<RangeWorld> {
    const { manifest, files, grids, props } = await readInfo(o.url, o.headers ?? {});
    return new RangeWorld(o, manifest, files, grids, props);
  }

  /**
   * A structure grid of the world read by range from its route (`<url>/grids/<id>/regions/<file>`; a file the grid
   * does not list holds only air), and the chunks its files hold (from their tables); null: the world lists no such
   * grid. A change naming its files ({@link applyChange}) updates the list it reads.
   */
  async openGrid(gridId: number): Promise<{ source: ChunkSource; extent: ChunkBox | null } | null> {
    const listed = this.gridFiles.get(gridId);
    if (listed === undefined) return null;
    const props = this.propFiles.get(gridId) ?? this.propFiles.set(gridId, new Map()).get(gridId)!;
    const s = latticeChunkSource({ base: `${this.o.url}/grids/${gridId}`, worldId: this.worldId, gridId, grid: this.grid, manifest: this.manifest, listed, props, headers: this.o.headers ?? {}, ...(this.o.stats !== undefined ? { stats: this.o.stats } : {}) });
    // Its extent: what its files and its overlay's hold (a table stands inside its house, but either may be all it has).
    const a = await gridChunkExtent(s.regions, this.manifest.layout, [...listed.keys()]);
    const b = await gridChunkExtent(s.overlay, this.manifest.layout, [...props.keys()]);
    const extent = a === null ? b : b === null ? a : { min: [0, 1, 2].map((i) => Math.min(a.min[i]!, b.min[i]!)) as [number, number, number], max: [0, 1, 2].map((i) => Math.max(a.max[i]!, b.max[i]!)) as [number, number, number] };
    return { source: s.source, extent };
  }

  /**
   * The files a change rewrote take their new tags (a file gone holds only
   * air) and the chunks it names are read again (a change that lists none,
   * `reread: 'box'`: the `resident` chunks in its box); returns the
   * streamer's edit group (the swap that shows the change names it).
   */
  applyChange(streamer: VoxelStreamer, c: WorldChange, resident: Iterable<ChunkCoord> = []): number {
    this.revision = c.revision;
    for (const f of c.files) {
      // A structure grid's file (`grid-<id>/<name>`) goes to its grid's list (a grid made by the change gets one).
      const g = gridFileOf(f.name);
      const by = g?.props === true ? this.propFiles : this.gridFiles;
      const list = g === null ? this.files : (by.get(g.grid) ?? by.set(g.grid, new Map()).get(g.grid)!);
      const name = g === null ? f.name : g.name;
      if (f.etag === null) list.delete(name);
      else list.set(name, f.etag);
    }
    const inBox = c.reread === 'box';
    const chunks = inBox ? residentInBox(resident, c.box, this.grid) : c.chunks.map(([cx, cy, cz]) => ({ cx, cy, cz }));
    if (inBox) this.followFar(streamer, farNodeSamples(c.box, this.grid));
    if (chunks.length === 0) return 0;
    if (!inBox) this.followFar(streamer, chunks);
    // The water's chunks are among the change's; each rebuilds the water's parts round its cells, apart from the edit's.
    const water = c.water === undefined ? undefined : { chunks: c.water.chunks.map(([cx, cy, cz]) => ({ cx, cy, cz })), box: c.water.box, parts: c.water.parts };
    if (water !== undefined) this.followSea(streamer, water.chunks);
    return streamer.refresh(chunks, c.box, c.parts, c.materialSwaps, water);
  }

  /**
   * A change from the editor's feed: one this world already holds is left (its revision not newer), the next
   * revision is applied in place ({@link applyChange}), and after a gap (a change missed: the feed is best effort)
   * or a change that names no chunks (only its world and revision: read it whole) the world is read again whole
   * ({@link readAgain}, `resident` the streamer's chunks). The structure grids the change names are the caller's.
   */
  async follow(streamer: VoxelStreamer, c: WorldChange | { readonly revision: number; readonly chunks?: undefined }, resident: () => Iterable<ChunkCoord>): Promise<FollowResult> {
    if (c.revision <= this.revision) return { kind: 'old' };
    if (c.revision === this.revision + 1 && c.chunks !== undefined) {
      this.applyChange(streamer, c, resident());
      return { kind: 'applied' };
    }
    return { kind: 'again', problem: await this.readAgain(streamer, resident()) };
  }

  /**
   * Resolves once the far nodes over every change applied so far were read again from a current far cache (at once
   * when the far field was never read or nothing waits).
   */
  async farCurrent(): Promise<void> {
    while (this.farTimer !== null || this.farChanged.size > 0) {
      if (this.farTimer !== null) {
        clearTimeout(this.farTimer);
        this.farTimer = null;
      }
      this.farFollow = this.farFollow.then(() => this.farLanded());
      await this.farFollow;
    }
    await this.farFollow;
  }

  /** A change's chunks wait for the far cache's rebuild under them (only once the far field read the cache). */
  private followFar(streamer: Pick<VoxelStreamer, 'far'>, chunks: readonly ChunkCoord[]): void {
    if (!this.far.opened() || streamer.far === null) return;
    this.farStreamer = streamer;
    for (const c of chunks) this.farChanged.set(`${c.cx},${c.cy},${c.cz}`, c);
    if (this.farTimer !== null) clearTimeout(this.farTimer);
    this.farTimer = setTimeout(() => {
      this.farTimer = null;
      this.farFollow = this.farFollow.then(() => this.farLanded());
    }, FAR_FOLLOW_SETTLE_MS);
  }

  /** Asks for the far cache (answered once what the changes left is built) and reads the far nodes over them again. */
  private async farLanded(): Promise<void> {
    const chunks = [...this.farChanged.values()];
    this.farChanged.clear();
    if (chunks.length === 0) return;
    try {
      const info = await readJson<FarInfo>('the far cache', `${this.o.url}/far`, this.o.headers ?? {});
      if (info.ok) this.seaMoved(await readSea(this.o.url, this.o.headers ?? {}, info, this.sea));
    } catch {
      // The backend is gone (stopped, restarting): its far cache is read again whole when the world is opened again.
      return;
    }
    this.farStreamer?.far?.refresh(chunks);
  }

  /**
   * A change's media chunks wait for the sea the far route answers after it: the far field's follow reads it
   * ({@link farLanded}); a page drawing no far field asks for it here, once the change's rebuild settled.
   */
  private followSea(streamer: Pick<VoxelStreamer, 'refresh' | 'far'>, chunks: readonly ChunkCoord[]): void {
    this.seaStreamer = streamer;
    for (const c of chunks) this.seaWaiting.set(`${c.cx},${c.cy},${c.cz}`, c);
    if (this.far.opened() && streamer.far !== null) return;
    if (this.seaTimer !== null) clearTimeout(this.seaTimer);
    this.seaTimer = setTimeout(() => {
      this.seaTimer = null;
      void (async () => {
        try {
          const info = await readJson<FarInfo>('the far cache', `${this.o.url}/far`, this.o.headers ?? {});
          // A cache still being built answers later: its sea is read with the far info then.
          if (info.ok) this.seaMoved(await readSea(this.o.url, this.o.headers ?? {}, info, this.sea));
        } catch {
          // The backend is gone: the world is read again whole when it is opened again.
        }
      })();
    }, FAR_FOLLOW_SETTLE_MS);
  }

  /** The sea was read after the waiting changes: their chunks read again with it when it moved. */
  private seaMoved(moved: boolean): void {
    const chunks = [...this.seaWaiting.values()];
    this.seaWaiting.clear();
    if (moved && chunks.length > 0) this.seaStreamer?.refresh(chunks);
  }

  /**
   * Reads the manifest and every resident chunk again, after the world's
   * files changed in a way no change described: the chunks keep their old
   * content until the new lands, then everything is derived again. Null
   * when read again; else why not (another world in the folder needs a
   * fresh open).
   */
  async readAgain(streamer: VoxelStreamer, resident: Iterable<ChunkCoord>): Promise<string | null> {
    let now: Awaited<ReturnType<typeof readInfo>>;
    try {
      now = await readInfo(this.o.url, this.o.headers ?? {});
    } catch (e) {
      return `the world could not be read again: ${e instanceof Error ? e.message : String(e)}`;
    }
    const m = this.manifest;
    if (now.manifest.worldId !== m.worldId || now.manifest.edge !== m.edge || now.manifest.layout !== m.layout || now.manifest.footprint !== m.footprint) return 'another world is in this folder now';
    this.files.clear();
    for (const f of now.files) this.files.set(f.name, f.etag);
    // A grid's list is changed in place: an open grid's source reads through it.
    for (const [id, list] of this.gridFiles) if (!now.grids.some((g) => g.id === id)) list.clear();
    for (const g of now.grids) {
      const list = this.gridFiles.get(g.id) ?? this.gridFiles.set(g.id, new Map()).get(g.id)!;
      list.clear();
      for (const f of g.files) list.set(f.name, f.etag);
    }
    this.revision = now.manifest.revision;
    streamer.refresh([...resident]);
    return null;
  }
}
