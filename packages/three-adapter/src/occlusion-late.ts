/**
 * The culled-instance table's frame clock and how it draws late copies (occlusion-instances.ts runs it; the rule is
 * occlusion-instances-rule.ts): the frame's stamp (the answer a copy tested hidden keeps), the stamp the first pass
 * hides, the cut and the eye's travel against the last frame's view, and the late copies counted from the read-back.
 */
import type * as THREE from 'three';
import * as TSLTyped from 'three/tsl';

import type { N } from './effects-tsl';
import { hiddenStampOf, lateTravel, viewCut, type LateCopies, type ViewPose } from './occlusion-instances-rule';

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

export class LateCopiesFrame {
  /** How late copies are drawn (the page's `lateCopies`). */
  mode: LateCopies = 'next';
  /** This frame's stamp, counted from 1 (0: no frame yet). */
  stamp = 0;
  /** What the compute passes read: the stamp the first pass hides, this frame's stamp, the eye's travel (m). */
  readonly hiddenAt: N = TSL.uniform(0, 'uint');
  readonly stampNow: N = TSL.uniform(0, 'uint');
  readonly travel: N = TSL.uniform(0);
  /** The stamp of the last frame whose late test ran (0: none). */
  private lastLate = 0;
  private lastPose: ViewPose | null = null;
  private cuts = 0;
  private counted = { last: 0, sum: 0, reads: 0 };

  constructor(
    /** The view's draws of this frame's first-pass rows the second pass leaves to the next frame (the table's rows). */
    private readonly deferredRows: (out: THREE.Object3D[]) => void,
  ) {}

  /**
   * The next frame, for the view's `camera` (null: none): its stamp, and against the last frame's view a cut (another
   * camera or projection, a long move, a sharp turn: nothing hidden in the first pass) or the travel the late test
   * grows each sphere by (under `next`).
   */
  next(camera: THREE.Camera | null): void {
    this.stamp += 1;
    this.stampNow.value = this.stamp;
    if (camera === null) {
      this.hiddenAt.value = hiddenStampOf(this.mode, this.stamp, this.lastLate, true);
      this.travel.value = 0;
      this.lastPose = null;
      return;
    }
    const e = camera.matrixWorld.elements;
    const pose: ViewPose = { camera, projection: camera.projectionMatrix.elements.slice(), eye: [e[12]!, e[13]!, e[14]!], forward: normalised(-e[8]!, -e[9]!, -e[10]!) };
    const cut = this.mode !== 'same' && viewCut(this.lastPose, pose);
    if (cut) this.cuts += 1;
    this.hiddenAt.value = hiddenStampOf(this.mode, this.stamp, this.lastLate, cut);
    this.travel.value = cut ? 0 : lateTravel(this.lastPose, pose, this.mode);
    this.lastPose = pose;
  }

  /** This frame's late test ran (the next frame may hide what it tested hidden). */
  lateRan(): void {
    this.lastLate = this.stamp;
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

/** A direction scaled to length 1 (a degenerate one stays as it is). */
function normalised(x: number, y: number, z: number): [number, number, number] {
  const l = Math.hypot(x, y, z);
  return l > 0 ? [x / l, y / l, z / l] : [x, y, z];
}
