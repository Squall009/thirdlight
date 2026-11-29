/**
 * The props of one running voxel world: the lit props' shapes by object, the
 * channel they are stamped into over the resident chunks, the structure
 * grids' stamps into the world grid beside them, and the props with a portal.
 *
 * Kept apart from the world's host because every kind of prop the world
 * reads (lit shapes, grid stamps, portals, and whatever a prop is stamped as
 * next) meets here, and the host keeps the stream, the bodies and the answers
 * of `ctx.voxels`. The host owns the order of a step; this owns what a prop
 * change records and what the derive slice stamps.
 */
import {
  PropLightChannel,
  SampleRing,
  streamerWalkSource,
  VOXEL_SIZE_M,
  type FarWalkNodes,
  type LitShape,
  type LitStamp,
  type PropShape,
  type ShutOpeningWire,
  type StructureStampRule,
  type VoxelRecord,
  type VoxelStreamer,
  type WalkSource,
} from '@thirdlight/voxel';
import { frameSliceMs, threadProfiler } from '@thirdlight/shared';

import { WorldPortals, type PortalProp } from './voxel-portals';
import type { VoxelGridHost } from './voxel-grid-host';
import { cellCoverage, structureAt } from './voxel-grid-access';

/** Reading a structure grid's cells for its stamp into the world grid (structure-stamp.ts), as its chunks arrive and leave. */
const GRID_STAMP_SPAN = threadProfiler.span('structure grids stamped into the world', 'voxelStream');
/** Stamping the lit props into the lighting occupancy (prop-channel.ts), in the derive's slice. */
const PROP_STAMP_SPAN = threadProfiler.span('prop light stamped', 'voxelStream');

/** The id a structure grid's stamp has in its world's prop channel (beside the props' object ids). */
const gridStampId = (gridId: number): string => `grid:${gridId}`;

/** A cell's record read by `coverageAt` (one use at a time, on this thread). */
const SCRATCH_CELL: VoxelRecord = { material: 0, role: 0, shape: 0, wetness: 0 };

export class WorldProps {
  /** The props stamped into the world, by object: kept while the world opens, placed into the channel when it is. */
  private readonly shapes = new Map<string, PropShape>();
  /** The props' lighting occupancy over the resident chunks (null until the world is open). */
  channel: PropLightChannel | null = null;
  /** The props with a portal and the openings they stand in (their shut state applied to light and walkers). */
  readonly portals: WorldPortals;
  /** How the grids are stamped into the world grid (null: not stamped, or no grids). */
  stampRule: StructureStampRule | null = null;
  /** µs each step of a grid's stamp sampling took (a row of world cells at least, more while the derive slice lasts). */
  private readonly gridStampUs = new SampleRing();
  /** The world's cells as a light ray through structure grids walks them: the lit props, not the grids' stamps (null: no grid). */
  lightWalk: WalkSource | null = null;
  /** The props' coverage without the grids' stamps (null: no grid). */
  private propsView: ReturnType<PropLightChannel['propsOnly']> | null = null;

  constructor(
    private readonly grids: () => readonly VoxelGridHost[],
    shutOpenings: (grid: VoxelGridHost, list: readonly ShutOpeningWire[]) => void,
  ) {
    this.portals = new WorldPortals(grids, () => this.channel, shutOpenings);
  }

  /** The world opened: the channel over its streamer, with the props recorded while it opened. */
  open(streamer: VoxelStreamer): PropLightChannel {
    const channel = new PropLightChannel(streamer, VOXEL_SIZE_M);
    channel.apply(this.shapes);
    this.channel = channel;
    return channel;
  }

  /** The world's structure grids are open: a light ray reads the lit props without the grids' stamps. */
  gridsOpened(streamer: VoxelStreamer, farWalk: FarWalkNodes | null): void {
    if (this.channel === null) return;
    this.propsView = this.channel.propsOnly();
    this.lightWalk = streamerWalkSource(streamer, farWalk, { props: this.propsView });
  }

  /** Props placed, moved (their shapes where they now are) or gone (null), and props with a portal, together. */
  stamp(changes: readonly (readonly [string, PropShape | null])[], portals: readonly (readonly [string, PortalProp | null])[]): void {
    // Props with a portal (voxel-portals.ts), placed, changed or gone: joined to their openings, their state applied there.
    if (portals.length > 0) {
      this.portals.set(portals);
      if (this.grids().length > 0) this.portals.step();
    }
    if (changes.length === 0) return;
    for (const [id, shape] of changes) {
      if (shape !== null) this.shapes.set(id, shape);
      else this.shapes.delete(id);
    }
    this.channel?.apply(changes);
  }

