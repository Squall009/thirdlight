/**
 * The compute passes of effects started in play, built off the frame.
 *
 * A pass a frame runs first is compiled there and then, in the process that draws the page, and every frame waits for
 * that (70-100 ms, though the page itself did next to nothing). So while frames are drawn a play's passes are built one
 * at a time in what those leave (build-pacer.ts), and the play starts once it has them: a moment late the first time an
 * effect is seen, never at the cost of the picture. A sorted system has twenty passes and more.
 */
import type * as THREE from 'three/webgpu';

import { buildPacerOf } from './build-pacer';

type Pass = Parameters<THREE.WebGPURenderer['compileComputeAsync']>[0] & object;

/** What is built for: a play, held back (`building`) until its passes have programs, and given up on once `gone`. */
export interface PassesFor {
  readonly gpu: { passes(): Pass[] } | null;
  building: boolean;
  gone?: true;
}

export class EffectPassBuilds {
  /** Passes whose program is there (plays of one effect share most of theirs). */
  private readonly built = new WeakSet<object>();

  /** Build what `play` lacks; nothing while no frame is drawn (its first step does, and no picture waits). */
  begin(play: PassesFor, renderer: THREE.WebGPURenderer | null): void {
    if (renderer === null || play.gpu === null) return;
    const pacer = buildPacerOf(renderer);
    if (!pacer.live) return;
    const passes = play.gpu.passes().filter((p) => !this.built.has(p));
    if (passes.length === 0) return;
    play.building = true;
    const all = async (): Promise<void> => {
      for (const pass of passes) {
        await pacer.turn();
        if (play.gone) return;
        await renderer.compileComputeAsync(pass);
        this.built.add(pass);
      }
    };
    // One that cannot be built says why at its first step.
    void all().catch(() => undefined).then(() => void (play.building = false));
  }
}
