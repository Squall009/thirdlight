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
 * While the editor has an edit mode open on the world the backend leaves the
 * far cache alone and says so: the changed chunks wait here, asked about now
 * and then, until the mode is left (or `farCurrent` asks for the cache as
 * the world is now).
 *
 * The sea round the camera does not wait for that: a change that moved water
 * has the sea's mask written with it, so the mask is asked for at once.
 */
import { decompress } from 'fzstd';
import { hexToBytes, reach, readAgain, utf8Decode } from '@thirdlight/shared';
import { chunkGrid, farSeaSource, regionFilesColumns, type FarSeaSource, type WorldColumns, ComposedChunkSource, decodeSeaMask, pageVoxelWorkers, SEA_MASK_FILE, SeaChunkSource, seaReaches, type SeaMask, type SeaSpec, FAR_BAKED_LEVELS, FAR_FOLLOW_SETTLE_MS, FAR_LATER_CODES, FAR_MIN_LEVEL, FAR_GAS_LEVELS, FAR_LIQUID_LEVELS, eventTargetWorker, gridBoxInWorld, gridChunkExtent, OPEN_REGION_FILES, regionFarSource, RegionChunkSource, STREAM_POOL_SETTINGS, WORLD_GRID_ID, WorkerPool, type CellBox, type ChunkBox, type ChunkCoord, type ChunkEdge, type ChunkGrid, type ChunkSource, type FarNodeSource, type FarSettle, type PlacedGrid, placedGridProblem, type VoxelStreamer } from '@thirdlight/voxel';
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

/**
 * What the far nodes miss of the changes applied: `current`, nothing that is not on its way (the backend rebuilds the
 * far cache within seconds of a change); `held`, changes that wait for an edit mode to be left; `updating`, changes
 * {@link RangeWorld.farCurrent} asked for that are being built.
 */
export type FarView = 'current' | 'held' | 'updating';

/** What {@link RangeWorld.follow} did with a change: one already held, applied in place, or the world read again whole. */
export type FollowResult = { readonly kind: 'old' } | { readonly kind: 'applied' } | { readonly kind: 'again'; readonly problem: string | null };

