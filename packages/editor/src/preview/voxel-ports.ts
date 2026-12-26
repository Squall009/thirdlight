/**
 * How Play opens a project's voxel worlds: the preview origin's voxel
 * routes under the play's locator (`<root><world>` for the world's manifest
 * and region files, `<root><world>/regions/<file>` read by range, its far
 * cache under `<root><world>/far`, with the
 * streamer's batched reads), and a pool of module workers a world (the voxel
 * worker script, decoding and deriving). The simulation worker opens them
 * from inside itself (Chrome and Edge start workers from workers), or the
 * page does in single-thread mode. Play reads the files as the backend has
 * them; an exported game reads its own copies (not through here). The page
 * reads a world's large plants from `<root><world>/plants?tiles=…`, the
 * tiles within their reach.
 *
 * Play hears the edits made while it runs: the editor forwards each change
 * of a world these ports stream (they report which, `streams`, from the
 * moment a world begins to open until it closes), and `changed` hands it to
 * every connection open on that world, which reads the chunks it names again
 * as the Scene view does (`RangeWorld.follow`: the next revision in place, a
 * gap or a change too large for the bridge by reading the world again), and
 * the structure grids' chunks it names in the grids streamed. A change that
 * comes before the world's streamer is made waits for it. A grid the change
 * makes, or reaches past the box its streamer reads, shows when Play starts
 * again: Play places the grids once, when the world opens.
 */
import type { VoxelWorldConnection } from '@thirdlight/runtime';
import type { FollowedVoxelPorts, PlayVoxelChange, VoxelStreamsReport } from '@thirdlight/game-host';
import { reach, readAgain, utf8Decode } from '@thirdlight/shared';
import { chunkKey, type ChunkCoord, type PlantTilesRead, type ShippedPlant, type VoxelStreamer } from '@thirdlight/voxel';
import { RangeWorld, refreshGridChunks, type WorldChange } from '../voxel-world/range-world';

/** A forwarded change as the ports read it: the feed's, or only its world and revision (read the world again whole). */
type FollowedChange = PlayVoxelChange & (WorldChange | { readonly chunks?: undefined; readonly grids?: undefined });

/** One connection open on a world: its streamers once made and the chunks each holds. */
class Followed {
  streamer: VoxelStreamer | null = null;
  readonly resident = new Map<number, ChunkCoord>();
  /** The structure grids streamed, by id, with the chunks each holds. */
  readonly grids = new Map<number, { readonly streamer: VoxelStreamer; readonly resident: Map<number, ChunkCoord> }>();
  /** Changes that came before the streamer was made. */
  readonly early: FollowedChange[] = [];
  /** The changes applied one after the other (reading a world again is not instant). */
  private queue: Promise<void> = Promise.resolve();
  closed = false;

  constructor(readonly world: RangeWorld) {}

  present(stream: VoxelStreamer): void {
    this.streamer = stream;
    this.world.streamedBy(stream);
    track(stream, this.resident);
    for (const c of this.early.splice(0)) this.change(c);
  }

  presentGrid(gridId: number, stream: VoxelStreamer): void {
    const resident = new Map<number, ChunkCoord>();
    track(stream, resident);
    this.grids.set(gridId, { streamer: stream, resident });
  }

  change(c: FollowedChange): void {
    if (this.streamer === null) {
      this.early.push(c);
      return;
    }
    const s = this.streamer;
    this.queue = this.queue.then(async () => {
      if (this.closed) return;
      const r = await this.world.follow(s, c, () => this.resident.values());
      if (r.kind === 'applied') {
        for (const { grid, chunks } of c.grids ?? []) {
          const g = this.grids.get(grid);
          if (g !== undefined) refreshGridChunks(g.streamer, chunks, (c as WorldChange).parts, (c as WorldChange).materialSwaps);
        }
      } else if (r.kind === 'again') {
        // The grids' file lists were read again in place: their chunks are read again too.
        for (const g of this.grids.values()) if (g.resident.size > 0) g.streamer.refresh([...g.resident.values()]);
        if (r.problem !== null) console.warn(`[voxels] a change of the world was not followed: ${r.problem}`);
      }
    });
  }
}

/** Keeps `into` the chunks a streamer holds, from its events. */
function track(stream: VoxelStreamer, into: Map<number, ChunkCoord>): void {
  stream.on((e) => {
    if (e.type === 'loaded') into.set(chunkKey(stream.grid, e.cx, e.cy, e.cz), { cx: e.cx, cy: e.cy, cz: e.cz });
    else if (e.type === 'unloaded') into.delete(chunkKey(stream.grid, e.cx, e.cy, e.cz));
  });
}

