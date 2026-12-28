/**
 * The voxel worlds' streaming on the simulation's thread, between its ticks. A tick is answered first: the page draws
 * the answer on its next frame, and one that comes a frame late stands the view still for that frame.
 */
import { nextTask } from '@thirdlight/shared';

/** The streaming work a tick does after its answer (ms, about): with the steps it leaves a 60 Hz frame room before the next tick. */
const STREAM_AFTER_MS = 6;

/** The rounds of the steps since the last call that fit into `ms` (one at least); whether some are left (runtime `voxel-stream-rounds.ts`). */
type StreamRun = (ms: number) => boolean;

export class SimStreaming {
  private run: StreamRun | null = null;
  /** A turn of what a tick's time had no room for is on its way. */
  private going = false;

  /** `runs`: whether the game does (a turn may come after its end). */
  constructor(private readonly runs: () => boolean) {}

  /** The worlds' rounds, as the runtime hands them over (`VoxelWorldPorts.streamWork`). */
  readonly take = (run: StreamRun): void => {
    this.run = run;
  };

  /** A step's rounds with no page waiting (it is hidden). */
  hidden(): void {
    this.run?.(STREAM_AFTER_MS);
  }

  /**
   * A tick's answer is out. The rounds that have no room now go on while this thread waits for the page: one a task,
   * behind the messages that have come (the next tick ends them). While a level loads the page's frames are long, and
   * the worlds would stream for a few ms of each.
   */
  answered(): void {
    if (this.run?.(STREAM_AFTER_MS) === true) this.goOn();
  }

  private goOn(): void {
    if (this.going) return;
    this.going = true;
    nextTask(() => {
      this.going = false;
      if (this.runs() && this.run?.(0) === true) this.goOn();
    });
  }
}
