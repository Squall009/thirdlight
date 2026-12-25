/**
 * Regions of the world whose probes' light is stale, held against the probes a part a frame: a zone leaving a large
 * scene marks most of its hundred thousand probes, which looked through at once took a frame's time.
 *
 * Probes stand in groups of those made together, each with the box round it. The sweep goes round the groups and
 * holds each against every region that waits; one is done once the sweep has come round since it was marked. So a
 * region that comes while others wait costs no sweep of its own, and what comes in every frame ends all the same.
 *
 * Pure.
 */
import { PROBE_BRICK_SIDE } from './probe-bricks';

/** Probes of a group: a brick's worth. */
export const SWEEP_GROUP = PROBE_BRICK_SIDE ** 3;
/** Groups held against the regions in one step. */
const STEP_GROUPS = 64;

/** A box, both corners. */
export interface MarkedBox {
  readonly min: readonly number[];
  readonly max: readonly number[];
}

/** Boxes marked together (null: everything), and the sweep's count that brings it round to where they came. */
interface Marked {
  readonly boxes: readonly MarkedBox[] | null;
  until: number;
}

export class ProbeMarksSweep {
  private marks: Marked[] = [];
  /** Groups swept so far. */
  private swept = 0;
  private groups = 0;
  /** The box round each group: 6 numbers each. */
  private around: Float32Array = new Float32Array(0);
  /** Where the probes stand (3 numbers each). */
  private positions: Float32Array = new Float32Array(0);
  /** Scratch: the boxes a group lies in or across, six numbers each. */
  private readonly near: number[] = [];

  /** Some region's probes are not all marked yet. */
  get waiting(): boolean {
    return this.marks.length > 0;
  }

  /** Other probes stand there now: what is marked is held against all of them. */
  follow(positions: Float32Array, around: Float32Array): void {
    this.positions = positions;
    this.around = around;
    this.groups = around.length / 6;
    this.swept = 0;
    if (this.groups === 0) this.marks = [];
    for (const m of this.marks) m.until = this.groups;
  }

  /** The probes in one of the boxes are stale (null: all of them). */
  add(boxes: readonly MarkedBox[] | null): void {
    if (this.groups === 0 || boxes?.length === 0) return;
    // All of them: what was marked before is among them.
    if (boxes === null) this.marks = [];
    this.marks.push({ boxes, until: this.swept + this.groups });
  }

  /** What is marked is so already. */
  drop(): void {
    this.marks = [];
  }

  /** The next groups: `mark` hears each probe that is in a region. */
  step(mark: (probe: number) => void): void {
    for (let n = 0; n < STEP_GROUPS && this.marks.length > 0; n += 1) {
      this.group(this.swept % this.groups, mark);
      this.swept += 1;
      while (this.marks.length > 0 && this.marks[0]!.until <= this.swept) this.marks.shift();
    }
  }

  private group(g: number, mark: (probe: number) => void): void {
    const { around: A, positions: P, near } = this;
    const [x0, y0, z0, x1, y1, z1] = [A[g * 6]!, A[g * 6 + 1]!, A[g * 6 + 2]!, A[g * 6 + 3]!, A[g * 6 + 4]!, A[g * 6 + 5]!];
    let whole = false;
    near.length = 0;
    for (const { boxes } of this.marks) {
      if (boxes === null) {
        whole = true;
        break;
      }
      for (const { min, max } of boxes) {
        if (x0 > max[0]! || x1 < min[0]! || y0 > max[1]! || y1 < min[1]! || z0 > max[2]! || z1 < min[2]!) continue;
        whole = x0 >= min[0]! && x1 <= max[0]! && y0 >= min[1]! && y1 <= max[1]! && z0 >= min[2]! && z1 <= max[2]!;
        if (whole) break;
        near.push(min[0]!, min[1]!, min[2]!, max[0]!, max[1]!, max[2]!);
      }
      if (whole) break;
    }
    if (!whole && near.length === 0) return;
    const to = Math.min(P.length / 3, (g + 1) * SWEEP_GROUP);
    for (let i = g * SWEEP_GROUP; i < to; i += 1) {
      let inside = whole;
      const x = P[i * 3]!;
      const y = P[i * 3 + 1]!;
      const z = P[i * 3 + 2]!;
      for (let b = 0; b < near.length && !inside; b += 6) inside = x >= near[b]! && x <= near[b + 3]! && y >= near[b + 1]! && y <= near[b + 4]! && z >= near[b + 2]! && z <= near[b + 5]!;
      if (inside) mark(i);
    }
  }
}
