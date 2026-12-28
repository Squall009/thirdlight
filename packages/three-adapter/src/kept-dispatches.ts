/**
 * Compute passes about which nothing ever changes, handed to the graphics card again as they were.
 *
 * Before three runs a pass it goes over all its program reads, to send what was written since the last time. A pass
 * that only moves what already lies in the graphics card's buffers, by numbers that are set once, has nothing to send
 * after its first run, and being told so costs many times what recording it does: a town with sixty fires has near two
 * hundred such passes a frame. So each goes through three once, and from then on is recorded and nothing else is done.
 *
 * Nothing here looks whether a pass changed: that it never does is for who runs it to know.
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
}

/** The passes of one renderer that ran before. */
export class KeptDispatches {
  private ran = new WeakMap<object, Ran>();
  private renderer: object | null = null;
  /** What three keeps its encoder by, and what its passes are timed as. */
  private readonly group: N[] = [];

  /** Run `passes`, and after them `fixed` (those about which nothing ever changes), which read what `passes` write. */
  run(renderer: object, passes: readonly N[], fixed: Iterable<N>): void {
    const r = renderer as RendererParts;
    if (this.renderer !== renderer) {
      this.renderer = renderer;
      this.ran = new WeakMap();
    }
    const { group } = this;
    const { backend, _pipelines: pipelines, _bindings: bindings } = r;
    const keeps = backend?.isWebGPUBackend === true && pipelines !== undefined && bindings !== undefined;
    const asked = [...passes];
    const first: N[] = [];
    group.length = 0;
    for (const pass of fixed) {
      if (this.ran.has(pass)) group.push(pass);
      else first.push(pass);
    }
    for (const pass of first) asked.push(pass);
    if (asked.length > 0) void r.compute(asked);
    if (group.length > 0 && backend !== undefined) {
      backend.updateTimeStampUID(group);
      backend.beginCompute(group);
      for (let i = 0; i < group.length; i += 1) {
        const pass = group[i]!;
        const { bindings: bound, pipeline } = this.ran.get(pass)!;
        backend.compute(group, pass, bound, pipeline);
      }
      backend.finishCompute(group);
    }
    if (!keeps) return;
    for (const pass of first) {
      if (!pipelines.has(pass)) continue;
      const bound = bindings.getForCompute(pass);
      this.ran.set(pass, { bindings: bound, pipeline: pipelines.getForCompute(pass, bound) });
    }
  }
}
