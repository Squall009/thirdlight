/**
 * The voxel worlds' streaming work, in rounds: one a step brings. A host that must answer first (a worker whose page
 * waits for the step's result) takes the rounds and runs them once its answer is out (`VoxelWorldPorts.streamWork`);
 * any other has each run inside its step.
 */
import { frameSliceMs, threadProfiler } from '@thirdlight/shared';

/** What is stitched from the chunks the derives let through (open regions, walk graphs). */
interface Stitched {
  readonly pending: boolean;
  update(sliceMs: number): unknown;
}

const STREAM_SPAN = threadProfiler.span('voxel streaming', 'voxelStream');
const REGIONS_SPAN = threadProfiler.span('open regions stitched', 'voxelStream');
/** The walk graph's slice (walk-graph.ts), in the derive slice after the open regions. */
const WALK_GRAPH_SPAN = threadProfiler.span('walk graph stitched', 'voxelStream');

/**
 * The stitching of one round, in the derive slice: the open regions, the world's walk graph in what they left (at
 * least one chunk an update), then the structure grids' own graphs and links.
 */
export function stitchRound(regions: Stitched | null, walk: Stitched | null, paths: Stitched | null): void {
  const sliceMs = frameSliceMs('voxelDerive');
  const t0 = performance.now();
  for (const [part, span] of [[regions, REGIONS_SPAN], [walk, WALK_GRAPH_SPAN], [paths, WALK_GRAPH_SPAN]] as const) {
    if (part?.pending !== true) continue;
    threadProfiler.begin(span);
    try {
      part.update(sliceMs - (performance.now() - t0));
    } finally {
      threadProfiler.end(span);
    }
  }
}

/** The rounds a host runs between steps. */
export class StreamRounds {
  private due = 0;
  /** Rounds ran since the last step. */
  private ran = false;
  private worlds: (() => void)[] = [];

  constructor(private readonly clock: () => number = () => performance.now()) {}

  /**
   * A step begins: its worlds' rounds replace the last step's (a round reads where its world stands when it runs), and
   * those left over from before are owed no more (every round plans anew from where the foci are).
   */
  step(): void {
    if (this.ran) this.due = 0;
    this.ran = false;
    this.due += 1;
    this.worlds = [];
  }

  add(round: () => void): void {
    this.worlds.push(round);
  }

  /**
   * One round, and one more for each further step since the last while the next is expected to end within `ms`: steps
   * that catch up after a slow frame bring no more work into the next one. Whether some are left: a host with nothing
   * else to do goes on with them (a thread that waits for a slow page has all of its frame for them), until the next
   * step.
   */
  run(ms: number): boolean {
    this.ran = true;
    if (this.worlds.length === 0) this.due = 0;
    if (this.due === 0) return false;
    threadProfiler.begin(STREAM_SPAN);
    try {
      const t0 = this.clock();
      for (let i = 0, took = 0; this.due > 0 && (i === 0 || took + took / i <= ms); i += 1) {
        this.due -= 1;
        for (const round of this.worlds) round();
        took = this.clock() - t0;
      }
    } finally {
      threadProfiler.end(STREAM_SPAN);
    }
    return this.due > 0;
  }
}
