/**
 * A Scene view world's open regions, stitched in the view's worker as a game's world host stitches them
 * (open-region-stitch.ts): the world's chunks touched as they arrive, change and leave, its structure grids stamped
 * into the world grid by the same stamp (structure-stamp.ts `structureLitStamp`, the default rule) in the same prop
 * channel, so a house's rooms and doorways are the world's own as in Play. The world's batcher answers the rooms the
 * page's see-through subjects stand in from these regions (ChunkDrawBatcher `rooms`), so the Scene view's See-through
 * and Cut-away previews fade and cut the rooms Play would.
 *
 * Nothing here lights anything: the regions feed the rooms' answers and the debug views only (no sky heights are
 * sent: the view's lighting is as it was). The walk graph is made only while the Walk graph view is on, from every
 * chunk derived when it is switched on.
 *
 * The work runs in slices of the derive's time slice (`frameSliceMs('voxelDerive')`), a grid's stamp and the
 * channel's sampling first, then the stitch, then the walk, as the game's step orders them; each slice yields to the
 * worker's messages. What it cost is kept (`cost`): the Scene view's state reports it beside the world's derive time.
 */
import { frameSliceMs } from '@thirdlight/shared';
import { gridStampId, OpenRegionStitch, PropLightChannel, STRUCTURE_STAMP_DEFAULT, structureLitStamp, VOXEL_SIZE_M, WalkGraph, type ChunkBox, type GridFrame, type LitShape, type VoxelStreamer } from '@thirdlight/voxel';

/** A structure grid whose stamp the world's regions read: its streamer, the chunks it holds and where it stands. */
export interface RoomGrid {
  readonly gridId: number;
  readonly streamer: VoxelStreamer;
  readonly extent: ChunkBox;
  readonly frame: GridFrame;
}

/** What the regions' upkeep cost in the worker so far: milliseconds and units. */
export interface SceneRoomsCost {
  /** Milliseconds in the stitch's updates, and the chunks they stitched. */
  stitchMs: number;
  chunks: number;
  /** Milliseconds stamping grids and sampling the channel (the stamps' share). */
  stampMs: number;
  /** Slices run. */
  slices: number;
}

interface HeldGrid {
  grid: RoomGrid;
  dirty: boolean;
  gone: boolean;
}

export class SceneRooms {
  readonly stitch: OpenRegionStitch;
  /** The structure grids' stamps (and nothing else: the view has no lit props) over the world's resident chunks. */
  readonly channel: PropLightChannel;
  /** The walk graph while the Walk graph view is on (null: off). */
  walk: WalkGraph | null = null;
  readonly cost: SceneRoomsCost = { stitchMs: 0, chunks: 0, stampMs: 0, slices: 0 };
  private readonly grids = new Map<number, HeldGrid>();
  private scheduled = false;
  private closed = false;

  constructor(
    private readonly streamer: VoxelStreamer,
    /** Told after a slice that changed something (the views rebuild when due). */
    private readonly changed: () => void = () => undefined,
  ) {
    this.channel = new PropLightChannel(streamer, VOXEL_SIZE_M);
    this.stitch = new OpenRegionStitch(streamer, this.channel);
    streamer.on((e) => {
      if (this.closed) return;
      if (e.type === 'loaded') this.channel.loaded(e.cx, e.cy, e.cz);
      else if (e.type === 'unloaded') {
        this.stitch.touch(e.cx, e.cy, e.cz);
        this.walk?.touch(e.cx, e.cy, e.cz);
        this.channel.unloaded(e.cx, e.cy, e.cz);
      } else if (e.type === 'chunk' && !e.shaderOnly && !e.reliefOnly) {
        this.stitch.touch(e.cx, e.cy, e.cz);
        this.walk?.touch(e.cx, e.cy, e.cz);
      } else if (e.type === 'swap') this.walk?.editSwapped(e.report.groups);
      else return;
      this.schedule();
    });
    // A grid's stamp landed or left: the world's chunks under it are stitched again.
    this.channel.listen((cx, cy, cz, classes) => {
      if (!classes) return;
      this.stitch.touch(cx, cy, cz);
      this.walk?.touchStamp(cx, cy, cz);
    });
    // What was derived before (none for a world just opened; kept for a world reopened with its streamer).
    this.touchDerived((cx, cy, cz) => this.stitch.touch(cx, cy, cz));
  }

