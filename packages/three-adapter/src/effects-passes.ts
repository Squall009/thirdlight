/**
 * The compute passes of effects started in play, built off the frame.
 *
 * A pass a frame runs first is compiled there and then, in the process that draws the page, and every frame waits for
 * that (70-100 ms, though the page itself did next to nothing). So while frames are drawn a play's passes are built one
 * at a time in what those leave (build-pacer.ts), and the play starts once it has them: a moment late the first time an
 * effect is seen, never at the cost of the picture. A sorted system has twenty passes and more.
 *
 * Plays of one effect share the passes of their batch, and three says a pass is compiled as soon as anyone has begun
 * to: a second compile of it ends at once, and running it then fails, its pipeline not being there. So what is being
 * built is kept here by pass, and every play that has the pass waits for that build.
 */
import type * as THREE from 'three/webgpu';

import { buildPacerOf } from './build-pacer';

type Pass = Parameters<THREE.WebGPURenderer['compileComputeAsync']>[0] & { dispose(): void };

/** What is built for: a play, held back (`building`) until its passes have programs, and given up on once `gone`. */
export interface PassesFor {
  readonly gpu: { passes(): Pass[] } | null;
  building: boolean;
  gone?: true;
}

/** three's record of a pass's pipeline, empty where the GPU refused it (three logs why and tells the compile's caller nothing). */
interface PipelinesLike {
  _pipelines?: { has(pass: object): boolean; get(pass: object): { pipeline?: object } };
  backend?: { get(pipeline: object): { pipeline?: object } };
}

function refused(renderer: THREE.WebGPURenderer, pass: Pass): boolean {
  const { _pipelines: pipelines, backend } = renderer as unknown as PipelinesLike;
  const record = pipelines?.has(pass) === true ? pipelines.get(pass).pipeline : undefined;
  return record !== undefined && backend !== undefined && backend.get(record).pipeline === undefined;
}

export class EffectPassBuilds {
  /** Passes whose program is there (plays of one effect share most of theirs). */
  private readonly built = new WeakSet<object>();
  /** Passes being built, each until its program is there or was refused. */
  private readonly underway = new Map<object, Promise<void>>();

  /** Build what `play` lacks; nothing while no frame is drawn (its first step does, and no picture waits). */
  begin(play: PassesFor, renderer: THREE.WebGPURenderer | null): void {
    if (renderer === null || play.gpu === null) return;
    if (buildPacerOf(renderer).live) this.build(play, play.gpu.passes(), renderer);
    else this.holds(play, renderer);
  }

  /**
   * Whether `play` has to wait this frame. One that began while no frame was drawn is not `building`, yet another play
   * may since have begun to build a pass of its batch it has not run (a sort, while it was out of view).
   */
  holds(play: PassesFor, renderer: THREE.WebGPURenderer): boolean {
    if (play.building || this.underway.size === 0 || play.gpu === null) return play.building;
    const passes = play.gpu.passes();
    if (passes.some((p) => this.underway.has(p))) this.build(play, passes, renderer);
    return play.building;
  }

  private build(play: PassesFor, all: readonly Pass[], renderer: THREE.WebGPURenderer): void {
    const passes = all.filter((p) => !this.built.has(p));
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
    // One that cannot be built says why at its first step.
    void each().catch(() => undefined).then(() => void (play.building = false));
  }

  private compile(pass: Pass, renderer: THREE.WebGPURenderer): Promise<void> {
    const job = renderer
      .compileComputeAsync(pass)
      .then(() => {
        // three keeps a refused pipeline and would run the pass with none: let go, the step that runs it builds it again.
        if (refused(renderer, pass)) pass.dispose();
        else this.built.add(pass);
      })
      .finally(() => void this.underway.delete(pass));
    this.underway.set(pass, job);
    return job;
  }
}
