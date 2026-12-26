/**
 * Where a node of a model goes whose animator is far from everybody who plays.
 *
 * What such a character holds must move with its hand in every step, as the page
 * plays its pose on in every frame. Working the hand out from the clips takes
 * most of what the step costs, so that is done a few times a second, and it goes
 * evenly from one place to the next in between. The hand of somebody who walks
 * is 2 to 3 cm away from there at most.
 */
import { composeMat4, decomposeMat4, mat4, type Mat4 } from '@thirdlight/shared';

import type { AnimatorPose } from './animator';
import { poseAhead } from './pose-ahead';
import { slerpFlat, type RigPoser } from './rig-pose';

/** s: the time from one place that is worked out to the next. */
const STRIDE = 1 / 8;
/** The numbers of a place: its translation, its rotation, its scale. */
const SIZE = 10;

/** Scratch. */
const M = mat4();
const T: number[] = [0, 0, 0];
const R: number[] = [0, 0, 0, 1];
const S: number[] = [1, 1, 1];

export class NodeWay {
  /** Two places, one after the other (`from`: where in it the first one starts), and the stretch of the pose (from 0) they are the ends of. */
  private readonly places = new Float64Array(2 * SIZE);
  private from = 0;
  private stretch = -1;
  private pose: AnimatorPose | null = null;

  /** The node's matrix in the model's space `age` seconds after `pose` was made, into `out`. */
  at(poser: RigPoser, node: number, pose: AnimatorPose, age: number, out: Mat4): void {
    const n = Math.max(0, Math.floor(age / STRIDE));
    if (pose !== this.pose || n !== this.stretch) {
      this.from = SIZE - this.from;
      if (pose !== this.pose || n !== this.stretch + 1) this.find(poser, node, pose, n, this.from);
      this.find(poser, node, pose, n + 1, SIZE - this.from);
      this.pose = pose;
      this.stretch = n;
    }
    const { places: p, from } = this;
    const to = SIZE - from;
    const k = Math.max(0, age / STRIDE - n);
    for (let i = 0; i < 3; i += 1) {
      T[i] = p[from + i]! + (p[to + i]! - p[from + i]!) * k;
      S[i] = p[from + 7 + i]! + (p[to + 7 + i]! - p[from + 7 + i]!) * k;
    }
    slerpFlat(R, 0, p, from + 3, p, to + 3, k);
    composeMat4(out, T, R, S);
  }

  private find(poser: RigPoser, node: number, pose: AnimatorPose, n: number, into: number): void {
    poser.nodeMatrix(node, poseAhead(pose, n * STRIDE), M);
    decomposeMat4(M, T, R, S);
    this.places.set(T, into);
    this.places.set(R, into + 3);
    this.places.set(S, into + 7);
  }
}
