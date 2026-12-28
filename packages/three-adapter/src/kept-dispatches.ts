/**
 * Compute passes about which nothing changes, handed to the graphics card again as they were.
 *
 * Before three runs a pass it goes over all its program reads, to send what was written since the last time. A pass
 * that only works on what already lies in the graphics card's buffers, by numbers that are set once, has nothing to
 * send after its first run, and being told so costs many times what recording it does: a town with sixty fires has
 * hundreds of such passes a frame. So each goes through three once, and from then on is recorded and nothing else is
 * done, for as long as it has as many threads (its program is told that number).
 *
 * Nothing else is looked at: that a pass never changes is for who runs it to know.
 */
import type { N } from './effects-tsl';

/** What is used of three's renderer: its managers and its backend have no public way in. */
interface RendererParts {
  compute(passes: readonly N[]): unknown;
  readonly backend?: {
    readonly isWebGPUBackend?: boolean;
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

/** The passes of one renderer that ran before. */
export class KeptDispatches {
  private ran = new WeakMap<object, Ran>();
  private renderer: object | null = null;
  /** What three keeps its encoder by, and what its passes are timed as. */
  private readonly group: N[] = [];

  /**
   * Run `passes`, which three looks at each time; after them `fixed`, about which nothing changes but how many threads
   * they have; and after those `last`, of the same kind. In each list what reads what another writes comes after it,
   * and two of `fixed` of which that is so are new, or have another number of threads, together.
   */
  run(renderer: object, passes: readonly N[], fixed: Iterable<N>, last: Iterable<N> = NONE): void {
    if (this.renderer !== renderer) {
      this.renderer = renderer;
      this.ran = new WeakMap();
    }
    const { group } = this;
    const { backend } = renderer as RendererParts;
    const before: N[] = [];
    const after: N[] = [];
    group.length = 0;
    for (const pass of fixed) (this.asBefore(pass) ? group : before).push(pass);
    for (const pass of last) (this.asBefore(pass) ? group : after).push(pass);
    if (group.length === 0 || backend === undefined) {
      const fresh = [...before, ...after];
      this.throughThree(renderer, [...passes, ...fresh], fresh);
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
    this.throughThree(renderer, after, after);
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
