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

  it('go through three each time where its backend is another', () => {
    const { log, renderer } = told(false);
    const kept = new KeptDispatches();
    const a = pass('a');
    kept.run(renderer, [], [a]);
    kept.run(renderer, [], [a]);
    expect(log).toEqual(['three a', 'three a']);
  });
});