  /** The world's structure grids as streamed now: each one's stamp is read again when its chunks arrive or leave; one gone is taken out. */
  setGrids(list: readonly RoomGrid[]): void {
    const ids = new Set(list.map((g) => g.gridId));
    const out: [string, LitShape | null][] = [];
    for (const [id, h] of this.grids) {
      if (ids.has(id)) continue;
      h.gone = true;
      this.grids.delete(id);
      out.push([gridStampId(id), null]);
    }
    if (out.length > 0) this.channel.apply(out);
    for (const g of list) {
      const had = this.grids.get(g.gridId);
      if (had !== undefined && had.grid.streamer === g.streamer) {
        // Moved or turned: stamped again where it now stands.
        if (had.grid.frame !== g.frame) {
          had.grid = g;
          had.dirty = true;
        }
        continue;
      }
      if (had !== undefined) had.gone = true;
      const h: HeldGrid = { grid: g, dirty: true, gone: false };
      this.grids.set(g.gridId, h);
      g.streamer.on((e) => {
        if (h.gone || this.closed || (e.type !== 'loaded' && e.type !== 'unloaded')) return;
        h.dirty = true;
        this.schedule();
      });
    }
    this.schedule();
  }

  /** The walk graph on (made from every chunk derived now, then followed) or off (dropped). */
  setWalk(on: boolean): void {
    if (on === (this.walk !== null)) return;
    if (!on) {
      this.walk = null;
      return;
    }
    const walk = new WalkGraph(this.streamer, VOXEL_SIZE_M, { stamps: this.channel });
    this.walk = walk;
    this.touchDerived((cx, cy, cz) => walk.touch(cx, cy, cz));
    this.schedule();
  }

  /** Whether grids, stamps, chunks to stitch or the walk graph wait. */
  get pending(): boolean {
    if (this.channel.pending || this.stitch.pending || this.walk?.pending === true) return true;
    for (const h of this.grids.values()) if (h.dirty) return true;
    return false;
  }

  /** One slice of the upkeep, `ms` long: the grids' stamps and the channel, then the stitch, then the walk graph. */
  update(ms: number): void {
    const t0 = performance.now();
    let changes: [string, LitShape | null][] | null = null;
    for (const h of this.grids.values()) {
      if (!h.dirty) continue;
      h.dirty = false;
      const made = structureLitStamp(h.grid.streamer, h.grid.extent, h.grid.frame, STRUCTURE_STAMP_DEFAULT, VOXEL_SIZE_M);
      (changes ??= []).push([gridStampId(h.grid.gridId), made?.stamp ?? null]);
    }
    if (changes !== null) this.channel.apply(changes);
    if (this.channel.pending) this.channel.update(() => performance.now() - t0 < ms);
    const t1 = performance.now();
    this.cost.stampMs += t1 - t0;
    if (this.stitch.pending) this.cost.chunks += this.stitch.update(Math.max(0, ms - (t1 - t0)));
    const t2 = performance.now();
    this.cost.stitchMs += t2 - t1;
    if (this.walk?.pending === true) this.walk.update(Math.max(0, ms - (t2 - t0)));
    this.cost.slices++;
  }

  /** Runs the upkeep a slice at a time, each after the worker's waiting messages, until nothing waits. */
  private schedule(): void {
    if (this.scheduled || this.closed) return;
    this.scheduled = true;
    setTimeout(() => {
      this.scheduled = false;
      if (this.closed || !this.pending) return;
      this.update(frameSliceMs('voxelDerive'));
      this.changed();
      this.schedule();
    }, 0);
  }

  private touchDerived(touch: (cx: number, cy: number, cz: number) => void): void {
    const per = this.streamer.grid.edge / this.streamer.sections.edge;
    for (const d of this.streamer.derivedChunks()) touch(Math.floor(d.cx / per), Math.floor(d.cy / per), Math.floor(d.cz / per));
  }

  close(): void {
    this.closed = true;
    for (const h of this.grids.values()) h.gone = true;
    this.grids.clear();
    this.walk = null;
  }
}
