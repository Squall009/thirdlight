/**
 * The culled-instance table's frame clock and how it draws late copies (occlusion-instances.ts runs it; the rule is
 * occlusion-instances-rule.ts): the frame's stamp (kept with a copy's answers), and for each view that draws the
 * frame (one, or one for each picture of a split screen) the bit its answers are kept in, the cut and the eye's travel
 * against its last frame; and the late copies counted from the read-back.
 */
import type * as THREE from 'three';
import * as TSLTyped from 'three/tsl';

import type { N } from './effects-tsl';
import { KEPT_STAMPS, lateTravel, viewCut, type LateCopies, type ViewPose } from './occlusion-instances-rule';
import { viewNumberOf } from './view-hidden';

const TSL: N = TSLTyped;

/**
 * The copies of first-pass rows the pyramid admitted after the first pass (the late kernel's count, read back): under
 * `next` drawn a frame late, under `same` drawn by the second pass. `last`: the last read-back's frame; `mean`: over
 * every read-back so far (`reads`); `cuts`: frames that drew every copy first (a cut).
 */
export interface LateCopiesCount {
  readonly mode: LateCopies;
  readonly last: number;
  readonly mean: number;
  readonly reads: number;
  readonly cuts: number;
}

/** A view that draws the frames: the bit its answers are kept in, and against the frame before its cut and travel. */
interface FrameView {
  readonly camera: THREE.Camera;
  readonly bit: number;
  pose: ViewPose;
  cut: boolean;
  travel: number;
}

export class LateCopiesFrame {
  /** How late copies are drawn (the page's `lateCopies`). */
  mode: LateCopies = 'next';
  /** This frame's stamp, counted from 1 (0: no frame yet). */
  stamp = 0;
  /**
   * What the compute passes read: this frame's stamp (as it is kept), the bit of the view drawn now, the bit of
   * those the first pass hides (0: none), the eye's travel (m), and the bit of the view's picture by its number
   * (view-hidden.ts), which says what it leaves out for good.
   */
  readonly stampNow: N = TSL.uniform(0, 'uint');
  readonly view: N = TSL.uniform(1, 'uint');
  readonly hides: N = TSL.uniform(0, 'uint');
  readonly travel: N = TSL.uniform(0);
  readonly picture: N = TSL.uniform(1, 'uint');
  /** The frame's views, the first picture's first; all their bits, and those of the views that were not drawn in the frame before. */
  private views: FrameView[] = [];
  all = 0;
  fresh = 0;
  private cuts = 0;
  private counted = { last: 0, sum: 0, reads: 0 };

  constructor(
    /** The view's draws of this frame's first-pass rows the second pass leaves to the next frame (the table's rows). */
    private readonly deferredRows: (out: THREE.Object3D[]) => void,
  ) {}

  /**
   * The next frame, drawn by `cameras` (the first picture's first; none: no view): its stamp, and for each view
   * against its last frame a cut (another camera or lens, a long move, a sharp turn: nothing hidden in the
   * first pass) or the travel the late test grows each sphere by (under `next`). The first is {@link enter}ed.
   */
  next(cameras: readonly THREE.Camera[]): void {
    this.stamp += 1;
    this.stampNow.value = this.stamp % KEPT_STAMPS;
    const last = this.views;
    // One that was not drawn in the last frame gets a free bit: whose answers are kept in it is not asked before its next frame.
    let taken = 0;
    for (const v of last) if (cameras.includes(v.camera)) taken |= v.bit;
    this.fresh = ~taken;
    this.views = cameras.map((camera) => {
      const pose = poseOf(camera);
      const was = last.find((v) => v.camera === camera);
      const cut = this.mode !== 'same' && viewCut(was?.pose ?? null, pose);
      const travel = cut ? 0 : lateTravel(was?.pose ?? null, pose, this.mode);
      if (was !== undefined) return Object.assign(was, { pose, cut, travel });
      const bit = ~taken & (taken + 1);
      taken |= bit;
      return { camera, bit, pose, cut, travel };
    });
    this.all = taken;
    this.fresh &= taken;
    if (this.views[0]?.cut === true) this.cuts += 1;
    this.enter(cameras[0] ?? null);
  }

  /** The bit of the view drawn now. */
  get bit(): number {
    return this.view.value as number;
  }

  /** The view of `camera` is drawn from here on (one that is none of the frame's: as the first, with nothing hidden). */
  enter(camera: THREE.Camera | null): void {
    const v = this.views.find((w) => w.camera === camera);
    this.view.value = v?.bit ?? this.views[0]?.bit ?? 1;
    this.hides.value = v === undefined || v.cut ? 0 : v.bit;
    this.travel.value = v?.travel ?? 0;
    this.picture.value = 1 << (camera === null ? 0 : viewNumberOf(camera));
  }

  /** A read-back's late copies (one frame's). */
  read(late: number): void {
    this.counted = { last: late, sum: this.counted.sum + late, reads: this.counted.reads + 1 };
  }

  /** The draws the second render hides from three's walk this frame (none under `same`). */
  leftToNextFrame(out: THREE.Object3D[]): void {
    if (this.mode !== 'same') this.deferredRows(out);
  }

  diagnostics(): LateCopiesCount {
    const c = this.counted;
    return { mode: this.mode, last: c.last, mean: c.reads > 0 ? Math.round((c.sum / c.reads) * 10) / 10 : 0, reads: c.reads, cuts: this.cuts };
  }
}

/** Where `camera` stands and looks now. */
function poseOf(camera: THREE.Camera): ViewPose {
  const e = camera.matrixWorld.elements;
  return { camera, projection: camera.projectionMatrix.elements.slice(), eye: [e[12]!, e[13]!, e[14]!], forward: normalised(-e[8]!, -e[9]!, -e[10]!) };
}

/** A direction scaled to length 1 (a degenerate one stays as it is). */
function normalised(x: number, y: number, z: number): [number, number, number] {
  const l = Math.hypot(x, y, z);
  return l > 0 ? [x / l, y / l, z / l] : [x, y, z];
}
