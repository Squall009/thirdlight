/**
 * How an exported game opens its voxel worlds: from the worlds its build
 * ships (the catalog's `voxelWorlds` block) and their region files, read
 * whole through the page's content reader, each checked against its row
 * (length and SHA-256) before a chunk of it is used; and a pool of the
 * export's voxel workers a world (decoding and deriving). The simulation
 * worker opens them from inside itself, or the page does in single-thread
 * mode. Nothing here reaches the network by itself: the reader is the
 * entry's.
 *
 * A world with a sea (its component's, passed to `open`) composes it into
 * the world grid's chunks from the shipped mask: this thread decodes no
 * zstd frame, so each reached chunk column is composed in the world's
 * voxel workers (the sea job), where the frames are decoded anyway.
 */
import type { VoxelWorldConnection, VoxelWorldOpenOptions, VoxelWorldPorts } from '@thirdlight/runtime';
import { chunkGrid, farSeaSource, regionFilesColumns, decodeSeaMask, type SeaMask, type SeaSpec, pageVoxelWorkers, eventTargetWorker, gridChunkExtent, SEA_COMPOSE_JOB, SeaChunkSource, shippedChunkSource, shippedFarSource, shippedLightSource, shippedSeaMask, shippedVoxelWorldsProblem, STREAM_POOL_SETTINGS, WorkerPool, type ChunkSource, type FarLightSource, type PoolWorker, type RegionChunkRead, type SeaColumnInput, type ShippedVoxelWorld } from '@thirdlight/voxel';
import { hexToBytes } from '@thirdlight/shared';
import { bufferResolver, type SceneCatalogIo } from './scene-catalog';

export type { ShippedVoxelWorld };

export interface ShippedVoxelPortsOptions {
  /** The worlds the build ships. */
  readonly worlds: readonly ShippedVoxelWorld[];
  /** The build's content reader and hash (relative `content/sha256/<digest>` paths). */
  readonly io: SceneCatalogIo;
  /** The export's voxel worker script (a classic worker: the export's scripts are IIFE bundles). */
  readonly workerUrl: string;
  /** Starts one voxel worker some other way (Node tests); default a browser `Worker` of `workerUrl`. */
  readonly createWorker?: () => PoolWorker;
  /** Derive workers a world, a pool of exactly this many (Node tests); absent: a share of the page's budget (`pageVoxelWorkers`). */
  readonly workers?: number;
}

/** The ports an exported game's runtime opens its voxel worlds through. */
export function shippedVoxelPorts(o: ShippedVoxelPortsOptions): VoxelWorldPorts {
  // The rows come from a catalog file the buildId binds; their shape is checked once here before any path is made of them.
  const problem = shippedVoxelWorldsProblem(o.worlds);
  const byName = new Map(o.worlds.map((w) => [w.world, w]));
  const read = bufferResolver(
    o.worlds.flatMap((w) => [...w.files, ...(w.far?.files ?? []), ...(w.grids ?? []).flatMap((g) => g.files)].map((f) => ({ digest: f.digest, byteLength: f.byteLength }))),
    o.io,
  );
  return {
    open: async (world: string, options?: VoxelWorldOpenOptions): Promise<VoxelWorldConnection> => {
      if (problem !== null) throw new Error(`the build's voxel worlds: ${problem}`);
      const w = byName.get(world);
      if (w === undefined) throw new Error(`voxel world ${world} is not part of this build`);
      const regions = shippedChunkSource(w, async (f) => new Uint8Array(await read(f.digest)));
      const create = o.createWorker ?? (() => eventTargetWorker(new (globalThis as unknown as { Worker: new (url: string, options: { name: string }) => Parameters<typeof eventTargetWorker>[0] }).Worker(o.workerUrl, { name: `thirdlight-voxels ${world}` })));
      const settings = { create, script: o.workerUrl, ...STREAM_POOL_SETTINGS };
      const pool = o.workers !== undefined ? new WorkerPool({ ...settings, size: o.workers }) : pageVoxelWorkers.open(settings);
      const sea = await shippedSea(w, options, read).catch((e: unknown) => {
        pool.close();
        throw e;
      });
      const source = seaComposed(w, regions, pool, sea);
      const shipped = shippedFarSource(w, async (f) => new Uint8Array(await read(f.digest)));
      // The far water draws the sea past the region files from the same spec and mask the chunks compose it from.
      const seaDrawn = sea === null ? null : farSeaSource(chunkGrid(w.edge), w.layout, w.footprint, w.files.map((f) => f.name), sea.spec, sea.mask);
      const far = shipped === null || seaDrawn === null ? shipped : Object.assign(shipped, { sea: () => seaDrawn });
      // Its structure grids stand where the build placed them (the catalog's rows), each read from its own files.
      const placements = (w.grids ?? []).map((g) => ({ gridId: g.id, position: g.position, yawRad: g.yawRad, box: g.box }));
      const openGrid = async (gridId: number): Promise<Awaited<ReturnType<NonNullable<VoxelWorldConnection['openGrid']>>>> => {
        const g = w.grids?.find((x) => x.id === gridId);
        if (g === undefined) return null;
        const gridSource = shippedChunkSource(w, async (f) => new Uint8Array(await read(f.digest)), gridId);
        return { source: gridSource, extent: await gridChunkExtent(gridSource, w.layout, g.files.map((f) => f.name)) };
      };
      const grid = chunkGrid(w.edge);
      return { grid, worldId: hexToBytes(w.worldId), source, pool, columns: regionFilesColumns(grid, w.layout, w.footprint, w.files.map((f) => f.name)), ...(far !== null ? { far } : {}), ...(placements.length > 0 ? { placements, openGrid } : {}) };
    },
  };
}