/**
 * `root`: the absolute URL the worlds are under (ends in `/`); `workerUrl`: the voxel worker script; `streams`: told
 * the worlds streamed (opening or open, sorted) whenever that changes.
 */
export function playVoxelPorts(root: string, workerUrl: string, streams: VoxelStreamsReport = () => undefined): FollowedVoxelPorts & { changed(c: PlayVoxelChange): void } {
  const open = new Map<string, Set<Followed | object>>();
  const report = (): void => streams([...open.keys()].sort());
  const leave = (world: string, entry: Followed | object): void => {
    const set = open.get(world);
    if (set === undefined || !set.delete(entry)) return;
    if (set.size === 0) {
      open.delete(world);
      report();
    }
  };
  return {
    open: async (world: string): Promise<VoxelWorldConnection> => {
      // Streamed from before its manifest is read: a change applied meanwhile is sent, and its revision says whether the read held it.
      let set = open.get(world);
      const fresh = set === undefined;
      if (set === undefined) open.set(world, (set = new Set()));
      const opening = {};
      set.add(opening);
      if (fresh) report();
      let w: RangeWorld;
      try {
        w = await RangeWorld.open({ url: `${root}${encodeURIComponent(world)}`, workerUrl, workerName: `thirdlight-voxels ${world}` });
      } catch (e) {
        leave(world, opening);
        throw e;
      }
      const entry = new Followed(w);
      set.add(entry);
      set.delete(opening);
      // The structure grids stand where the project's structure objects placed them when Play opened the world.
      return {
        grid: w.grid,
        worldId: w.worldId,
        source: w.source,
        pool: w.pool,
        columns: w.columns,
        far: w.far,
        openGrid: (id) => w.openGrid(id),
        placements: w.placements,
        present: (stream) => entry.present(stream),
        presentGrid: (place, stream) => entry.presentGrid(place.gridId, stream),
        close: () => {
          entry.closed = true;
          leave(world, entry);
        },
      };
    },
    changed: (c: PlayVoxelChange): void => {
      for (const e of open.get(c.world) ?? []) if (e instanceof Followed) e.change(c as FollowedChange);
    },
  };
}

/** The tiles of a world's large plants as Play draws them: the backend's plants route under the play's locator. */
export function playVoxelPlantTiles(root: string): PlantTilesRead {
  return async (world, tiles) => {
    const url = `${root}${encodeURIComponent(world)}/plants?tiles=${tiles.map((t) => `${t[0]},${t[1]}`).join(';')}`;
    const r = await readAgain(() => reach(`the plants of ${world}`, () => fetch(url)));
    const a = JSON.parse(utf8Decode(new Uint8Array(r.bytes))) as { tiles?: ReadonlyArray<{ tile: readonly [number, number]; plants: readonly ShippedPlant[] }> };
    return (a.tiles ?? []).map((t) => ({ tile: t.tile, plants: t.plants }));
  };
}

/**
 * The voxel changes the editor forwards to a play page: handed to the running game, kept in order while one starts
 * (its worlds stream before it is ready; each world's revision says which of them its reads already held).
 */
export class PlayVoxelFeed {
  private page: { voxelsChanged(c: PlayVoxelChange): void } | null = null;
  private readonly kept = new PlayChangeQueue();

  /** A play starts (or the last went): changes are kept for it. */
  starting(): void {
    this.page = null;
    this.kept.take();
  }

  /** The play runs: what was kept, then each change, goes to it. */
  ready(page: { voxelsChanged(c: PlayVoxelChange): void }): void {
    this.page = page;
    for (const c of this.kept.take()) page.voxelsChanged(c);
  }

  changed(c: PlayVoxelChange): void {
    if (this.page !== null) this.page.voxelsChanged(c);
    else this.kept.push(c);
  }
}

/** The changes a play page keeps while it starts; past this many, a world's are kept as one read of it again whole. */
export const PLAY_CHANGES_KEPT_MAX = 64;

/** Voxel changes forwarded before the play's page runs, in order, bounded: past the bound each world is read again whole. */
export class PlayChangeQueue {
  private list: PlayVoxelChange[] = [];

  push(c: PlayVoxelChange): void {
    this.list.push(c);
    if (this.list.length <= PLAY_CHANGES_KEPT_MAX) return;
    const last = new Map<string, number>();
    for (const e of this.list) last.set(e.world, Math.max(last.get(e.world) ?? 0, e.revision));
    this.list = [...last].map(([world, revision]) => ({ world, revision, whole: true }));
  }

  /** The changes kept, taken out. */
  take(): PlayVoxelChange[] {
    return this.list.splice(0);
  }
}
