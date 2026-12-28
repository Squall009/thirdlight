/** Compute passes that never change: through three once, then recorded as they were, after the passes they read. */
import { describe, expect, it } from 'vitest';

import type { N } from './effects-tsl';
import { KeptDispatches } from './kept-dispatches';

/** A renderer that writes down what it is told. */
function told(webgpu = true): { log: string[]; renderer: object } {
  const log: string[] = [];
  const known = new Set<object>();
  const name = (p: object): string => (p as { name: string }).name;
  const renderer = {
    compute(passes: readonly object[]) {
      for (const p of passes) known.add(p);
      log.push(`three ${passes.map(name).join(' ')}`);
    },
    backend: {
      isWebGPUBackend: webgpu,
      updateTimeStampUID: () => void log.push('timed'),
      beginCompute: () => void log.push('begin'),
      compute: (_group: object, pass: object, bindings: string, pipeline: string) => void log.push(`${name(pass)} ${bindings} ${pipeline}`),
      finishCompute: () => void log.push('end'),
    },
    _pipelines: { has: (p: object) => known.has(p), getForCompute: (p: object, bindings: string) => `pipeline of ${bindings}` },
    _bindings: { getForCompute: (p: object) => `binds-${name(p)}` },
  };
  return { log, renderer };
}

const pass = (name: string): N => ({ name });

describe('compute passes about which nothing changes', () => {
  it('go through three the first time and are recorded as they were from then on, after what they read', () => {
    const { log, renderer } = told();
    const kept = new KeptDispatches();
    const [sort, a, b] = [pass('sort'), pass('a'), pass('b')];
    kept.run(renderer, [sort], new Set([a]));
    expect(log.splice(0)).toEqual(['three sort a']);
    kept.run(renderer, [sort], new Set([a, b]));
    expect(log.splice(0)).toEqual(['three sort b', 'timed', 'begin', 'a binds-a pipeline of binds-a', 'end']);
    kept.run(renderer, [], new Set([a, b]));
    expect(log.splice(0)).toEqual(['timed', 'begin', 'a binds-a pipeline of binds-a', 'b binds-b pipeline of binds-b', 'end']);
    kept.run(renderer, [], []);
    expect(log).toEqual([]);
    // Another renderer has not run them.
    const other = told();
    kept.run(other.renderer, [], [a]);
    expect(other.log).toEqual(['three a']);
  });

  it('keep their order among each other: what is run for the first time after what was, unless that reads it', () => {
    const { log, renderer } = told();
    const kept = new KeptDispatches();
    const [fill, step, swap, gather, late] = ['fill', 'step', 'swap', 'gather', 'late'].map(pass) as [N, N, N, N, N];
    // Nothing kept yet: one call.
    kept.run(renderer, [fill], [step, swap], new Set([gather]));
    expect(log.splice(0)).toEqual(['three fill step swap gather']);
    kept.run(renderer, [fill], [step, swap], new Set([gather, late]));
    const recorded = (p: string): string => `${p} binds-${p} pipeline of binds-${p}`;
    expect(log.splice(0)).toEqual(['three fill', 'timed', 'begin', ...['step', 'swap', 'gather'].map(recorded), 'end', 'three late']);
    kept.run(renderer, [fill], [step, swap], new Set([gather, late]));
    expect(log.splice(0)).toEqual(['three fill', 'timed', 'begin', ...['step', 'swap', 'gather', 'late'].map(recorded), 'end']);
  });

  it('go through three again once they have another number of threads, which their program is told', () => {
    const { log, renderer } = told();
    const kept = new KeptDispatches();
    const step = Object.assign(pass('step'), { count: 64 });
    kept.run(renderer, [], [step]);
    kept.run(renderer, [], [step]);
    expect(log.splice(0)).toEqual(['three step', 'timed', 'begin', 'step binds-step pipeline of binds-step', 'end']);
    step.count = 128;
    kept.run(renderer, [], [step]);
    expect(log.splice(0)).toEqual(['three step']);
    kept.run(renderer, [], [step]);
    expect(log).toEqual(['timed', 'begin', 'step binds-step pipeline of binds-step', 'end']);
  });

  it('go through three each time where its backend is another', () => {
    const { log, renderer } = told(false);
    const kept = new KeptDispatches();
    const a = pass('a');
    kept.run(renderer, [], [a]);
    kept.run(renderer, [], [a]);
    expect(log).toEqual(['three a', 'three a']);
  });
});
