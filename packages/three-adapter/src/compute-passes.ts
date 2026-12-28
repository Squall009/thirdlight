/**
 * Compute passes written in nodes, their programs built off the frame.
 *
 * A pass that runs before it has one is compiled there and then, in the process that draws the page: every frame waits
 * for that, and so does every other program asked for meanwhile, before the first picture as well (one large pass held
 * up all of a start's). A pass is built ahead instead, in what the frames leave where some are drawn (build-pacer.ts),
 * and runs from the frame that finds it built; whoever runs it keeps its state and what it owes until then.
 */
import type * as THREE from 'three/webgpu';
import * as TSLTyped from 'three/tsl';
import { grownCapacity } from '@thirdlight/shared';

import { buildPacerOf } from './build-pacer';
import { releaseStorage } from './dispose';
import type { N } from './effects-tsl';

const TSL: N = TSLTyped;

/** A pass three can compile, let go when nobody runs it any more. */
export type ComputePass = Parameters<THREE.WebGPURenderer['compileComputeAsync']>[0] & { dispose(): void };

/** three's record of a pass's pipeline, empty where the GPU refused it (three logs why and tells the compile's caller nothing). */
interface PipelinesLike {
  _pipelines?: { has(pass: object): boolean; get(pass: object): { pipeline?: object } };
  backend?: { get(pipeline: object): { pipeline?: object } };
}

type PassCompiler = Pick<THREE.WebGPURenderer, 'compileComputeAsync'> & { _nodes?: { getForCompute?(pass: object): unknown } };

/**
 * Have the device make `pass`'s program beside everything else. three writes a pass's text a few ms at a time and lets a
 * frame go by after each; while none is drawn (a start: its frames are held, and long) it is written in one piece
 * instead, among the others asked for (`BuildPacer.unseen`), and the device has it as soon as it is written.
 */
export async function compilePass(renderer: PassCompiler, pass: ComputePass): Promise<void> {
  const pacer = buildPacerOf(renderer);
  if (!pacer.live) await pacer.unseen(() => void renderer._nodes?.getForCompute?.(pass));
  await renderer.compileComputeAsync(pass);
}

/** Whether the GPU refused `pass`: three keeps the empty record and would run the pass with no pipeline. */
export function refusedPass(renderer: object, pass: object): boolean {
  const { _pipelines: pipelines, backend } = renderer as PipelinesLike;
  const record = pipelines?.has(pass) === true ? pipelines.get(pass).pipeline : undefined;
  return record !== undefined && backend !== undefined && backend.get(record).pipeline === undefined;
}

/** Passes asked for: ready to run, or being built (`gone`: nobody wants it any more, let go once the build is over). */
const states = new WeakMap<object, 'ready' | 'building' | 'gone'>();

/** Whether `pass` can run in this frame; if not its build is under way. */
export function passReady(renderer: object, pass: ComputePass): boolean {
  const state = states.get(pass);
  if (state !== undefined) return state === 'ready';
  const r = renderer as Partial<PassCompiler>;
  if (r.compileComputeAsync === undefined) {
    states.set(pass, 'ready');
    return true;
  }
  states.set(pass, 'building');
  void buildPacerOf(renderer)
    .turn()
    .then(() => (states.get(pass) === 'gone' ? undefined : compilePass(r as PassCompiler, pass)))
    // One that cannot be built says why at its first run, which builds it again.
    .catch(() => undefined)
    .then(() => {
      const wanted = states.get(pass) !== 'gone';
      if (!wanted || refusedPass(renderer, pass)) pass.dispose();
      if (wanted) states.set(pass, 'ready');
    });
  return false;
}

/** Whether all of `passes` can run in this frame; if not the builds of those that lack their program are under way, side by side. */
export function passesReady(renderer: object, passes: readonly ComputePass[]): boolean {
  let all = true;
  for (const p of passes) if (!passReady(renderer, p)) all = false;
  return all;
}

/** Let `pass` go: now, or once its build is over. */
export function dropPass(pass: ComputePass | null): void {
  if (pass === null) return;
  const building = states.get(pass) === 'building';
  states.set(pass, 'gone');
  if (!building) pass.dispose();
}

/** A pass and the storage it reads (vec4s), with room for `capacity` items. */
interface Sized {
  readonly pass: ComputePass;
  readonly storage: N;
  readonly capacity: number;
}

/**
 * A pass over a list that grows. Where the list outgrows the storage a larger one is made, with its pass; the pass
 * there is runs on, with the items it has room for, until the larger one is built.
 */
export class GrowingPass {
  private now: Sized | null = null;
  private next: Sized | null = null;
  private renderer: object | null = null;

  /** `floats` an item, room for `start` of them at first; `make` writes the pass that reads a storage. */
  constructor(
    private readonly floats: number,
    private readonly start: number,
    private readonly make: (storage: N) => ComputePass,
  ) {}

  /** The pass as it runs now (null: none was built yet). */
  get pass(): ComputePass | null {
    return this.now?.pass ?? null;
  }

  /** GPU bytes of the storage. */
  get bytes(): number {
    return ((this.now?.capacity ?? 0) + (this.next?.capacity ?? 0)) * this.floats * 4;
  }

  /** What runs in this frame for a list of `count` items (null: its program is still being built). */
  fit(renderer: object, count: number): Sized | null {
    this.renderer = renderer;
    const most = this.next ?? this.now;
    if (most === null || count > most.capacity) {
      this.drop(this.next);
      const capacity = grownCapacity(most?.capacity ?? 0, Math.max(count, 1), this.start);
      const storage = TSL.instancedArray(new Float32Array(capacity * this.floats), 'vec4');
      this.next = { pass: this.make(storage), storage, capacity };
    }
    if (this.next !== null && passReady(renderer, this.next.pass)) {
      this.drop(this.now);
      this.now = this.next;
      this.next = null;
    }
    return this.now;
  }

  dispose(): void {
    this.drop(this.now);
    this.drop(this.next);
    this.now = this.next = null;
  }

  private drop(s: Sized | null): void {
    if (s === null) return;
    dropPass(s.pass);
    releaseStorage(this.renderer, [s.storage.value]);
  }
}
