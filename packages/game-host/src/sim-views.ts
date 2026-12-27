/**
 * The views on their way from the simulation's worker to the page: who looks
 * through which, and each one's camera at the two steps the frame's
 * transforms are between, so the page places it by its own clock as it does
 * them. A game of one picture sends its camera as it always did (`cam`); the
 * further players' come beside it, each with what is hidden in it (what one
 * player holds in their view is not in another's).
 */
import { cameraBlendOf, interpolateCameraPose, type CameraViewInfo, type DrawnLens, type GameView, type Runtime } from '@thirdlight/runtime';
import { DEFAULT_VIEW_ID } from '@thirdlight/project-model';

import { CAMERA_POSE_FLOATS, type FrameState } from './sim-protocol';

/**
 * A view in a frame: its pose at both steps (`CAMERA_POSE_FLOATS` each), what its camera did, and what is hidden in it
 * when that changed; on a screen that joins and splits also how far it is split and which way the line lies, at both.
 */
export interface ViewFrame {
  readonly pose: readonly number[];
  readonly split?: readonly number[];
  readonly view: CameraViewInfo;
  readonly hidden?: readonly string[];
}

const ONE_VIEW: readonly GameView[] = Object.freeze([Object.freeze({ id: DEFAULT_VIEW_ID, slot: null })]);
const viewsOf = (rt: Runtime): readonly GameView[] => rt.players?.views() ?? ONE_VIEW;
const sameIds = (set: ReadonlySet<string>, list: readonly string[] | undefined): boolean => list !== undefined && list.length === set.size && list.every((id) => set.has(id));

/** The worker's side: what a frame says of the views. */
export class ViewsSent {
  private readonly position = [0, 0, 0];
  private readonly rotation = [0, 0, 0, 1];
  private sent = false;
  private seats: readonly GameView[] = ONE_VIEW;
  /** What was sent as hidden in each further view. */
  private readonly hidden = new Map<string, readonly string[]>();

  collect(rt: Runtime): Pick<FrameState, 'cam' | 'seats' | 'views'> {
    const seats = viewsOf(rt);
    const cam = this.viewOf(rt, DEFAULT_VIEW_ID);
    const out: { -readonly [K in 'cam' | 'seats' | 'views']?: FrameState[K] } = {};
    if (cam !== null || this.sent) out.cam = cam;
    this.sent = cam !== null;
    if (seats !== this.seats) {
      this.seats = out.seats = seats;
      this.hidden.clear();
    }
    if (seats.length > 1) out.views = seats.slice(1).map(({ id }) => this.furtherOf(rt, id));
    return out;
  }

  private furtherOf(rt: Runtime, id: string): ViewFrame | null {
    const view = this.viewOf(rt, id);
    const hidden = rt.hiddenEntities?.(id);
    if (view === null || hidden === undefined || sameIds(hidden, this.hidden.get(id))) return view;
    const list = [...hidden];
    this.hidden.set(id, list);
    return { ...view, hidden: list };
  }

  /** A view as its camera brain resolved it (null before its first step). */
  private viewOf(rt: Runtime, id: string): ViewFrame | null {
    const view = rt.cameraView?.(id) ?? null;
    if (view === null) return null;
    const { position, rotation } = this;
    const pose: number[] = [];
    const split: number[] = [];
    // At both steps (a runtime without them: its interpolated view twice).
    for (const alpha of [0, 1]) {
      const lens = rt.readCameraViewAt !== undefined ? rt.readCameraViewAt(alpha, position, rotation, id) : (rt.readCameraView?.(position, rotation, id) ?? null);
      if (lens === null) return null;
      pose.push(...position, ...rotation, lens.fovY, lens.near, lens.far, lens.letterbox);
      if (lens.open !== undefined) split.push(lens.open, lens.turn ?? 0);
    }
    return { pose, view, ...(split.length > 0 ? { split } : {}) };
  }
}

/** A camera's pose at one step, read from a frame's pose array. */
interface StepPose {
  position: number[];
  rotation: number[];
  fovY: number;
  near: number;
  far: number;
  letterbox: number;
}
const stepPose = (): StepPose => ({ position: [0, 0, 0], rotation: [0, 0, 0, 1], fovY: 60, near: 0.1, far: 100, letterbox: 0 });

/** Fills `out` from the pose array at `o`. */
function readPose(out: StepPose, pose: readonly number[], o: number): StepPose {
  for (let k = 0; k < 3; k += 1) out.position[k] = pose[o + k]!;
  for (let k = 0; k < 4; k += 1) out.rotation[k] = pose[o + 3 + k]!;
  out.fovY = pose[o + 7]!;
  out.near = pose[o + 8]!;
  out.far = pose[o + 9]!;
  out.letterbox = pose[o + 10]!;
  return out;
}

/** The page's side: the views as the last frame had them. */
export class ViewsShown {
  /** Who looks through which (the same list until somebody comes or goes). */
  seats: readonly GameView[] = ONE_VIEW;
  private main: ViewFrame | null = null;
  private further: readonly (ViewFrame | null)[] = [];
  private readonly hidden = new Map<string, ReadonlySet<string>>();
  private readonly before = stepPose();
  private readonly after = stepPose();
  private readonly lens: DrawnLens = { fovY: 60, near: 0.1, far: 100, letterbox: 0 };

  apply(s: FrameState): void {
    if (s.cam !== undefined) this.main = s.cam;
    if (s.seats !== undefined) {
      this.seats = s.seats;
      this.hidden.clear();
    }
    this.further = s.views ?? [];
    this.further.forEach((v, i) => {
      if (v?.hidden !== undefined) this.hidden.set(this.seats[i + 1]!.id, new Set(v.hidden));
    });
  }

  private at(view: string): ViewFrame | null {
    return view === DEFAULT_VIEW_ID ? this.main : (this.further[this.seats.findIndex((v) => v.id === view) - 1] ?? null);
  }

  info(view: string = DEFAULT_VIEW_ID): CameraViewInfo | null {
    return this.at(view)?.view ?? null;
  }

  /** What is hidden in a further view (undefined: what is in the main one). */
  hiddenIn(view: string | undefined): ReadonlySet<string> | undefined {
    return view === undefined ? undefined : this.hidden.get(view);
  }

  /** A view between the two steps by the page's clock, as the transforms. */
  read(alpha: number, position: number[], rotation: number[], view: string = DEFAULT_VIEW_ID): DrawnLens | null {
    const v = this.at(view);
    if (v === null) return null;
    const at = cameraBlendOf(alpha);
    const { split } = v;
    if (split !== undefined) [this.lens.open, this.lens.turn] = [0, 1].map((k) => split[k]! + (split[k + 2]! - split[k]!) * at) as [number, number];
    return interpolateCameraPose(readPose(this.before, v.pose, 0), readPose(this.after, v.pose, CAMERA_POSE_FLOATS), at, position, rotation, this.lens);
  }
}
