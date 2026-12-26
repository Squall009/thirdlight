/**
 * Where somebody stands who can be bumped into, as a shape on the ground:
 * read from their object's transform, turned the way their model faces, and
 * taken along by what they ride on (the objects they are a child of: a lift, a
 * cart).
 *
 * The shape is the world's; the object's transform is in its parent's frame
 * (`outward` and `inward` are the ways between the two).
 */
import type { CharacterBodySettings } from '@thirdlight/project-model';

import { rotateInto } from './geometry3';
import { ParentFrame, through } from './parent-frame';
import { planShape, type PlanShape } from './plan-shapes';
import type { TransformState } from './types-simulation';

/** What is asked of the running game (read when used). */
export interface StanceWorld {
  readonly dt: number;
  /** The step's number in the run. */
  step(): number;
  curr(): ReadonlyMap<string, TransformState>;
  parentOf(id: string): string | null | undefined;
  /** rad about +Y: the way an object's model faces, when it is one that turns to where it goes (null: as its object is turned). */
  facing(id: string): number | null;
}

const IDENTITY: readonly number[] = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1];
/** An axis of an object this short along the ground points straight up or down (it is 1 long). */
const UPRIGHT = 1e-6;
const vec: number[] = [0, 0, 0];
const was: number[] = [0, 0, 0];

export class PlanStance {
  readonly shape: PlanShape = planShape();
  /** Where the feet are from the object's origin, in the object's own frame. */
  readonly feet: readonly [number, number, number];
  /** m/s, world: how what they ride on moves them in this step. */
  readonly ride = { x: 0, y: 0, z: 0 };
  /** How much of that the shape has made (0–1). */
  rode = 1;
  /** The step the ride is about. */
  private rideOf = -1;
  private frame: ParentFrame | null = null;
  /** The object's transform and the way its model faced when it was looked at last. */
  private readonly seen: number[] = [];
  private seenYaw: number | null = null;

  constructor(private readonly id: string, private readonly settings: CharacterBodySettings) {
    const { offset, height } = settings;
    this.feet = [offset[0], offset[1] - height / 2, offset[2]];
  }

  /** The rotation in the world of what they are a child of (null: they have no parent). */
  get upright(): readonly number[] | null {
    return this.frame?.rotation ?? null;
  }

  /** `out` := a way in the object's transform's frame, in the world. */
  outward(out: number[], x: number, y: number, z: number): void {
    through(out, this.frame?.world ?? IDENTITY, x, y, z, 0);
  }

  /** `out` := a way in the world, in the object's transform's frame. */
  inward(out: number[], x: number, y: number, z: number): void {
    through(out, this.frame?.inverse ?? IDENTITY, x, y, z, 0);
  }

  // ---- looking ------------------------------------------------------------------------------

  /**
   * The shape stands where the object is now (`t`: its transform; `put`: it
   * was put there, its ride did not take it). False when nothing changed since
   * the last look.
   */
  look(w: StanceWorld, t: TransformState, put: boolean): boolean {
    this.rode = 1;
    if (this.rideOf !== w.step()) this.noRide(w.step());
    const yaw = w.facing(this.id);
    if (this.frame !== null) this.along(w, this.frame, t);
    else if (this.asSeen(t, yaw) && !put) return false;
    else this.frame = ParentFrame.of(this.id, w.curr(), w.parentOf);
    if (put) this.noRide(w.step());
    this.stand(t);
    this.heading(t, yaw);
    return true;
  }

  private noRide(step: number): void {
    this.rideOf = step;
    this.ride.x = this.ride.y = this.ride.z = 0;
  }

  /** Whether the object is as it was at the last look (kept is how it is now). */
  private asSeen(t: TransformState, yaw: number | null): boolean {
    const { seen } = this;
    let same = seen.length > 0 && yaw === this.seenYaw;
    let i = 0;
    for (const part of [t.position, t.rotation, t.scale]) {
      for (let k = 0; k < part.length; k += 1, i += 1) {
        if (seen[i] !== part[k]) same = false;
        seen[i] = part[k]!;
      }
    }
    this.seenYaw = yaw;
    return same;
  }

