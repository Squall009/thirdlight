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
import { chunkGrid, regionFilesColumns, decodeSeaMask, defaultVoxelWorkers, eventTargetWorker, gridChunkExtent, SEA_COMPOSE_JOB, SeaChunkSource, shippedChunkSource, shippedFarSource, shippedSeaMask, shippedVoxelWorldsProblem, STREAM_POOL_SETTINGS, WorkerPool, type ChunkSource, type PoolWorker, type RegionChunkRead, type SeaColumnInput, type ShippedVoxelWorld } from '@thirdlight/voxel';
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
  /** Derive workers a world (default {@link defaultVoxelWorkers}). */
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
      const pool = new WorkerPool({ size: o.workers ?? defaultVoxelWorkers(), create, ...STREAM_POOL_SETTINGS });
      const source = await seaComposed(w, regions, pool, options, read).catch((e: unknown) => {
        pool.close();
        throw e;
      });
      const far = shippedFarSource(w, async (f) => new Uint8Array(await read(f.digest)));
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

/** How often, and how far apart (ms), a sea job finding the world's pool full is sent again (about 10 s in all). */
const SEA_JOB_TRIES = 200;
const SEA_JOB_RETRY_MS = 50;

/** Sea jobs' ids: below zero, so they never meet the streamer's (which count up from 1) in the world's pool. */
let seaJobId = 0;

/** The world grid's source with the world's sea composed (the source itself: no sea, or no mask shipped). */
async function seaComposed(w: ShippedVoxelWorld, regions: ChunkSource, pool: WorkerPool, options: VoxelWorldOpenOptions | undefined, read: (digest: string) => Promise<ArrayBuffer>): Promise<ChunkSource> {
  const spec = options?.sea;
  const file = shippedSeaMask(w);
  if (spec === undefined || file === null) return regions;
  const sea = { spec, mask: decodeSeaMask(new Uint8Array(await read(file.digest))) };
  const grid = chunkGrid(w.edge);
  return new SeaChunkSource({
    grid,
    inner: regions,
    sea: () => sea,
    floor: regionFilesColumns(grid, w.layout, w.footprint, w.files.map((f) => f.name))?.minY ?? null,
    compose: async (input: SeaColumnInput): Promise<RegionChunkRead[]> => {
      let o = await pool.submit<{ reads: RegionChunkRead[] }>({ id: --seaJobId, kind: SEA_COMPOSE_JOB, lane: 'near', distance: 0, input, transfer: [] });
      // A full queue is the streamer's own back-pressure: the column waits its turn rather than reading damaged.
      for (let tries = 0; o.status === 'queue_full' && tries < SEA_JOB_TRIES; tries++) {
        await new Promise((ok) => setTimeout(ok, SEA_JOB_RETRY_MS));
        o = await pool.submit<{ reads: RegionChunkRead[] }>({ id: --seaJobId, kind: SEA_COMPOSE_JOB, lane: 'near', distance: 0, input, transfer: [] });
      }
      if (o.status === 'done') return o.output.reads;
      const reason = `sea: ${'message' in o ? o.message : o.status}`;
      return input.want.map((i) => ({ cx: input.reads[i]!.cx, cy: input.reads[i]!.cy, cz: input.reads[i]!.cz, kind: 'damaged' as const, reason }));
    },
  });
}