/** A change the backend applied to a world: a command's answer, or the editor feed's `voxelsChanged`. */
export interface WorldChange {
  /** The world's revision before the change, and after it (more than one later where it was written in steps). */
  readonly before: number;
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

/** How often a far cache is asked for again while the backend is still building it, or an edit mode holds it (ms). */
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

/** The far cache's route asked, with what it builds first of the changes the cache waits for (absent: all of them). */
function readFarInfo(url: string, headers: Readonly<Record<string, string>>, settle: FarSettle = 'always'): Promise<FarInfo> {
  return readJson<FarInfo>('the far cache', `${url}/far${settle === 'always' ? '' : `?settle=${settle}`}`, headers);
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
 * `readSea` reads the world's sea into `sea` (the world's reader, one read at a time; false: the cache is being built
 * again meanwhile, so there is no answer yet).
 */
function rangeFarSource(url: string, grid: ChunkGrid, worldId: Uint8Array, manifest: Pick<VoxelWorldManifest, 'footprint' | 'layout'>, regionNames: () => Iterable<string>, headers: Readonly<Record<string, string>>, sea: RangeSea, readSea: () => Promise<boolean>, stats?: RangeReadStats): FarNodeSource & { readonly opened: () => boolean } {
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
      const info = await readFarInfo(url, headers);
      if (info.ok && info.manifest !== undefined && (await readSea())) {
        building = null;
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
      if (!info.ok || info.manifest === undefined) {
        if (info.error?.code !== 'far_cache_building') {
          building = null;
          throw new Error(info.error?.message ?? 'the far cache has no manifest');
        }
        building = info.error.message;
      }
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

/** Whether two places put a grid's cells on the same world cells. */
function samePlace(a: PlacedGrid, b: PlacedGrid): boolean {
  return JSON.stringify([a.position, a.yawRad, a.box]) === JSON.stringify([b.position, b.yawRad, b.box]);
}

/** Takes the entries of `asked` out of `from`, but for those set again since. */
function takeOut<V>(from: Map<string, V>, asked: ReadonlyArray<readonly [string, V]>): void {
  for (const [k, v] of asked) if (from.get(k) === v) from.delete(k);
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
  /** The world chunks changed that the far cache read last does not hold, read again in the far field once it does. */
  private readonly farChanged = new Map<string, ChunkCoord>();
  private farTimer: ReturnType<typeof setTimeout> | null = null;
  /** The streamer whose far field draws this world (the one changes are applied to). */
  private farStreamer: Pick<VoxelStreamer, 'far'> | null = null;
  /** The far nodes of the changes before it read again ({@link farCurrent}). */
  private farFollow: Promise<void> = Promise.resolve();
  /** What the far nodes miss now, and who hears of it when that changes. */
  private farShows: FarView = 'current';
  onFarView: ((view: FarView) => void) | null = null;
  /** Where the structure objects place the grids now, by grid id ({@link placeGrids}). */
  private placed: ReadonlyMap<number, PlacedGrid>;
  /**
   * The chunks of changes with a media side (the sea's among them: a breach, a sea set again), read again once more when
   * the sea read after them has another mask or spec than the one they were read with.
   */
  private readonly seaWaiting = new Map<string, ChunkCoord>();
  /** The chunks read before the sea was first read (null: it was, or the world has none): those it reaches are read again with it. */
  private readDry: Map<string, ChunkCoord> | null = new Map();
  private seaTimer: ReturnType<typeof setTimeout> | null = null;
  private seaStreamer: Pick<VoxelStreamer, 'refresh'> | null = null;
  /** The reads of the sea, one after the other (an older answer never lands on a newer), and the one asked for and not begun yet. */
  private seaReads: Promise<boolean> = Promise.resolve(true);
  private seaNext: Promise<boolean> | null = null;
  /** The world is closed (its pool is): nothing is asked for again. */
  private closed = false;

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
    this.placed = new Map(this.placements.map((p) => [p.gridId, p]));
    this.revision = manifest.revision;
    this.grid = chunkGrid(manifest.edge as ChunkEdge);
    this.columns = regionFilesColumns(this.grid, manifest.layout, manifest.footprint, this.files.keys());
    this.worldId = hexToBytes(manifest.worldId);
    const headers = o.headers ?? {};
    const lattice = latticeChunkSource({ base: o.url, worldId: this.worldId, gridId: WORLD_GRID_ID, grid: this.grid, manifest, listed: this.files, props: this.propFiles.get(WORLD_GRID_ID)!, headers, ...(o.stats !== undefined ? { stats: o.stats } : {}) }).source;
    const dry = (chunks: readonly ChunkCoord[]): void => {
      for (const c of chunks) this.readDry?.set(`${c.cx},${c.cy},${c.cz}`, c);
    };
    this.source = new SeaChunkSource({ grid: this.grid, inner: lattice, sea: () => this.sea.state, dry, floor: this.columns?.minY ?? null, decompress });
    this.far = rangeFarSource(o.url, this.grid, this.worldId, manifest, () => this.files.keys(), headers, this.sea, () => this.readSea(), o.stats);
    const options: WorkerOptions = { type: 'module', ...(o.workerName !== undefined ? { name: o.workerName } : {}) };
    const pool = { create: () => eventTargetWorker(new Worker(o.workerUrl, options)), script: o.workerUrl, ...STREAM_POOL_SETTINGS };
    this.pool = o.workers !== undefined ? new WorkerPool({ ...pool, size: o.workers }) : pageVoxelWorkers.open(pool);
    this.pool.onClose(() => {
      this.closed = true;
      for (const t of [this.farTimer, this.seaTimer]) if (t !== null) clearTimeout(t);
    });
  }

  static async open(o: RangeWorldOptions): Promise<RangeWorld> {
    const { manifest, files, grids, props } = await readInfo(o.url, o.headers ?? {});
    return new RangeWorld(o, manifest, files, grids, props);
  }

  /** The streamer reading the world's chunks, told once it is made: it reads chunks before the sea is here, and those again with it. */
  streamedBy(streamer: Pick<VoxelStreamer, 'refresh'>): void {
    this.seaStreamer = streamer;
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
    // A grid's cells are in the far nodes over the world cells it stands on.
    for (const g of c.grids ?? []) {
      const place = this.placed.get(g.grid);
      if (place !== undefined && g.chunks.length > 0) this.followFar(streamer, farNodeSamples(gridBoxInWorld(chunksCellBox(g.chunks, this.grid.edge), place), this.grid));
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
   * A change from the editor's feed: one this world already holds is left (its revision not newer), one made from a
   * revision this world holds is applied in place ({@link applyChange}), and after a gap (a change missed: the feed is
   * best effort) or a change that names no chunks (only its world and revision: read it whole) the world is read again
   * whole ({@link readAgain}, `resident` the streamer's chunks). The structure grids the change names are the caller's.
   */
  async follow(streamer: VoxelStreamer, c: WorldChange | { readonly revision: number; readonly chunks?: undefined }, resident: () => Iterable<ChunkCoord>): Promise<FollowResult> {
    if (c.revision <= this.revision) return { kind: 'old' };
    if (c.chunks !== undefined && c.before <= this.revision) {
      this.applyChange(streamer, c, resident());
      return { kind: 'applied' };
    }
    return { kind: 'again', problem: await this.readAgain(streamer, resident()) };
  }

  /**
   * Where the world's structure objects place its grids from now on (an object moved, made or gone): the far nodes are
   * read again where a grid stood and where it stands.
   */
  placeGrids(streamer: Pick<VoxelStreamer, 'far'>, places: Iterable<PlacedGrid>): void {
    const was = this.placed;
    this.placed = new Map([...places].map((p) => [p.gridId, p]));
    for (const id of new Set([...was.keys(), ...this.placed.keys()])) {
      const [a, b] = [was.get(id), this.placed.get(id)];
      if (a !== undefined && b !== undefined && samePlace(a, b)) continue;
      for (const p of [a, b]) if (p !== undefined) this.followFar(streamer, farNodeSamples(gridBoxInWorld(p.box, p), this.grid));
    }
  }

  /**
   * Resolves once the far nodes over every change applied so far were read again from a current far cache (at once
   * when the far field was never read or nothing waits). The backend builds what the cache waits for first, what an
   * edit mode holds too.
   */
  async farCurrent(): Promise<void> {
    if (this.farTimer !== null) clearTimeout(this.farTimer);
    this.farTimer = null;
    if (this.farChanged.size > 0) this.farIs('updating');
    // An answer that holds the changes holds every one that waited when it was asked; those that come meanwhile wait as ever.
    while (!this.closed && (await this.askFar('always')) !== 'landed') await new Promise<void>((ok) => setTimeout(ok, FAR_CACHE_POLL_MS));
    await this.farFollow;
  }

  private farIs(view: FarView): void {
    if (this.farShows === view) return;
    this.farShows = view;
    this.onFarView?.(view);
  }

  /** A change's chunks wait for the far cache's rebuild under them (only once the far field read the cache). */
  private followFar(streamer: Pick<VoxelStreamer, 'far'>, chunks: readonly ChunkCoord[]): void {
    if (!this.far.opened() || streamer.far === null) return;
    this.farStreamer = streamer;
    for (const c of chunks) this.farChanged.set(`${c.cx},${c.cy},${c.cz}`, c);
    this.askFarIn(FAR_FOLLOW_SETTLE_MS);
  }

  /** Asks for the far cache in `ms`, and again every {@link FAR_CACHE_POLL_MS} until it holds the waiting changes. */
  private askFarIn(ms: number): void {
    if (this.farTimer !== null) clearTimeout(this.farTimer);
    if (this.closed) return;
    this.farTimer = setTimeout(() => {
      this.farTimer = null;
      void this.askFar('unheld').then((r) => {
        if (r !== 'landed' && this.farTimer === null) this.askFarIn(FAR_CACHE_POLL_MS);
      });
    }, ms);
  }

  /** {@link farLanded} after the one before it. */
  private askFar(settle: FarSettle): Promise<'landed' | 'held' | 'building'> {
    const asked = this.farFollow.then(() => this.farLanded(settle));
    this.farFollow = asked.then(() => undefined);
    return asked;
  }

  /**
   * Asks for the far cache (answered once `settle` of what it waits for is built) and reads the far nodes over the
   * waiting changes again; or it does not have them yet (an edit mode holds them, the cache is being built): they wait on.
   */
  private async farLanded(settle: FarSettle): Promise<'landed' | 'held' | 'building'> {
    const asked = [...this.farChanged];
    if (asked.length === 0) {
      this.farIs('current');
      return 'landed';
    }
    let info: FarInfo;
    try {
      info = await readFarInfo(this.o.url, this.o.headers ?? {}, settle);
    } catch {
      // The backend is gone (stopped, restarting): its far cache is read again whole when the world is opened again.
      takeOut(this.farChanged, asked);
      this.farIs('current');
      return 'landed';
    }
    if (info.error?.code === 'far_cache_held') {
      this.farIs('held');
      return 'held';
    }
    if (!info.ok && FAR_LATER_CODES.has(info.error?.code ?? '')) return 'building';
    takeOut(this.farChanged, asked);
    // The far water past the far nodes reads the sea too.
    if (info.ok) await this.readSea();
    this.farStreamer?.far?.refresh(asked.map(([, c]) => c));
    this.farIs('current');
    return 'landed';
  }

  /**
   * A change moved water, the sea's maybe: its chunks were read with the mask known before it, and are read again when
   * the one the backend wrote with it is another.
   */
  private followSea(streamer: Pick<VoxelStreamer, 'refresh'>, chunks: readonly ChunkCoord[]): void {
    this.seaStreamer = streamer;
    for (const c of chunks) this.seaWaiting.set(`${c.cx},${c.cy},${c.cz}`, c);
    void this.readSea();
  }

  /**
   * Reads the sea as the far route answers it now (nothing is built for it) and, when it moved, the chunks waiting for
   * it again; the first time, those read before it. A read asked for and not begun yet answers this ask too. False: the
   * cache is being built, so there is no answer (the chunks wait on, and it is asked for again).
   */
  private readSea(): Promise<boolean> {
    if (this.seaNext !== null) return this.seaNext;
    const next = this.seaReads.then(async (): Promise<boolean> => {
      this.seaNext = null;
      if (this.closed) return true;
      const asked = [...this.seaWaiting];
      let moved = false;
      let dry: ChunkCoord[] = [];
      try {
        const info = await readFarInfo(this.o.url, this.o.headers ?? {}, 'never');
        if (!info.ok && FAR_LATER_CODES.has(info.error?.code ?? '')) {
          this.readSeaLater();
          return false;
        }
        moved = info.ok && (await readSea(this.o.url, this.o.headers ?? {}, info, this.sea));
        if (info.ok) dry = this.dryChunks();
      } catch {
        // The backend is gone: the world is read again whole when it is opened again.
      }
      const again = new Map([...dry.map((c) => [`${c.cx},${c.cy},${c.cz}`, c] as const), ...(moved ? this.seaWaiting : [])]);
      if (again.size > 0) this.seaStreamer?.refresh([...again.values()]);
      takeOut(this.seaWaiting, asked);
      return true;
    });
    this.seaNext = next;
    this.seaReads = next;
    return next;
  }

  /** The chunks read before the sea was here that it reaches, taken once. */
  private dryChunks(): ChunkCoord[] {
    const read = this.readDry;
    const sea = this.sea.state;
    this.readDry = null;
    return read === null || sea === null ? [] : [...read.values()].filter((c) => seaReaches(this.grid, c.cx, c.cy, c.cz, sea.spec, sea.mask));
  }

  /** The chunks waiting for the sea have it asked for again. */
  private readSeaLater(): void {
    if (this.closed || this.seaTimer !== null || this.seaWaiting.size === 0) return;
    this.seaTimer = setTimeout(() => {
      this.seaTimer = null;
      void this.readSea();
    }, FAR_CACHE_POLL_MS);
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
    // The sea may have moved with a change this world never heard of: read before the chunks it is composed into.
    await this.readSea();
    const chunks = [...resident];
    streamer.refresh(chunks);
    this.followFar(streamer, chunks);
    return null;
  }
}
