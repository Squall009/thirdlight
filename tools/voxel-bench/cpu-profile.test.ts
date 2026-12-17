import { describe, expect, it } from 'vitest';

import { bundleIndex, cpuSamples, hitchSplit, inclusiveMs, markTime, placeAt, selfMs, type CpuProfile } from './cpu-profile';

/** A bundle shaped as the page's: modules after their comment lines, classes as `var Name = class {` … `};`. */
const BUNDLE = [
  '(() => {', // 0
  '  // node_modules/three/build/three.webgpu.js', // 1
  '  var NodeBuilder = class {', // 2
  '    build() {', // 3
  '    }', // 4
  '  };', // 5
  '  function helper() {}', // 6
  '  var Renderer = class {', // 7
  '    _renderObjectDirect() {}', // 8
  '  };', // 9
  '  // packages/three-adapter/src/models.ts', // 10
  '  function attachInstanceSet() {}', // 11
  '  // packages/three-adapter/src/copies-gpu.ts', // 12
  '  var GpuCopySet = class {', // 13
  '    cull() {}', // 14
  '  };', // 15
  '})();',
].join('\n');

const URL = 'http://h/preview.js';
const frame = (functionName: string, lineNumber: number, url = URL) => ({ functionName, url, lineNumber });

/** root → frame → [attach → cull], [render → build], idle, mark: samples 1 ms apart. */
const PROFILE: CpuProfile = {
  nodes: [
    { id: 1, callFrame: frame('(root)', 0, ''), children: [2, 6, 7] },
    { id: 2, callFrame: frame('frame', 6), children: [3, 4] },
    { id: 3, callFrame: frame('attachInstanceSet', 11), children: [8] },
    { id: 8, callFrame: frame('cull', 14) },
    { id: 4, callFrame: frame('_renderObjectDirect', 8), children: [5] },
    { id: 5, callFrame: frame('build', 3) },
    { id: 6, callFrame: frame('(idle)', 0, '') },
    { id: 7, callFrame: frame('tlBenchClockMark', 2, 'pw://eval') },
  ],
  startTime: 1000,
  endTime: 9000,
  samples: [7, 2, 3, 8, 4, 5, 5, 6],
  timeDeltas: [1000, 1000, 1000, 1000, 1000, 1000, 1000, 1000],
};

describe('the page CPU profile read', () => {
  it('names a bundle line by its module and class', () => {
    const index = bundleIndex(BUNDLE);
    expect(index.modules.map(([, f]) => f)).toEqual(['three/build/three.webgpu.js', 'three-adapter/models.ts', 'three-adapter/copies-gpu.ts']);
    expect(placeAt(index, 3)).toEqual({ file: 'three/build/three.webgpu.js', cls: 'NodeBuilder' });
    expect(placeAt(index, 6)).toEqual({ file: 'three/build/three.webgpu.js', cls: null });
    expect(placeAt(index, 14)).toEqual({ file: 'three-adapter/copies-gpu.ts', cls: 'GpuCopySet' });
    expect(placeAt(index, 11)).toEqual({ file: 'three-adapter/models.ts', cls: null });
  });

  it('gives each sample its stack, finds the clock mark, sums inclusive and self time, splits a hitch by cause', () => {
    const index = bundleIndex(BUNDLE);
    const samples = cpuSamples(PROFILE, (u) => (u === URL ? index : null));
    expect(samples.map((s) => s.t)).toEqual([2000, 3000, 4000, 5000, 6000, 7000, 8000, 9000]);
    expect(samples[3]!.stack).toEqual(['three/build/three.webgpu.js frame', 'three-adapter/models.ts attachInstanceSet', 'three-adapter/copies-gpu.ts GpuCopySet.cull']);
    expect(samples[5]!.stack.at(-1)).toBe('three/build/three.webgpu.js NodeBuilder.build');
    expect(markTime(samples, 'tlBenchClockMark')).toBe(2000);
    const inc = inclusiveMs(samples, 3000, 9000);
    expect(inc.get('three/build/three.webgpu.js frame')).toBe(6);
    expect(inc.get('three-adapter/models.ts attachInstanceSet')).toBe(2);
    expect(inc.get('three/build/three.webgpu.js Renderer._renderObjectDirect')).toBe(3);
    expect(selfMs(samples, 3000, 9000, 2)).toEqual([
      ['three/build/three.webgpu.js NodeBuilder.build', 2],
      ['three/build/three.webgpu.js frame', 1],
    ]);
    // The hitch: the attach (with the cull it called), the pipeline build under the draw, the draw itself, the idle.
    expect(hitchSplit(samples, 3000, 9000)).toEqual({ 'other page work': 1, 'attach a set': 2, 'render and compute pipeline builds': 2, "three's draws (every frame's)": 1, idle: 1 } as Record<string, number>);
  });
});
