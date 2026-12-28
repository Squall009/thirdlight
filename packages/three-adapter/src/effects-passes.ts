/**
 * The compute passes of effects started in play, built off the frame.
 *
 * A pass a frame runs first is compiled there and then, in the process that draws the page, and every frame waits for
 * that (70-100 ms, though the page itself did next to nothing). So while frames are drawn a play's passes are built one
 * at a time in what those leave (build-pacer.ts), and the play starts once it has them: a moment late the first time an
 * effect is seen, never at the cost of the picture. A sorted system has twenty passes and more.
 *
 * Before the first picture nobody sees a frame, but every program of the start is made then, and a pass made there and
 * then keeps all of them waiting. What plays then (`opening`) has all it lacks asked for at once, for the device to make
 * beside the others on its own threads, and the picture waits for it.
 *
 * Plays of one effect share the passes of their batch, and three says a pass is compiled as soon as anyone has begun
 * to: a second compile of it ends at once, and running it then fails, its pipeline not being there. So what is being
 * built is kept here by pass, and every play that has the pass waits for that build.
 */
import type * as THREE from 'three/webgpu';

import { buildPacerOf } from './build-pacer';
import { compilePass, refusedPass, type ComputePass as Pass } from './compute-passes';

/** What is built for: a play, held back (`building`) until its passes have programs, and given up on once `gone`. */
export interface PassesFor {
  readonly gpu: { passes(): Pass[] } | null;
  building: boolean;
  gone?: true;
}

export class EffectPassBuilds {
  /** Passes whose program is there (plays of one effect share most of theirs). */
  private readonly built = new WeakSet<object>();
  /** Passes being built, each until its program is there or was refused. */
  private readonly underway = new Map<object, Promise<void>>();
  /** The first picture is still to come, and waits for the plays that {@link holds} finds without a program. */
  opening = false;

  /**
   * Build what `play` lacks; nothing while no frame is drawn (its first step does, or {@link holds} before the first
   * picture), unless the play is made `ahead`: nobody waits for that one, and a program made at once stops every other
   * the device makes.
   */
  begin(play: PassesFor, renderer: THREE.WebGPURenderer | null, ahead = false): void {
    if (renderer === null || play.gpu === null) return;
    if (ahead || buildPacerOf(renderer).live) this.build(play, play.gpu.passes(), renderer);
    else this.holds(play, renderer);
  }

  /**
   * Whether `play` has to wait this frame. One that began while no frame was drawn is not `building`, yet another play
   * may since have begun to build a pass of its batch it has not run (a sort, while it was out of view).
   */
  holds(play: PassesFor, renderer: THREE.WebGPURenderer): boolean {
    if (play.building || play.gpu === null || (!this.opening && this.underway.size === 0)) return play.building;
    const passes = play.gpu.passes();
    if (this.opening || passes.some((p) => this.underway.has(p))) this.build(play, passes, renderer);
    return play.building;
  }

  private build(play: PassesFor, has: readonly Pass[], renderer: THREE.WebGPURenderer): void {
    const passes = has.filter((p) => !this.built.has(p));
    if (passes.length === 0) return;
    play.building = true;
    const pacer = buildPacerOf(renderer);
    const each = async (): Promise<void> => {
      for (const pass of passes) {
        // Another play's build of it takes this one's place, begun before or while this one waited for its turn.
        if (!this.built.has(pass) && !this.underway.has(pass)) await pacer.turn();
        if (play.gone) return;
        if (!this.built.has(pass)) await (this.underway.get(pass) ?? this.compile(pass, renderer));
      }
    };
    const all: Promise<unknown> = this.opening ? Promise.allSettled(passes.map((p) => this.underway.get(p) ?? this.compile(p, renderer))) : each();
    // One that cannot be built says why at its first step.
    void all.catch(() => undefined).then(() => void (play.building = false));
  }

  private compile(pass: Pass, renderer: THREE.WebGPURenderer): Promise<void> {
    const job = compilePass(renderer, pass)
      .then(() => {
        // three keeps a refused pipeline and would run the pass with none: let go, the step that runs it builds it again.
        if (refusedPass(renderer, pass)) pass.dispose();
        else this.built.add(pass);
      })
      .finally(() => void this.underway.delete(pass));
    this.underway.set(pass, job);
    return job;
  }
}
