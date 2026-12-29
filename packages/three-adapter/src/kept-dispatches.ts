/**
 * Compute passes about which nothing changes, handed to the graphics card again as they were.
 *
 * Before three runs a pass it goes over all its program reads, to send what was written since the last time. A pass
 * that only works on what already lies in the graphics card's buffers, by numbers that are set once, has nothing to
 * send after its first run, and being told so costs many times what recording it does: a town with sixty fires has
 * hundreds of such passes a frame. So each goes through three once, and from then on is recorded and nothing else is
 * done, for as long as it has as many threads (its program is told that number).
 *
 * Nothing else is looked at: that a pass never changes is for who runs it to know, and so is which buffers it reads were
 * written meanwhile. Those are sent here.
 */
import type * as THREE from 'three/webgpu';

import type { N } from './effects-tsl';

/** What is used of three's renderer: its managers and its backend have no public way in. */
interface RendererParts {
  compute(passes: readonly N[]): unknown;
  readonly backend?: {
    readonly isWebGPUBackend?: boolean;
    get(of: object): { readonly buffer?: unknown };
    updateAttribute(attribute: object): void;
    updateTimeStampUID(group: object): void;
    beginCompute(group: object): void;
    compute(group: object, pass: object, bindings: unknown, pipeline: unknown): void;
    finishCompute(group: object): void;
  };
  readonly _pipelines?: { has(pass: object): boolean; getForCompute(pass: object, bindings: unknown): unknown };
  readonly _bindings?: { getForCompute(pass: object): unknown };
}

interface Ran {
  readonly bindings: unknown;
  readonly pipeline: unknown;
  /** The threads it ran over. */
  readonly count: unknown;
}

/** What is run in one go. In each list what reads what another writes comes after it. */
export interface Dispatches {
  /** First: those three looks at each time. */
  readonly passes?: readonly N[];
  /** Then those about which nothing changes but how many threads they have; two of which one reads what the other writes are new, or have another number of threads, together. */
  readonly fixed?: Iterable<N>;
  /** Then these, about which nothing changes either: each may read what the one before it writes, whatever is new of them. */
  readonly chain?: readonly N[];
  /** Buffers written here since they were run, which go up before all of them (the ranges asked for alone, where some are). */
  readonly written?: readonly THREE.BufferAttribute[];
}

/** The passes of one renderer that ran before. */
export class KeptDispatches {
  private ran = new WeakMap<object, Ran>();
  private renderer: object | null = null;
  /** What three keeps its encoder by, and what its passes are timed as. */
  private readonly group: N[] = [];

  run(renderer: object, { passes = NONE, fixed = NONE, chain = NONE, written = NO_BUFFERS }: Dispatches): void {
    if (this.renderer !== renderer) {
      this.renderer = renderer;
      this.ran = new WeakMap();
    }
    const { group } = this;
    const { backend } = renderer as RendererParts;
    const before: N[] = [];
    group.length = 0;
    for (const pass of fixed) (this.asBefore(pass) ? group : before).push(pass);
    // (What is new runs ahead of what is not.)
    (chain.every((pass) => this.asBefore(pass)) ? group : before).push(...chain);
    for (const buffer of written) {
      // (One no pass has read yet is made as it is by three, before the first that does.)
      if (backend?.isWebGPUBackend === true && backend.get(buffer).buffer !== undefined) backend.updateAttribute(buffer);
      else buffer.needsUpdate = true;
    }
    if (group.length === 0 || backend === undefined) {
      this.throughThree(renderer, [...passes, ...before], before);
      return;
    }
    this.throughThree(renderer, [...passes, ...before], before);
    backend.updateTimeStampUID(group);
    backend.beginCompute(group);
    for (let i = 0; i < group.length; i += 1) {
      const pass = group[i]!;
      const { bindings, pipeline } = this.ran.get(pass)!;
      backend.compute(group, pass, bindings, pipeline);
    }
    backend.finishCompute(group);
  }

  /** Something they bind is another one now: each goes through three once more. */
  forget(): void {
    this.ran = new WeakMap();
  }

  /** Whether `pass` ran before, over as many threads. */
  private asBefore(pass: N): boolean {
    const ran = this.ran.get(pass);
    return ran !== undefined && ran.count === pass.count;
  }

  /** Have three run `asked`; about `fixed` of them nothing changes from then on. */
  private throughThree(renderer: object, asked: readonly N[], fixed: readonly N[]): void {
    if (asked.length === 0) return;
    const r = renderer as RendererParts;
    void r.compute(asked);
    const { backend, _pipelines: pipelines, _bindings: bindings } = r;
    if (backend?.isWebGPUBackend !== true || pipelines === undefined || bindings === undefined) return;
    for (const pass of fixed) {
      if (!pipelines.has(pass)) continue;
      const bound = bindings.getForCompute(pass);
      this.ran.set(pass, { bindings: bound, pipeline: pipelines.getForCompute(pass, bound), count: pass.count });
    }
  }
}

const NONE: readonly N[] = [];
const NO_BUFFERS: readonly THREE.BufferAttribute[] = [];
