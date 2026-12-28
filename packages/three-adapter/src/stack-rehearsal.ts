/**
 * What a picture stack's own passes draw with, made before the stack draws.
 *
 * Three builds a full-screen pass's program in the frame that first draws it, and a stack has twenty of them and more:
 * the frame that took a new one stood for all of theirs. Here the stack goes through its frame without drawing, beside
 * the frames another stack draws: every pass runs with nothing of it sent to the GPU, and what it lacks is made on the
 * way, as much of it at a time as a frame has room for. A pass whose program is not there yet hides the passes that
 * draw its inputs, so it takes a few frames until nothing is left to make.
 *
 * Before the first picture there are no frames to go beside: there the stack goes through its own once, for all of it,
 * ahead of the scene's programs. The driver takes longest for some of these (a fog's or a reflection's march is a
 * hundred times a wall's program), and it makes them while the scene's are built.
 */
import type * as THREE from 'three';

import { buildingAhead, drawProgram } from './node-builds';
import { putBackOnThrow } from './own-target-draw';

let running = false;

/** Whether a stack goes through its frame without drawing it now: what a pass does once, or counts, is not done yet. */
export function inRehearsal(): boolean {
  return running;
}

/** The steps of three's backend that reach the GPU while a frame is drawn. */
const GPU_STEPS = ['beginRender', 'finishRender', 'draw', 'clear', 'beginCompute', 'compute', 'finishCompute', 'copyTextureToTexture', 'copyFramebufferToTexture'] as const;

type RenderObjectFn = (object: THREE.Object3D, scene: THREE.Object3D, camera: THREE.Camera, geometry: unknown, material: THREE.Material, group: unknown, lightsNode: unknown, clippingContext?: unknown, passId?: unknown) => void;

interface RendererLike {
  renderObject: RenderObjectFn;
  readonly backend: Record<string, unknown>;
}

/**
 * Runs `frame`, a stack's own, without drawing it, and makes the programs its passes lack until `ms` are spent (one at
 * least). The driver makes their pipelines on its own threads: each is there once its promise in `pipelines` settles.
 * Whether none was left out.
 */
export function rehearse(renderer: object, frame: () => void, ms: number, pipelines: Promise<void>[], now: () => number = () => performance.now()): boolean {
  const r = renderer as RendererLike;
  const draws = r.renderObject;
  const steps = new Map<string, { readonly fn: unknown; readonly own: boolean }>();
  const from = now();
  let made = false;
  let left = false;
  r.renderObject = function renderObjectRehearsed(this: object, object, scene, camera, geometry, material, group, lightsNode, clippingContext, passId) {
    const program = drawProgram(this, { object, scene, camera, lightsNode, clippingContext, passId }, material);
    if (program !== null && !program.built) {
      if (made && now() - from >= ms) {
        left = true;
        return;
      }
      made = true;
    }
    draws.call(this, object, scene, camera, geometry, material, group, lightsNode, clippingContext, passId);
  };
  for (const step of GPU_STEPS) {
    if (typeof r.backend[step] !== 'function') continue;
    steps.set(step, { fn: r.backend[step], own: Object.hasOwn(r.backend, step) });
    r.backend[step] = () => undefined;
  }
  running = true;
  try {
    buildingAhead(frame, pipelines);
  } finally {
    running = false;
    r.renderObject = draws;
    for (const [step, { fn, own }] of steps) {
      if (own) r.backend[step] = fn;
      else delete r.backend[step];
    }
  }
  return !left;
}

/** The programs of a stack's own passes, made before it draws. */
export class OwnPrograms {
  /** None is left to make: the driver may still be at the pipelines of some. */
  made = false;
  private there = false;
  private readonly pipelines: Promise<void>[] = [];

  /** @param frame the stack's frame of `scene` as it draws it. */
  constructor(
    private readonly renderer: Parameters<typeof putBackOnThrow>[0],
    private readonly scene: THREE.Scene,
    private readonly frame: () => void,
  ) {}

  /** Go on for `ms`. Whether all of them are there. */
  make(ms: number): boolean {
    if (this.made) return this.there;
    try {
      this.made = putBackOnThrow(this.renderer, this.scene, () => rehearse(this.renderer, this.frame, ms, this.pipelines));
    } catch {
      // The first frame through the stack makes what is left, and says what is wrong with it.
      return (this.made = this.there = true);
    }
    if (this.made) void Promise.allSettled(this.pipelines).then(() => (this.there = true));
    return false;
  }

  /** Make all of them now, where no frame is waited for. What the driver has yet to make for them: each settles once it is there. */
  makeAll(): readonly Promise<void>[] {
    if (!this.there) this.make(Infinity);
    return this.there ? [] : this.pipelines;
  }

  /** The stack drew a frame, which made what was lacking. */
  drew(): void {
    this.made = this.there = true;
  }
}
