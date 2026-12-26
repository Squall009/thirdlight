/**
 * An animator on its own, as the editor previews one: no object moves it, so
 * its matching states are told of one that goes straight ahead, as fast as
 * the `speed` parameter says (the one a player's controller feeds with its
 * speed over the ground), or at a walk in a controller without it. The pose
 * is about that object: the figure starts, walks, runs and stops on the spot.
 */
import { animatorMatches } from '@thirdlight/project-model';
import { mat4 } from '@thirdlight/shared';

import { AnimatorMachine, type AnimatorControllerLike, type AnimatorMatchLike, type AnimatorPose } from './animator';
import { MatchedBody } from './matched-body';
import { MotionFrames } from './motion-frames';
import type { RigPoser } from './rig-pose';

/** The pace without a `speed` parameter (m/s), and how fast the object changes it (m/s²): a person's. */
const WALK = 1.5;
const ACCELERATION = 5;
const STILL: readonly [number, number, number] = [0, 0, 0];

export class AnimatorOnTheSpot {
  readonly machine: AnimatorMachine;
  /** Why a matching state shows its first clip only (null: none does). */
  problem: string | null = null;
  private readonly body: MatchedBody | null;
  /** How far the object has gone, and how fast it goes. */
  private z = 0;
  private speed = 0;

  /** `rig`: the model's, with the clips its matching states play from (null: not read; those states then show their first clip). */
  constructor(controller: AnimatorControllerLike, rig: RigPoser | null) {
    const world = mat4();
    this.body = animatorMatches(controller)
      ? new MatchedBody({
          rig: () => rig,
          framesOf: (r, motion) => this.framesOf(r, motion),
          worldMatrix: (out) => {
            world[14] = this.z;
            out.set(world);
            return true;
          },
          phase: 0,
        })
      : null;
    this.machine = new AnimatorMachine(controller, {}, 0, null, this.body);
  }

  private framesOf(rig: RigPoser, motion: AnimatorMatchLike): MotionFrames | null {
    const frames = MotionFrames.of(rig, motion);
    if (typeof frames !== 'string') return frames;
    this.problem = frames;
    return null;
  }

  /** `dt` seconds on. */
  step(dt: number): void {
    const { machine, body } = this;
    if (body !== null && dt > 0) {
      const asked = machine.get('speed');
      const to = typeof asked === 'number' ? Math.max(0, asked) : WALK;
      const change = ACCELERATION * dt;
      this.speed += Math.min(change, Math.max(-change, to - this.speed));
      this.z += this.speed * dt;
      body.move(machine.matches(), { vx: 0, vz: this.speed, toX: 0, toZ: to, acceleration: ACCELERATION, deceleration: ACCELERATION, turn: 0, turnSpeed: 0 }, STILL, dt);
    }
    machine.step(dt);
    if (dt > 0) body?.place(machine.pose(), machine.matches(), dt);
  }

  pose(): AnimatorPose {
    const pose = this.machine.pose();
    return this.body === null ? pose : this.body.posed(pose, this.machine.matches());
  }
}
