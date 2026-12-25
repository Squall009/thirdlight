/**
 * What three draws in one call of many draws (its environment map of a sky: 42 of them), made a few draws a frame.
 *
 * What makes it is run again from its start for each share of it, handed a stand-in for the renderer: every setting
 * goes through to the real one, but a draw is made only when it is this run's. Those of earlier runs are passed over,
 * and those past the share are left for the next. What the maker sets between its draws (its uniforms, its target's
 * level) is set on the way as ever, so each draw is the one it would have been, whatever frame it comes in. Nothing of
 * three's is changed, and a version that draws in another order or number still has all of it drawn.
 *
 * A draw that is more than a share by itself is made in squares of its target, a step each. One whose program is not
 * there yet has it made on the driver's own threads, beside the frames, and is drawn once it is.
 */
import type * as THREE from 'three';

import { buildingAhead } from './node-builds';
import { withOutputsAside, type OwnTargetRenderer } from './own-target-draw';

/** three's renderer as what it draws for is handed it. */
export interface DrawingRenderer extends OwnTargetRenderer {
  autoClear?: boolean;
  render(scene: THREE.Object3D, camera: THREE.Camera): void;
}

/** What one run may take: its steps' cost together at most (the first one's whatever it is), while there is time. */
export interface RunShare {
  /** The same for every run of one job: what a draw is cut into squares by. */
  readonly cost: number;
  readonly goesOn: () => boolean;
}

/** A run that makes none of its draws (what is made is set up and handed out all the same). */
const NOTHING: RunShare = { cost: Number.POSITIVE_INFINITY, goesOn: () => false };

export class DrawSlices {
  /** The stand-in: what draws is given this one for the renderer. */
  readonly renderer: DrawingRenderer;
  /** Steps of the job made in earlier runs. */
  private made = 0;
  /** The run: the step it is at, those it made and what they cost, and whether the rest is left. */
  private at = 0;
  private count = 0;
  private spent = 0;
  private stopped = false;
  private share: RunShare | null = null;
  /** The programs the next step waits for (null: none). */
  private programs: Promise<unknown> | null = null;

  /** @param costOf what a draw over the whole of `target`'s `level` costs (any unit, above 0). */
  constructor(
    private readonly real: DrawingRenderer,
    private readonly costOf: (target: THREE.RenderTarget, level: number) => number,
  ) {
    const render = (scene: THREE.Object3D, camera: THREE.Camera): void => this.draw(scene, camera);
    this.renderer = new Proxy(real, {
      get: (r, key) => {
        if (key === 'render') return render;
        const value: unknown = Reflect.get(r, key, r);
        return typeof value === 'function' ? (value as (...args: unknown[]) => unknown).bind(r) : value;
      },
      set: (r, key, value) => Reflect.set(r, key, value, r),
    });
  }

  /** The job is another one, or its draws are to be made again: the next run is its first. */
  restart(): void {
    this.made = 0;
    this.programs = null;
  }

  /** Whether the next step waits for its program. */
  get waits(): boolean {
    return this.programs !== null;
  }

  /** What `make` hands out, with none of its draws made. */
  dry<T>(make: () => T): T {
    let out: T;
    this.begin(NOTHING, () => (out = make()));
    return out!;
  }

  /** Go on with the job `make` does (null: all of it now, from its start). Whether it is done. */
  run(make: () => void, share: RunShare | null): boolean {
    if (share === null) this.restart();
    else if (this.waits) return false;
    this.begin(share, make);
    if (this.stopped) return false;
    this.restart();
    return true;
  }

  /** A step of the job: made now if it is this run's (`make` draws, or copies). */
  step(cost: number, make: () => void): void {
    const n = this.at;
    this.at += 1;
    if (n < this.made || this.stopped) return;
    const { share } = this;
    if (share === null) make();
    else {
      if (share === NOTHING || (this.count > 0 && (this.spent + cost > share.cost || !share.goesOn()))) {
        this.stopped = true;
        return;
      }
      const programs: Promise<void>[] = [];
      buildingAhead(make, programs);
      // Left out of its pass until its program is there: drawn then.
      if (programs.length > 0) {
        this.stopped = true;
        this.wait(programs);
        return;
      }
    }
    this.count += 1;
    this.spent += cost;
    this.made = n + 1;
  }

  private begin(share: RunShare | null, make: () => void): void {
    this.at = 0;
    this.count = 0;
    this.spent = 0;
    this.stopped = false;
    this.share = share;
    const { real } = this;
    const clears = real.autoClear;
    real.autoClear = true;
    try {
      withOutputsAside(real, make);
    } finally {
      real.autoClear = clears;
    }
  }

  private wait(programs: readonly Promise<void>[]): void {
    const all: Promise<unknown> = Promise.allSettled(programs);
    this.programs = all;
    void all.then(() => {
      if (this.programs === all) this.programs = null;
    });
  }

  private draw(scene: THREE.Object3D, camera: THREE.Camera): void {
    const target = this.real.getRenderTarget()!;
    const level = this.real.getActiveMipmapLevel?.() ?? 0;
    const cost = this.costOf(target, level);
    const side = target.width >> level;
    const { share } = this;
    let squares = 1;
    if (share !== null) while (cost / (squares * squares) > share.cost && squares < side) squares *= 2;
    if (squares === 1) return this.step(cost, () => this.real.render(scene, camera));
    const n = squares * squares;
    for (let i = 0; i < n; i += 1) {
      this.step(cost / n, () => this.square(target, level, side / squares, i % squares, Math.floor(i / squares), i === n - 1, () => this.real.render(scene, camera)));
    }
  }

  /** `draw` over one square of `target`'s `level`: the first clears it, the others leave what is drawn, and the last has three make the levels below it, where a draw does. */
  private square(target: THREE.RenderTarget, level: number, size: number, x: number, y: number, last: boolean, draw: () => void): void {
    const { real } = this;
    const { scissorTest, texture } = target;
    const { mipmapsAutoUpdate } = texture;
    const scissor = target.scissor.clone();
    target.scissorTest = true;
    // three takes a scissor's size over by the level, its place not.
    target.scissor.set(x * size, y * size, size << level, size << level);
    real.autoClear = x + y === 0;
    texture.mipmapsAutoUpdate = mipmapsAutoUpdate && last;
    try {
      draw();
    } finally {
      real.autoClear = true;
      texture.mipmapsAutoUpdate = mipmapsAutoUpdate;
      target.scissor.copy(scissor);
      target.scissorTest = scissorTest;
    }
  }
}