  /** The step's prop work after the stream's update: grids stamped again where they changed, then the stamps in the derive slice. */
  step(): void {
    const channel = this.channel;
    if (channel !== null && this.stampRule !== null) this.restampGrids(channel, this.stampRule);
    if (channel?.pending === true) {
      // The props' stamps in the derive slice, as its other streaming work: a scene's props arriving at once take steps.
      threadProfiler.begin(PROP_STAMP_SPAN);
      try {
        const t0 = performance.now();
        const ms = frameSliceMs('voxelDerive');
        channel.update(() => performance.now() - t0 < ms);
      } finally {
        threadProfiler.end(PROP_STAMP_SPAN);
      }
    }
  }

  /** The grids whose chunks arrived or left since their stamp: read again and placed (sampled in the derive slice). */
  private restampGrids(channel: PropLightChannel, rule: StructureStampRule): void {
    let changes: [string, LitShape | null][] | null = null;
    threadProfiler.begin(GRID_STAMP_SPAN);
    try {
      for (const g of this.grids()) {
        if (!g.stampDirty) continue;
        const stamp = g.stamp(rule, VOXEL_SIZE_M);
        const shape: LitStamp | null =
          stamp === null
            ? null
            : {
                stamp: true,
                bounds: () => stamp.bounds(),
                sample: (m) => stamp.sample(m),
                // Sampled a row of world cells at a time in the derive slice: a large building arriving takes steps.
                sampler: (m) => {
                  const run = stamp.sampler(m);
                  return {
                    step: (more) => {
                      const t0 = performance.now();
                      const done = run.step(more);
                      this.gridStampUs.add((performance.now() - t0) * 1000);
                      return done ? run.result() : null;
                    },
                  };
                },
              };
        (changes ??= []).push([gridStampId(g.frame.gridId), shape]);
      }
      if (changes !== null) channel.apply(changes);
    } finally {
      threadProfiler.end(GRID_STAMP_SPAN);
    }
  }

  /**
   * How much light a cell blocks, 0 … 1: the construction's coverage from the section's drawn derive result joined
   * with the props' channel (1 − (1 − a)(1 − b)). Null where the chunk is not resident or its section has no result yet.
   */
  coverageAt(s: VoxelStreamer | null, x: number, y: number, z: number): number | null {
    if (s === null || this.channel === null || ![x, y, z].every(Number.isFinite)) return null;
    // In a structure's cell that is not air, the structure's own coverage; elsewhere the world's with the lit props
    // (the structures' stamps are not the answer there: the structure's own cell, air, is).
    const grids = this.grids();
    const at = grids.length === 0 ? null : structureAt(grids, x, y, z, SCRATCH_CELL);
    if (at === 'unknown') return null;
    if (at !== null) {
      const g = cellCoverage(at.host.streamer, at.cell[0], at.cell[1], at.cell[2], 0);
      return g === null ? null : g / 255;
    }
    const [cx, cy, cz] = [x, y, z].map((m) => Math.floor(m / VOXEL_SIZE_M)) as [number, number, number];
    const v = cellCoverage(s, cx, cy, cz, (this.propsView ?? this.channel).at(cx, cy, cz));
    return v === null ? null : v / 255;
  }

  /** The props' part of the host's stats. */
  stats(gridCount: number): { readonly propChannelBytes: number; readonly gridStamps?: { readonly rule: StructureStampRule; readonly grids: number; readonly classBytes: number; readonly pending: number; readonly samples: number; readonly sampleMs: { readonly p50: number; readonly max: number } } } {
    return {
      propChannelBytes: this.channel?.stats().bytes ?? 0,
      ...(this.stampRule !== null ? { gridStamps: { rule: this.stampRule, grids: gridCount, classBytes: this.channel?.stats().classBytes ?? 0, pending: this.channel?.stats().pending ?? 0, samples: this.gridStampUs.count, sampleMs: { p50: this.gridStampUs.quantile(0.5) / 1000, max: this.gridStampUs.quantile(1) / 1000 } } } : {}),
    };
  }

  /** The world went: portals cleared, the channel and its views dropped (the shapes stay recorded, as before). */
  dispose(): void {
    this.portals.clear();
    this.lightWalk = null;
    this.propsView = null;
    this.channel = null;
  }
}