/** Where the page of an exported game reads its worlds' baked far light (null: a world ships none). */
export function shippedVoxelLight(o: Pick<ShippedVoxelPortsOptions, 'worlds' | 'io'>): (world: string) => FarLightSource | null {
  const read = bufferResolver(
    o.worlds.flatMap((w) => (w.far?.files ?? []).map((f) => ({ digest: f.digest, byteLength: f.byteLength }))),
    o.io,
  );
  return (world) => {
    const w = o.worlds.find((x) => x.world === world);
    return w === undefined ? null : shippedLightSource(w, async (f) => new Uint8Array(await read(f.digest)));
  };
}

/** How often, and how far apart (ms), a sea job finding the world's pool full, or losing its worker, is sent again (about 10 s in all). */
const SEA_JOB_TRIES = 200;
const SEA_JOB_RETRY_MS = 50;
const SEA_JOB_AGAIN: ReadonlySet<string> = new Set(['queue_full', 'duplicate_id', 'worker_lost', 'timeout']);

/** The world's sea as its scene sets it and its shipped mask (null: no sea, or no mask shipped). */
async function shippedSea(w: ShippedVoxelWorld, options: VoxelWorldOpenOptions | undefined, read: (digest: string) => Promise<ArrayBuffer>): Promise<{ readonly spec: SeaSpec; readonly mask: SeaMask } | null> {
  const spec = options?.sea;
  const file = shippedSeaMask(w);
  if (spec === undefined || file === null) return null;
  return { spec, mask: decodeSeaMask(new Uint8Array(await read(file.digest))) };
}

/** The world grid's source with the world's sea composed (the source itself: no sea). */
function seaComposed(w: ShippedVoxelWorld, regions: ChunkSource, pool: WorkerPool, sea: { readonly spec: SeaSpec; readonly mask: SeaMask } | null): ChunkSource {
  if (sea === null) return regions;
  const grid = chunkGrid(w.edge);
  return new SeaChunkSource({
    grid,
    inner: regions,
    sea: () => sea,
    floor: regionFilesColumns(grid, w.layout, w.footprint, w.files.map((f) => f.name))?.minY ?? null,
    compose: async (input: SeaColumnInput): Promise<RegionChunkRead[]> => {
      let o = await pool.submit<{ reads: RegionChunkRead[] }>({ id: pool.nextJobId(), kind: SEA_COMPOSE_JOB, lane: 'near', distance: 0, input, transfer: [] });
      // A full queue is the streamer's own back-pressure, a lost worker (or an answer that never came) says nothing of
      // the column, a refused id is a slip: it waits its turn, with a fresh id, rather than reading damaged.
      for (let tries = 0; SEA_JOB_AGAIN.has(o.status) && pool.open && tries < SEA_JOB_TRIES; tries++) {
        await new Promise((ok) => setTimeout(ok, SEA_JOB_RETRY_MS));
        o = await pool.submit<{ reads: RegionChunkRead[] }>({ id: pool.nextJobId(), kind: SEA_COMPOSE_JOB, lane: 'near', distance: 0, input, transfer: [] });
      }
      if (o.status === 'done') return o.output.reads;
      const reason = `sea: ${'message' in o ? o.message : o.status}`;
      return input.want.map((i) => ({ cx: input.reads[i]!.cx, cy: input.reads[i]!.cy, cz: input.reads[i]!.cz, kind: 'damaged' as const, reason }));
    },
  });
}

/** While `on` (the page's first picture is still to come) this thread's voxel workers leave more threads to the page. */
export function voxelWorkersArriving(on: boolean): void {
  pageVoxelWorkers.setArriving(on);
}

/** While `on` (somebody looks at a picture) this thread's voxel workers leave cores to those who make it (`most`: so many of them are busy at once; absent: as the machine's threads say). */
export function voxelWorkersPlaying(on: boolean, most?: number): void {
  pageVoxelWorkers.setPlaying(on, most);
}