  /** What they are a child of may have moved since the last look, and taken them along. */
  private along(w: StanceWorld, f: ParentFrame, t: TransformState): void {
    if (!f.follow(w.curr(), w.parentOf)) return;
    const [x, y, z] = [t.position[0]!, t.position[1]!, t.position[2]!];
    through(vec, f.world, x, y, z, 1);
    through(was, f.before, x, y, z, 1);
    this.ride.x += (vec[0]! - was[0]!) / w.dt;
    this.ride.y += (vec[1]! - was[1]!) / w.dt;
    this.ride.z += (vec[2]! - was[2]!) / w.dt;
  }

  private stand(t: TransformState): void {
    const { shape: s, settings, feet, frame } = this;
    const [p, r, k] = [t.position, t.rotation, t.scale];
    rotateInto(vec, r[0]!, r[1]!, r[2]!, r[3]!, feet[0] * k[0]!, feet[1] * k[1]!, feet[2] * k[2]!);
    let wide = Math.max(Math.abs(k[0]!), Math.abs(k[2]!));
    let tall = Math.abs(k[1]!);
    const m = frame?.world ?? IDENTITY;
    through(vec, m, p[0]! + vec[0]!, p[1]! + vec[1]!, p[2]! + vec[2]!, 1);
    wide *= Math.hypot(m[0]!, m[1]!, m[2]!);
    tall *= Math.hypot(m[4]!, m[5]!, m[6]!);
    s.x = vec[0]!;
    s.z = vec[2]!;
    s.low = vec[1]!;
    s.high = s.low + settings.height * tall;
    s.radius = settings.radius * wide;
    s.half = Math.max(0, (settings.length * wide) / 2 - s.radius);
  }

  /** The way they stand: the object's +Z along the ground, or the way its model turned to (`yaw`). */
  private heading(t: TransformState, yaw: number | null): void {
    const { shape: s } = this;
    if (yaw !== null) {
      s.ax = Math.sin(yaw);
      s.az = Math.cos(yaw);
      return;
    }
    this.axis(vec, t.rotation, 0, 1);
    // One whose +Z points straight up or down (they lie, or their model was made with Z up) stands the way they did before they were tipped over.
    if (Math.hypot(vec[0]!, vec[2]!) < UPRIGHT) this.axis(vec, t.rotation, vec[1]! > 0 ? -1 : 1, 0);
    const level = Math.hypot(vec[0]!, vec[2]!);
    if (level < UPRIGHT) return;
    s.ax = vec[0]! / level;
    s.az = vec[2]! / level;
  }

  /** `out` := a way in the object's own axes (none of it along X), in the world. */
  private axis(out: number[], r: readonly number[], y: number, z: number): void {
    rotateInto(out, r[0]!, r[1]!, r[2]!, r[3]!, 0, y, z);
    this.outward(out, out[0]!, out[1]!, out[2]!);
  }

  // ---- moving the shape ----------------------------------------------------------------------

  /** The shape is (x, y, z) metres on. */
  move(x: number, y: number, z: number): void {
    const { shape: s } = this;
    s.x += x;
    s.z += z;
    s.low += y;
    s.high += y;
  }

  /**
   * How much of what the ride did in this step the shape has made (1: all of
   * it, as after a look). A player's move is set against it piece by piece:
   * a lift has moved when a step begins, the player on it moves with it only
   * then, and so do the lift's colliders in the physics world.
   */
  rides(share: number, dt: number): void {
    this.carried((share - this.rode) * dt);
    this.rode = share;
  }

  /** The shape goes along with the ride for `time` s (negative: back). */
  carried(time: number): void {
    const { x, y, z } = this.ride;
    if (time !== 0 && (x !== 0 || y !== 0 || z !== 0)) this.move(x * time, y * time, z * time);
  }
}
