/**
 * A recording of a running play for tools: the frames its steps ran on, as
 * the runtime hands them to its input source's recording
 * (`ActionSource.record`) — the inputs, the host's answers and the network
 * events that rode on each step, and the messages each step sent — in the
 * one recording format (`recordingText`): what `createRecordedActionSource`
 * replays, what a play's `recording` network source serves, what a playtest
 * reads its input script from.
 *
 * Nothing is drawn or kept beside the frames. The recorder sits on the
 * relay input source (the simulation's input in both threading modes), so
 * it records in the worker as on the page's thread.
 *
 * A recording asked to begin at a restart (the way a tool records: the game
 * starts over, so its connections open inside the recording and a replay
 * begins where a run begins) waits for the frame that carries the restart
 * and keeps the frames after it.
 */
import type { ActionFrame, RosterJoinEntry } from '@thirdlight/runtime';

/** The most steps one recording keeps (30 minutes at 120 steps a second); later steps are not kept and the recording says so. */
export const PLAY_RECORDING_MAX_STEPS = 216_000;

/** A stopped recording: its frames (run steps as recorded), the steps it spans, and whether it hit its bound. */
export interface PlayRecording {
  readonly frames: readonly ActionFrame[];
  /** The first and last step kept (-1 when none was). */
  readonly fromStep: number;
  readonly toStep: number;
  readonly truncated: boolean;
  /** Who was in the game at the first step kept (absent: a project without player settings). */
  readonly players?: readonly RosterJoinEntry[];
}

/** What a recording command answered (`start`: refused while one runs; `stop`: null when none runs). */
export type PlayRecordingAnswer = { readonly ok: true; readonly recording?: PlayRecording } | { readonly ok: false; readonly reason: 'recording' | 'not_recording' | 'no_input' };

const restarts = (f: ActionFrame): boolean => f.ui?.some((e) => e.kind === 'restart') === true;

export class PlayRecorder {
  private state: 'off' | 'armed' | 'on' = 'off';
  private frames: ActionFrame[] = [];
  private truncated = false;
  private began: readonly RosterJoinEntry[] | null = null;

  /** `players`: who is in the game now (null: a project without player settings). */
  constructor(private readonly players: () => readonly RosterJoinEntry[] | null = () => null) {}

  /** Whether a recording runs (or waits for its restart). */
  get active(): boolean {
    return this.state !== 'off';
  }

  /** Begin with the next step, or (`atRestart`) with the step after the next frame that carries a restart. False while one runs. */
  start(atRestart: boolean): boolean {
    if (this.state !== 'off') return false;
    this.state = atRestart ? 'armed' : 'on';
    this.frames = [];
    this.truncated = false;
    return true;
  }

  /** A step's frame as it was applied (the input source's `record`). */
  take(frame: ActionFrame): void {
    if (this.state === 'armed') {
      if (restarts(frame)) this.state = 'on';
      return;
    }
    if (this.state !== 'on') return;
    if (this.frames.length >= PLAY_RECORDING_MAX_STEPS) {
      this.truncated = true;
      return;
    }
    if (this.frames.length === 0) this.began = this.players();
    this.frames.push(frame);
  }

  /** End the recording and hand over its frames (null: none runs). */
  stop(): PlayRecording | null {
    if (this.state === 'off') return null;
    const frames = this.frames;
    const players = this.began;
    this.state = 'off';
    this.frames = [];
    this.began = null;
    return { ...(players !== null ? { players } : {}), frames, fromStep: frames[0]?.stepIndex ?? -1, toStep: frames[frames.length - 1]?.stepIndex ?? -1, truncated: this.truncated };
  }

  /** A recording command (`start` begins at the next restart when `atRestart`). */
  command(command: 'start' | 'stop', atRestart: boolean): PlayRecordingAnswer {
    if (command === 'start') return this.start(atRestart) ? { ok: true } : { ok: false, reason: 'recording' };
    const r = this.stop();
    return r === null ? { ok: false, reason: 'not_recording' } : { ok: true, recording: r };
  }
}
